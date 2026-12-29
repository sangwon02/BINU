"""K_author 프로토콜 WS 릴레이 라우터 단위 테스트 · P2-CD Step 3 재작성.

WebSocket 자체를 httpx TestClient 로 열지 않는다 — starlette TestClient 는 신형
httpx 와 API 불일치가 있고, kauthor/relay 는 인증 헤더 추출/messages 레지스트리
공유가 얽혀 있어 fake 소켓 주입이 더 정확하다. 대신 내부 헬퍼(_handle_request,
_handle_response, _rate_check, _push_error)를 직접 검증한다.

Step 3 (2026-08-03) · 방 축 완전 폐기 · peer 축 재배선:
- _author_present · peer_kauthor_meta.copresence_required 실 조회
- offline/online broadcast · peer_ids 배열 (room_ids 폐기)
- 라우터 첫 요청 시 lazy ensure_peer_relation 자동 provision

Zero-knowledge 확인은 forward 된 dict 가 원본 필드를 그대로 담고 있는지 · 서버가
requester_user_id / author_user_id 를 인증된 sender 로 덮어써 위조를 막는지로
검증한다.
"""

from __future__ import annotations

import asyncio
import base64

import pytest
from sqlalchemy import and_, delete, select

from binu_server.api.routers.normal_e2ee import kauthor as kauthor_router
from binu_server.api.routers.normal_e2ee import messages as messages_router
from binu_server.db import session as database
from binu_server.db.models import PeerKAuthorMeta, Room, RoomMember, UserBlock
from binu_server.db.session import get_db
from binu_server.realtime.manager import manager
from binu_server.services.peer_kauthor import set_copresence

# ---------------------------------------------------------------------------
# 헬퍼 · fake WebSocket · send_json 만 있으면 _push_to_recipient 가 호출한다.
# ---------------------------------------------------------------------------


class _FakeWebSocket:
    """messages._connections 레지스트리에 직접 주입하기 위한 최소 소켓 대역."""

    def __init__(self) -> None:
        self.received: list[dict] = []

    async def send_json(self, item: dict) -> None:
        self.received.append(item)


@pytest.fixture(autouse=True)
async def _reset_registry_and_ratelimit(session_factory):
    """각 테스트 사이에 in-process 연결 레지스트리 · rate bucket 을 비운다.

    session_factory 픽스처 (conftest) 가 in-memory sqlite 를 세팅해서 실 DB
    조회 경로 (peer_kauthor_meta) 가 그대로 동작하게 한다. _author_present 는
    스텁 없이 실 조회를 쓰고, copresence_required 를 켠 케이스만 별도 세팅한다.

    conftest 의 client 픽스처는 여기서 안 쓰므로 AsyncSessionLocal 은 이 훅에서
    직접 in-memory factory 로 바꿔 kauthor 라우터의 get_db() 가 같은 DB 를 본다.
    """
    original = database.AsyncSessionLocal
    database.AsyncSessionLocal = session_factory
    messages_router._connections.clear()
    kauthor_router._rate_buckets.clear()
    try:
        yield
    finally:
        messages_router._connections.clear()
        kauthor_router._rate_buckets.clear()
        database.AsyncSessionLocal = original


# base64(32B) / base64(16B) / base64(48B) / base64(64B) 예시 값 · 실제 크립토
# 값은 서버가 안 봄. 형식 검증만 통과하면 된다.
_EPUB_B64 = base64.b64encode(b"\x11" * 32).decode()  # 44
_NONCE_B64 = base64.b64encode(b"\x22" * 16).decode()  # 24
_WRAPPED_B64 = base64.b64encode(b"\x33" * 48).decode()  # 64
_SIG_B64 = base64.b64encode(b"\x44" * 64).decode()  # 88
# peer_user_id 는 **K_author 축** 값이다 (앱 `ConversationId`).
#
# ⚠ author 이름이 아니다. 상대(A)의 K_author 를 받으려는 R 은 자기 이름을 이 자리에
# 싣는다 — K_author 는 (author, recipient) 축이고 R 이 recipient 이기 때문이다
# (앱 `deriveKAuthorConversationId`). 이 픽스처가 예전에 author 이름을 싣고 있어서
# 재실 게이트를 requester_id 로 비교하던 옛 구현과 우연히 맞아떨어졌다.
_AUTHOR_ID = "author_bob"


async def _register_fake(user_id: str) -> _FakeWebSocket:
    ws = _FakeWebSocket()
    await messages_router._register(user_id, ws)  # type: ignore[arg-type]
    return ws


def _build_request(reader_id: str, author_id: str) -> dict:
    return {
        "kind": "kauthor_request",
        "author_user_id": author_id,
        # K_author 축 = 요청자 자신 (위 주석). 실 클라이언트가 보내는 값이다.
        "peer_user_id": reader_id,
        "ephemeral_pub_b64": _EPUB_B64,
        "nonce_b64": _NONCE_B64,
        "timestamp_ms": 1_700_000_000_000,
    }


# ---------------------------------------------------------------------------
# 케이스 1: 정상 relay · R → A · 첫 요청 시 관계 lazy provision
# ---------------------------------------------------------------------------


async def test_kauthor_request_forwarded_and_relation_provisioned():
    """R 이 보낸 request 를 A 소켓이 그대로 받는다 · 관계 row 가 양방향으로 생긴다."""
    reader_id = "reader_alice"
    author_ws = await _register_fake(_AUTHOR_ID)

    raw = _build_request(reader_id, _AUTHOR_ID)
    await kauthor_router._handle_request(reader_id, raw)

    assert len(author_ws.received) == 1
    fwd = author_ws.received[0]
    assert fwd["ephemeral_pub_b64"] == _EPUB_B64
    assert fwd["nonce_b64"] == _NONCE_B64
    assert fwd["peer_user_id"] == reader_id
    # requester_user_id 는 서버가 인증된 sub 로 삽입한다 (R 위조 방지).
    assert fwd["requester_user_id"] == reader_id

    # 양방향 관계 row 가 lazy 로 생성된다.
    async with get_db() as db:
        forward_row = (
            await db.execute(
                select(PeerKAuthorMeta).where(
                    and_(
                        PeerKAuthorMeta.user_id == reader_id,
                        PeerKAuthorMeta.peer_user_id == _AUTHOR_ID,
                    )
                )
            )
        ).scalar_one_or_none()
        reverse_row = (
            await db.execute(
                select(PeerKAuthorMeta).where(
                    and_(
                        PeerKAuthorMeta.user_id == _AUTHOR_ID,
                        PeerKAuthorMeta.peer_user_id == reader_id,
                    )
                )
            )
        ).scalar_one_or_none()
    assert forward_row is not None
    assert reverse_row is not None


async def test_kauthor_response_forwarded_to_requester():
    """A 가 보낸 response 를 R 소켓이 받는다 · sender 는 author_user_id 로 삽입."""
    reader_id = "reader_alice"
    reader_ws = await _register_fake(reader_id)

    raw = {
        "kind": "kauthor_response",
        "requester_user_id": reader_id,
        "peer_user_id": _AUTHOR_ID,
        "ephemeral_pub_b64": _EPUB_B64,
        "wrapped_b64": _WRAPPED_B64,
        "signature_b64": _SIG_B64,
    }
    await kauthor_router._handle_response(_AUTHOR_ID, raw)

    assert len(reader_ws.received) == 1
    fwd = reader_ws.received[0]
    assert fwd["wrapped_b64"] == _WRAPPED_B64
    assert fwd["signature_b64"] == _SIG_B64
    assert fwd["ephemeral_pub_b64"] == _EPUB_B64
    # author_user_id 는 서버가 인증된 sub 로 덮어쓴다 (A 위조 방지).
    assert fwd["author_user_id"] == _AUTHOR_ID


# ---------------------------------------------------------------------------
# 케이스 2: A 오프라인 · sender 에게 error 즉시 반환 · 큐잉 안 함
# ---------------------------------------------------------------------------


async def test_kauthor_request_author_offline_returns_error_to_sender():
    reader_id = "reader_alice"
    reader_ws = await _register_fake(reader_id)
    # author_bob 은 등록 안 함 → 오프라인 시나리오.

    raw = _build_request(reader_id, _AUTHOR_ID)
    await kauthor_router._handle_request(reader_id, raw)

    assert len(reader_ws.received) == 1
    err = reader_ws.received[0]
    assert err["kind"] == "kauthor_response"
    assert err["error"] == "author_offline"
    assert err["peer_user_id"] == reader_id


# ---------------------------------------------------------------------------
# 케이스 2-b: copresence_required=True · author 온라인이어도 배급 게이트 발동
# ---------------------------------------------------------------------------


async def test_kauthor_request_blocked_when_author_requires_copresence():
    """**author** 의 관계 정책이 copresence_required=True 면 게이트가 막는다.

    정책의 주인은 author 다 — UI 의 "내 메시지 잠금" 은 작성자가 자기 메시지에
    거는 조건이므로 판정 row 는 (user_id=author, peer_user_id=requester) 다.

    2026-08-06 실기기 이전에는 게이트가 (requester, author) 를 읽어, 작성자가 켠
    잠금이 **아무 효과가 없었다.** 이 테스트 역시 뒤집힌 의미를 그대로 고정하고
    있어서 버그가 통과했다.
    """
    reader_id = "reader_alice"
    reader_ws = await _register_fake(reader_id)
    author_ws = await _register_fake(_AUTHOR_ID)

    async with get_db() as db:
        await set_copresence(db, _AUTHOR_ID, reader_id, required=True)

    raw = _build_request(reader_id, _AUTHOR_ID)
    await kauthor_router._handle_request(reader_id, raw)

    # author 소켓에는 아무것도 가지 않는다.
    assert author_ws.received == []
    assert len(reader_ws.received) == 1
    err = reader_ws.received[0]
    assert err["kind"] == "kauthor_response"
    assert err["error"] == "author_not_present"
    assert err["peer_user_id"] == reader_id


async def test_kauthor_request_allowed_when_author_is_in_that_room():
    """잠금을 켰어도 **author 가 그 방을 보고 있으면** 통과한다.

    설정의 뜻은 "내가 이 방에 있을 때만" 이지 "영영 안 됨" 이 아니다. 예전 구현은
    실 재실 신호가 없다는 이유로 무조건 막아서, 잠금을 켠 방을 아예 못 쓰게 만들었다.

    비밀 1:1 의 방 id 는 상대 이름이라, author 가 보고 있어야 할 방은 requester 다.
    """
    reader_id = "reader_alice"
    reader_ws = await _register_fake(reader_id)
    author_ws = await _register_fake(_AUTHOR_ID)

    async with get_db() as db:
        await set_copresence(db, _AUTHOR_ID, reader_id, required=True)

    manager.active_rooms[_AUTHOR_ID].add(reader_id)
    try:
        raw = _build_request(reader_id, _AUTHOR_ID)
        await kauthor_router._handle_request(reader_id, raw)
    finally:
        manager.active_rooms.pop(_AUTHOR_ID, None)

    assert len(author_ws.received) == 1
    assert reader_ws.received == []


async def test_author_offline_scoped_to_requested_peers_with_reason():
    """방을 나갔다는 회수는 **그 방 상대에게만** 가고 `reason` 이 붙는다.

    범위가 없으면 다른 방 대화까지 같이 잠긴다 — 사용자가 건드리지도 않은 관계가
    사라진다. `reason` 이 없으면 받는 쪽이 그 작성자의 키를 통째로 버린다.
    """
    alice = "alice"
    bob = "bobb"
    carol = "carol"
    bob_ws = await _register_fake(bob)
    carol_ws = await _register_fake(carol)

    async with get_db() as db:
        await set_copresence(db, alice, bob, required=True)
        await set_copresence(db, alice, carol, required=True)

    await kauthor_router._handle_author_offline(
        alice, {"kind": "author_offline", "peer_ids": [bob], "reason": "copresence"}
    )

    assert len(bob_ws.received) == 1
    assert bob_ws.received[0]["kind"] == "revoke_kauthor"
    assert bob_ws.received[0]["reason"] == "copresence"
    assert bob_ws.received[0]["peer_ids"] == [bob]
    # carol 은 다른 방 상대다 — 건드리면 안 된다.
    assert carol_ws.received == []


async def test_author_online_records_presence_before_pushing_restore():
    """재진입 신호가 **재실 기록을 먼저 남기고** 상대에게 밀어야 한다.

    상대는 restore 를 받자마자 K_author 를 다시 요청한다. 그때 게이트가 아직
    "안 들어와 있음" 을 보면 author_not_present 로 막히고, 그 실패에는 재시도가
    없어 잠금이 굳는다 — "잠금을 켠 방은 다시 들어와도 상대 화면에 안 보인다"
    가 이 경합이었다 (2026-08-07).

    방 진입은 채팅 소켓의 room_active 도 보내지만 소켓이 달라 순서가 보장되지
    않는다. 그래서 이 프레임 스스로 근거를 남긴다.
    """
    alice = "alice"
    bob = "bobb"
    bob_ws = await _register_fake(bob)

    async with get_db() as db:
        await set_copresence(db, alice, bob, required=True)

    manager.active_rooms.pop(alice, None)
    try:
        await kauthor_router._handle_author_online(
            alice, {"kind": "author_online", "peer_ids": [bob], "reason": "copresence"}
        )
        assert len(bob_ws.received) == 1
        assert bob_ws.received[0]["kind"] == "restore_kauthor"
        # 밀기 전에 이미 기록돼 있어야 한다 — 이게 없으면 바로 뒤 요청이 막힌다.
        assert bob in manager.active_rooms.get(alice, set())

        # 그리고 실제로 그 요청이 통과한다.
        assert await kauthor_router._author_present(bob, alice, bob) is True
    finally:
        manager.active_rooms.pop(alice, None)


async def test_author_offline_clears_presence_for_that_peer_only():
    """방을 나가면 그 상대에 대한 재실만 지운다 — 다른 방은 그대로."""
    alice = "alice"
    bob = "bobb"
    carol = "carol"
    await _register_fake(bob)

    async with get_db() as db:
        await set_copresence(db, alice, bob, required=True)
        await set_copresence(db, alice, carol, required=True)

    manager.active_rooms[alice].update({bob, carol})
    try:
        await kauthor_router._handle_author_offline(
            alice, {"kind": "author_offline", "peer_ids": [bob], "reason": "copresence"}
        )
        assert manager.active_rooms.get(alice) == {carol}
        assert await kauthor_router._author_present(bob, alice, bob) is False
        assert await kauthor_router._author_present(carol, alice, carol) is True
    finally:
        manager.active_rooms.pop(alice, None)


async def test_author_offline_ignores_unknown_reason_and_foreign_peers():
    """모르는 `reason` 은 버리고, 관계 없는 peer 는 목록에서 제외한다.

    클라이언트 문자열을 그대로 되뿌리면 수신자 쪽 분기를 남이 고를 수 있게 되고,
    관계 검증이 없으면 남의 이름으로 아무에게나 신호를 밀어 넣을 수 있다.
    """
    alice = "alice"
    bob = "bobb"
    stranger = "mallory"
    bob_ws = await _register_fake(bob)
    stranger_ws = await _register_fake(stranger)

    async with get_db() as db:
        await set_copresence(db, alice, bob, required=False)

    await kauthor_router._handle_author_offline(
        alice,
        {"kind": "author_offline", "peer_ids": [bob, stranger], "reason": "whatever"},
    )

    assert len(bob_ws.received) == 1
    assert "reason" not in bob_ws.received[0]
    assert bob_ws.received[0]["peer_ids"] == [bob]
    assert stranger_ws.received == []


async def test_kauthor_request_not_blocked_by_requesters_own_setting():
    """requester 자기 설정은 남의 K_author 수신을 막지 않는다 (축 반전 회귀).

    반전된 구현에서는 이쪽이 막혔다 — Bob 이 자기 잠금을 켜면 Bob 이 Alice 글을
    못 읽는, 의미가 거꾸로인 동작이었다.
    """
    reader_id = "reader_alice"
    reader_ws = await _register_fake(reader_id)
    author_ws = await _register_fake(_AUTHOR_ID)

    async with get_db() as db:
        await set_copresence(db, reader_id, _AUTHOR_ID, required=True)

    raw = _build_request(reader_id, _AUTHOR_ID)
    await kauthor_router._handle_request(reader_id, raw)

    # author 에게 정상 forward · reader 에게 error 없음.
    assert len(author_ws.received) == 1
    assert author_ws.received[0]["kind"] == "kauthor_request"
    assert reader_ws.received == []


# ---------------------------------------------------------------------------
# 케이스 3: Rate limit · 6번째 요청부터 error · 5번째까지 forward
# ---------------------------------------------------------------------------


async def test_kauthor_request_rate_limited_after_five_per_second():
    reader_id = "reader_alice"
    reader_ws = await _register_fake(reader_id)
    author_ws = await _register_fake(_AUTHOR_ID)

    raw = _build_request(reader_id, _AUTHOR_ID)
    # _RATE_MAX = 5 · sliding window 1s 이내 6회 연속 → 마지막만 rate_limited.
    for _ in range(5):
        await kauthor_router._handle_request(reader_id, raw)
    await kauthor_router._handle_request(reader_id, raw)

    # A 는 첫 5개 정상 수신.
    assert len(author_ws.received) == 5
    # R 은 6번째 요청에 대해 error 프레임 1개만 수신.
    assert len(reader_ws.received) == 1
    err = reader_ws.received[0]
    assert err["error"] == "rate_limited"


# ---------------------------------------------------------------------------
# 케이스 4: 잘못된 payload · sender 에게 invalid_payload error
# ---------------------------------------------------------------------------


async def test_kauthor_request_invalid_payload_returns_error():
    reader_id = "reader_alice"
    reader_ws = await _register_fake(reader_id)

    # peer_user_id 누락 · 스키마 validation 실패해야 한다.
    raw = {
        "kind": "kauthor_request",
        "author_user_id": _AUTHOR_ID,
        # "peer_user_id" 누락
        "ephemeral_pub_b64": _EPUB_B64,
        "nonce_b64": _NONCE_B64,
        "timestamp_ms": 1_700_000_000_000,
    }
    await kauthor_router._handle_request(reader_id, raw)

    assert len(reader_ws.received) == 1
    err = reader_ws.received[0]
    assert err["kind"] == "kauthor_response"
    assert err["error"] == "invalid_payload"


# ---------------------------------------------------------------------------
# 케이스 5: Rate limit 헬퍼 단독 · 슬라이딩 윈도우 만료 후 재허용
# ---------------------------------------------------------------------------


async def test_rate_check_sliding_window_expires():
    user = "reader_alice"
    # 5회 채움 → 6번째 False.
    for _ in range(5):
        assert await kauthor_router._rate_check(user) is True
    assert await kauthor_router._rate_check(user) is False

    # 윈도우 = 1s. asyncio.sleep 1.1s 후 재허용. 테스트 오버헤드 감안 여유치.
    await asyncio.sleep(1.1)
    assert await kauthor_router._rate_check(user) is True


# ---------------------------------------------------------------------------
# 케이스 6: author_offline broadcast · peer_kauthor_meta 로부터 peer 목록 계산
# ---------------------------------------------------------------------------


async def test_author_offline_broadcasts_peer_ids_to_all_peers():
    """Alice 가 여러 peer 와 관계 · offline 신호 시 각 peer 가 revoke_kauthor 수신."""
    alice = "alice"
    bob = "bob"
    carol = "carol"

    bob_ws = await _register_fake(bob)
    carol_ws = await _register_fake(carol)

    # Alice 가 Bob, Carol 과 K_author 관계를 맺고 있는 상태로 세팅.
    async with get_db() as db:
        await set_copresence(db, alice, bob, required=False)
        await set_copresence(db, alice, carol, required=False)

    await kauthor_router._handle_author_offline(alice, {"kind": "author_offline"})

    for ws in (bob_ws, carol_ws):
        assert len(ws.received) == 1
        payload = ws.received[0]
        assert payload["kind"] == "revoke_kauthor"
        assert payload["author_id"] == alice
        # 계획서 결정 · room_ids 폐기 · peer_ids 배열.
        assert "room_ids" not in payload
        assert sorted(payload["peer_ids"]) == sorted([bob, carol])


async def test_author_online_broadcasts_restore_to_all_peers():
    alice = "alice"
    bob = "bob"
    bob_ws = await _register_fake(bob)

    async with get_db() as db:
        await set_copresence(db, alice, bob, required=False)

    await kauthor_router._handle_author_online(alice, {"kind": "author_online"})

    assert len(bob_ws.received) == 1
    payload = bob_ws.received[0]
    assert payload["kind"] == "restore_kauthor"
    assert payload["author_id"] == alice
    assert "room_ids" not in payload
    assert payload["peer_ids"] == [bob]


async def test_author_offline_no_peers_no_broadcast():
    """관계 row 하나도 없으면 broadcast 자체를 안 한다 (skip)."""
    alice = "alice"
    await kauthor_router._handle_author_offline(alice, {"kind": "author_offline"})
    # 실패 조건 없음 · 예외만 안 나면 통과.


# ---------------------------------------------------------------------------
# 방장별 방 분리 (2026-08-10) · 라우팅 축(username) 과 K_author 축(방 id) 분리.
# ---------------------------------------------------------------------------


async def test_author_online_records_room_axis_when_conversation_ids_given():
    """`conversation_ids` 가 오면 **그 방 id** 로 재실을 기록한다.

    ## 왜 이 테스트가 필요한가

    앱의 K_author 축이 방 id(`sd_…`)로 바뀌었다. 게이트(`_author_present`)는 요청이
    실어 온 대화 id 와 `active_rooms` 를 비교하는데, 재실 기록만 옛 축(username)에
    남으면 **쓰는 축과 읽는 축이 갈려** `author_online` fast-path 가 게이트를 못
    만족한다 — 서버는 계속 `author_not_present` 만 답하고 앱에는 아무 에러도 안 보인
    채 잠금이 굳는다 (조용한 잠금).

    `peer_ids` 는 라우팅 전용이라 여전히 username 이어야 한다 (push 대상 계산 ·
    관계 교집합). 그래서 축을 두 필드로 갈랐다.
    """
    alice = "alice"
    bob = "bobb"
    room = "sd_" + "a" * 64
    bob_ws = await _register_fake(bob)

    async with get_db() as db:
        await set_copresence(db, alice, bob, required=True)

    manager.active_rooms.pop(alice, None)
    try:
        await kauthor_router._handle_author_online(
            alice,
            {
                "kind": "author_online",
                "peer_ids": [bob],
                "conversation_ids": [room],
                "reason": "copresence",
            },
        )
        # 라우팅은 username 으로 — 그래야 bob 소켓을 찾는다.
        assert len(bob_ws.received) == 1
        assert bob_ws.received[0]["peer_ids"] == [bob]
        # K_author 축은 방 id 로 되실어 보낸다 (받는 쪽이 이 값으로 재획득).
        assert bob_ws.received[0]["conversation_ids"] == [room]
        # 재실 기록도 방 축 — 옛 축(username)은 남지 않는다.
        assert manager.active_rooms.get(alice) == {room}
        # 그리고 그 방으로 오는 요청이 실제로 통과한다.
        assert await kauthor_router._author_present(bob, alice, room) is True
        # username 축으로 오는 요청은 이제 통과하지 않는다 (축이 갈렸다).
        assert await kauthor_router._author_present(bob, alice, bob) is False
    finally:
        manager.active_rooms.pop(alice, None)


async def test_author_offline_clears_room_axis_presence():
    """나가기도 같은 방 축으로 지운다 — 같은 상대의 **다른 방**은 그대로."""
    alice = "alice"
    bob = "bobb"
    room_a = "sd_" + "a" * 64
    room_b = "sd_" + "b" * 64
    await _register_fake(bob)

    async with get_db() as db:
        await set_copresence(db, alice, bob, required=True)

    manager.active_rooms[alice].update({room_a, room_b})
    try:
        await kauthor_router._handle_author_offline(
            alice,
            {
                "kind": "author_offline",
                "peer_ids": [bob],
                "conversation_ids": [room_a],
                "reason": "copresence",
            },
        )
        assert manager.active_rooms.get(alice) == {room_b}
        assert await kauthor_router._author_present(bob, alice, room_a) is False
        assert await kauthor_router._author_present(bob, alice, room_b) is True
    finally:
        manager.active_rooms.pop(alice, None)


# ---------------------------------------------------------------------------
# 차단 (2026-10-27) · 막힌 사이에는 K_author 요청 · 응답이 오가지 않는다. 모듈 상태는 회수만
# 가고, 생존 증명 · 복구는 비밀 단톡을 같이 쓸 때만 간다(단톡은 차단의 영향을 받지 않는다).
# ---------------------------------------------------------------------------


async def _block(blocker: str, blocked: str) -> None:
    async with get_db() as db:
        db.add(UserBlock(blocker_username=blocker, blocked_username=blocked))


async def _unblock(blocker: str, blocked: str) -> None:
    async with get_db() as db:
        await db.execute(
            delete(UserBlock).where(
                UserBlock.blocker_username == blocker, UserBlock.blocked_username == blocked
            )
        )


@pytest.mark.parametrize("reader_is_blocker", [True, False])
async def test_kauthor_request_between_a_blocked_pair_looks_like_author_offline(
    reader_is_blocker,
):
    """작성자가 켜져 있어도 forward 하지 않고 오프라인과 같은 오류를 준다 — 다른 오류면 막힌
    쪽이 상대가 켜져 있는지 · 방에 있는지를 알아챈다. 관계 행도 새로 만들지 않는다."""
    reader_id = "reader_alice"
    reader_ws = await _register_fake(reader_id)
    author_ws = await _register_fake(_AUTHOR_ID)
    if reader_is_blocker:
        await _block(reader_id, _AUTHOR_ID)
    else:
        await _block(_AUTHOR_ID, reader_id)

    await kauthor_router._handle_request(reader_id, _build_request(reader_id, _AUTHOR_ID))

    assert author_ws.received == []
    [err] = reader_ws.received
    assert (err["kind"], err["error"], err["peer_user_id"]) == (
        "kauthor_response",
        "author_offline",
        reader_id,
    )
    async with get_db() as db:
        assert (await db.execute(select(PeerKAuthorMeta))).all() == []


async def test_kauthor_response_to_a_blocked_requester_is_dropped_silently():
    reader_id = "reader_alice"
    reader_ws = await _register_fake(reader_id)
    author_ws = await _register_fake(_AUTHOR_ID)
    await _block(reader_id, _AUTHOR_ID)

    await kauthor_router._handle_response(
        _AUTHOR_ID,
        {
            "kind": "kauthor_response",
            "requester_user_id": reader_id,
            "peer_user_id": _AUTHOR_ID,
            "ephemeral_pub_b64": _EPUB_B64,
            "wrapped_b64": _WRAPPED_B64,
            "signature_b64": _SIG_B64,
        },
    )

    assert reader_ws.received == []
    assert author_ws.received == []


async def _add_room(room_id: str, *members: str) -> None:
    async with get_db() as db:
        db.add(Room(id=room_id, name="r", conversation_type="group"))
        await db.flush()
        for username in members:
            db.add(RoomMember(room_id=room_id, username=username))


_ALIVE = {"kind": "author_alive", "attest_base64": "QUJD"}


@pytest.mark.parametrize(("blocker", "blocked"), [("alice", "bob"), ("bob", "alice")])
async def test_module_state_broadcasts_skip_a_blocked_peer_until_unblocked(blocker, blocked):
    """복구 · 생존 증명은 막힌 상대에게 가지 않는다(모듈을 붙였는지 · 켜져 있는지가 보인다).
    회수는 간다 — 잠그기만 하고 아무것도 주지 않으며, 빼면 차단 직후 자석을 떼도 막힌 상대
    화면이 생존 증명 침묵(90초)까지 열려 있다. 관계 행(peer_kauthor_meta)은 그대로 둔다 —
    풀면 다시 간다."""
    alice, bob, carol = "alice", "bob", "carol"
    bob_ws = await _register_fake(bob)
    carol_ws = await _register_fake(carol)
    async with get_db() as db:
        await set_copresence(db, alice, bob, required=False)
        await set_copresence(db, alice, carol, required=False)
    await _block(blocker, blocked)

    await kauthor_router._handle_author_offline(alice, {"kind": "author_offline"})
    await kauthor_router._handle_author_online(alice, {"kind": "author_online"})
    await kauthor_router._handle_author_alive(alice, _ALIVE)
    # 범위를 막힌 상대 하나로 좁힌 프레임도 마찬가지다.
    await kauthor_router._handle_author_offline(
        alice, {"kind": "author_offline", "peer_ids": [bob], "reason": "copresence"}
    )
    try:
        await kauthor_router._handle_author_online(
            alice, {"kind": "author_online", "peer_ids": [bob], "reason": "copresence"}
        )
    finally:
        manager.active_rooms.pop(alice, None)

    device_revoke, room_revoke = bob_ws.received
    assert device_revoke["kind"] == "revoke_kauthor" and "reason" not in device_revoke
    assert set(device_revoke["peer_ids"]) == {bob, carol}
    assert (room_revoke["kind"], room_revoke["peer_ids"], room_revoke["reason"]) == (
        "revoke_kauthor",
        [bob],
        "copresence",
    )
    assert [p["kind"] for p in carol_ws.received] == [
        "revoke_kauthor",
        "restore_kauthor",
        "author_alive",
    ]
    # 막힌 상대가 받지 않는 복구의 목록에는 실리지 않는다.
    assert carol_ws.received[1]["peer_ids"] == [carol]

    await _unblock(blocker, blocked)
    bob_ws.received.clear()
    await kauthor_router._handle_author_alive(alice, _ALIVE)
    assert [p["kind"] for p in bob_ws.received] == ["author_alive"]


@pytest.mark.parametrize(("blocker", "blocked"), [("alice", "bob"), ("bob", "alice")])
async def test_blocked_peer_in_a_shared_secret_group_keeps_alive_and_restore(blocker, blocked):
    """같은 비밀 단톡(`sg_`)에 있는 막힌 상대에게는 생존 증명 · 복구가 간다.

    받는 앱은 생존 증명이 90초 끊긴 작성자의 1:1 키와 **그룹 키를 함께** 버린다(앱
    `author-alive-tracker.ts` · `expireSilentAuthors`). 끊으면 차단이 같이 쓰는 비밀 단톡까지
    잠근다 — 단톡은 차단의 영향을 받지 않아야 한다. 일반 단톡(`g_`)만 같이 쓰거나, 서로 다른
    비밀 단톡에 있으면 예전처럼 빠진다. 1:1 키 요청은 여전히 막힌다."""
    alice, bob, dave, erin = "alice", "bob", "dave", "erin"
    bob_ws = await _register_fake(bob)
    dave_ws = await _register_fake(dave)
    erin_ws = await _register_fake(erin)
    async with get_db() as db:
        for peer in (bob, dave, erin):
            await set_copresence(db, alice, peer, required=False)
    await _add_room("sg_" + "a" * 64, alice, bob)
    await _add_room("g_" + "b" * 64, alice, dave)  # 일반 단톡 — K_author 를 쓰지 않는다
    await _add_room("sg_" + "c" * 64, alice)
    await _add_room("sg_" + "d" * 64, erin)  # 비밀 단톡이지만 alice 와 다른 방
    await _block(blocker, blocked)
    await _block(alice, dave)
    await _block(erin, alice)

    await kauthor_router._handle_author_alive(alice, _ALIVE)
    await kauthor_router._handle_author_online(alice, {"kind": "author_online"})
    try:
        await kauthor_router._handle_author_online(
            alice, {"kind": "author_online", "peer_ids": [bob], "reason": "copresence"}
        )
    finally:
        manager.active_rooms.pop(alice, None)

    assert [p["kind"] for p in bob_ws.received] == [
        "author_alive",
        "restore_kauthor",
        "restore_kauthor",
    ]
    assert bob_ws.received[0]["author_id"] == alice
    # 빠진 사람은 남의 목록에도 실리지 않는다.
    assert bob_ws.received[1]["peer_ids"] == [bob]
    assert dave_ws.received == []
    assert erin_ws.received == []

    # 1:1 K_author 는 단톡과 상관없이 막힌 그대로다 — 오프라인과 같은 오류.
    alice_ws = await _register_fake(alice)
    await kauthor_router._handle_request(bob, _build_request(bob, alice))
    assert alice_ws.received == []
    err = bob_ws.received[-1]
    assert (err["kind"], err["error"]) == ("kauthor_response", "author_offline")


async def test_copresence_online_to_a_blocked_peer_still_records_room_presence():
    """방 입장 프레임이 막힌 상대 하나로 좁혀져 있어도 내 재실 기록은 남긴다 — 내 상태이고,
    회수(퇴장) 쪽은 이미 기록한다. 안 남기면 퇴장 · 입장의 짝이 어긋난다. 신호는 가지 않는다."""
    alice, bob = "alice", "bob"
    room = "sd_" + "e" * 64
    bob_ws = await _register_fake(bob)
    async with get_db() as db:
        await set_copresence(db, alice, bob, required=True)
    await _block(alice, bob)

    try:
        await kauthor_router._handle_author_online(
            alice,
            {
                "kind": "author_online",
                "peer_ids": [bob],
                "conversation_ids": [room],
                "reason": "copresence",
            },
        )
        assert manager.active_rooms.get(alice) == {room}
        assert bob_ws.received == []
    finally:
        manager.active_rooms.pop(alice, None)
