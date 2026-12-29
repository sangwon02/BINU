"""K_author 프로토콜 · WS 릴레이 라우터 · Phase 2 · P2-CD Step 3 재배선.

`docs/PHASE2_KAUTHOR_PROTOCOL.md` §3.3 (Step 2 · Step 4) 의 서버 릴레이 역할.

Zero-knowledge 규율:
- payload 내부의 crypto 필드(ephemeral_pub / wrapped / signature / nonce)는
  서버가 절대 로그에 남기지 않는다. 필요 시 kind · peer_user_id · from/to · 길이만 기록.
- DB 저장 없음 · 오프라인 큐잉 없음 · in-memory 릴레이만. K_author 는 실시간
  세션 프로토콜이라 오프라인 대응이 곧 실패 UX (author 부재 = 잠금).

`normal_e2ee/messages.py` 의 in-process WS 연결 레지스트리를 재사용해 대상
사용자의 라이브 소켓을 찾아 그대로 forward 한다. 별도 pubsub 브로커 없음.

P2-CD Step 3 (2026-08-03) · 방 축 완전 폐기 · peer 축 재배선:
- _author_present 는 peer_kauthor_meta 조회 (copresence_required)
- offline/online broadcast 대상은 peer_kauthor_meta 로부터 계산 · payload 는
  room_ids 대신 peer_ids 배열
- 첫 요청 시 lazy auto-provision (ensure_peer_relation) 으로 관계 row 확보
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections import deque

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect, status
from pydantic import ValidationError

from binu_server.api.deps import require_current_session, verify_token
from binu_server.api.routers.normal_e2ee.messages import (
    PONG,
    _push_to_recipient,
    _register,
    _snapshot_connections,
    _unregister,
    close_after_error,
    is_ping,
    receive_frame,
)
from binu_server.db.normal_devices import PHONE_DEVICE_ID
from binu_server.db.session import get_db
from binu_server.helpers import extract_token
from binu_server.realtime.manager import manager
from binu_server.schemas.kauthor import (
    KAuthorErrorPayload,
    KAuthorRequestPayload,
    KAuthorResponsePayload,
)
from binu_server.services import relationships
from binu_server.services.peer_kauthor import (
    ensure_peer_relation,
    is_copresence_required,
    list_peers_for,
)

logger = logging.getLogger(__name__)
router = APIRouter()


# ---------------------------------------------------------------------------
# Rate limit · request 방향만 (response 는 request 에 대응해 파생되는 것이라
# 별도 캡 불필요). 사용자당 sliding window · 1s · 5 req.
# 단일 프로세스 dev 전제라 in-memory. 다중 워커 배포 시 redis 로 교체 필요.
# ---------------------------------------------------------------------------
_RATE_WINDOW_SEC = 1.0
_RATE_MAX = 5

_rate_buckets: dict[str, deque[float]] = {}
_rate_lock = asyncio.Lock()


async def _rate_check(user_id: str) -> bool:
    """True 면 통과 · False 면 초과."""
    now = time.monotonic()
    cutoff = now - _RATE_WINDOW_SEC
    async with _rate_lock:
        bucket = _rate_buckets.setdefault(user_id, deque())
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= _RATE_MAX:
            return False
        bucket.append(now)
        return True


# ---------------------------------------------------------------------------
# WS endpoint · 요청/응답 양방향 릴레이.
# ---------------------------------------------------------------------------


@router.websocket("/kauthor/relay")
async def kauthor_relay(websocket: WebSocket):
    """K_author 배급 세션의 서버 릴레이.

    프로토콜:
        client → server: {kind: "kauthor_request", ...}    (R 이 A 에게)
        client → server: {kind: "kauthor_response", ...}   (A 가 R 에게 회신)
        server → client: forwarded payload · 원문 그대로
        server → client: {kind: "kauthor_response", error: "..."} · 실패 시

    인증: /messages/subscribe 와 동일 · Authorization Bearer 헤더.
    """
    token = extract_token(websocket)
    if not token:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    try:
        payload = verify_token(token)
    except HTTPException:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    sender_id = payload.get("sub")
    if not sender_id:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    # 단일 세션 정책 — 세대가 지난 토큰으로는 릴레이를 열 수 없다.
    try:
        await require_current_session(sender_id, payload)
    except HTTPException:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    await websocket.accept()
    # /messages/subscribe 가 관리하는 것과 동일한 사용자 → WS 레지스트리를
    # 공유한다. 두 소켓(subscribe · kauthor/relay)이 같은 사용자에게 등록되면
    # push 시 둘 다 받게 되지만, kauthor payload 는 /messages 봉투와 kind 로
    # 구분되므로 클라가 자연스레 분기한다.
    await _register(sender_id, websocket)
    # 접속해 있지 않을 때 온 복구 요청(키 재요청 · 세션 재설정)을 먼저 전한다 (2026-11-11).
    try:
        from binu_server.services import relay_signals

        sent: list[int] = []
        try:
            for row_id, held in await relay_signals.peek(sender_id):
                await websocket.send_json(held)
                sent.append(row_id)
        finally:
            # 실제로 보낸 것만 지운다 — 보내다 끊기면 남은 것은 다음 접속 때 다시 간다.
            await relay_signals.drop(sent)
    except Exception:  # noqa: BLE001 — 전하지 못한 것은 다음 요청 · 접속에서 다시 온다
        logger.warning("held relay signals send failed user=%s", sender_id, exc_info=True)
    try:
        while True:
            data = await receive_frame(websocket)
            if data is None:
                continue
            if is_ping(data):
                await websocket.send_json(PONG)
                continue
            kind = data.get("kind")
            if kind == "kauthor_request":
                await _handle_request(sender_id, data)
            elif kind == "kauthor_response":
                await _handle_response(sender_id, data)
            elif kind == "author_offline":
                await _handle_author_offline(sender_id, data)
            elif kind == "author_online":
                await _handle_author_online(sender_id, data)
            elif kind == "author_alive":
                await _handle_author_alive(sender_id, data)
            # 알 수 없는 kind 는 조용히 무시 (프로토콜 확장 여지).
    except WebSocketDisconnect:
        return
    except Exception:
        await close_after_error(websocket, "kauthor/relay", sender_id)
    finally:
        await _unregister(sender_id, websocket)


async def _author_present(requester_id: str, author_id: str, conversation_id: str) -> bool:
    """author 가 requester 에게 K_author 를 배급해도 되는 상태인지.

    반환 True 면 forward 진행 · False 면 error 프레임 (author_not_present).

    **정책의 주인은 author 다.** UI 의 "내 메시지 잠금" 은 작성자가 자기 메시지에
    거는 조건이므로, 판정에 쓸 row 는 (user_id=author_id, peer_user_id=requester_id)
    다 — peer_kauthor_meta 의 한 row 는 "user_id 가 peer_user_id 를 향해 갖는 자기
    쪽 정책" 이기 때문이다 (models.PeerKAuthorMeta).

    2026-08-06 실기기 이전에는 이 인자가 뒤집혀 있어 (requester, author) 를 읽었다.
    Alice 가 잠금을 켜면 row 는 (alice, bobb) 에 쓰이는데 게이트는 (bobb, alice) 를
    보니 항상 freepass — **작성자가 켠 잠금이 아무 효과가 없었다.** 반대로 Bob 이
    켜면 Bob 자신이 Alice 글을 못 읽는, 의미가 뒤집힌 동작이 됐다.

    "내 메시지 잠금" 을 켜지 않은 관계면 (기본값) freepass — 모듈을 붙였으면 읽힌다.

    켜 둔 관계에서는 author 가 지금 그 대화방을 보고 있을 때만 통과시킨다. 근거는 `manager.active_rooms` 로,
    앱이 방 진입·포그라운드 복귀마다 보내는 `room_active` 가 채운다.

    ⚠ 비교 대상은 **요청이 실어 온 대화 id** (`req.peer_user_id`) 다 — requester_id
    가 아니다. 앱이 방장별 방 분리(2026-08-10)로 그 자리에 **방 id**(`sd_…`)를 싣기
    시작했으므로, 재실 기록도 같은 축이어야 한다. 그 축을 맞추는 것이
    `_record_room_presence` 의 `conversation_ids` 다 — 안 맞추면 **잠금을 켠 방이
    에러 없이 영구 차단된다** (서버는 계속 author_not_present 만 답하고 앱은 그냥
    안 열린다). 채팅 소켓의 `room_active` 도 같은 방 id 를 보낸다.

    예전에는 잠금이 켜져 있으면 실 신호가 없다는 이유로 **무조건 차단**했다. 그건
    잠금을 켠 방을 아예 못 쓰게 만드는 동작이라 설정의 뜻과 달랐다 — 원한 것은
    "내가 방에 있을 때만" 이지 "영영 안 됨" 이 아니다. 그 사이 신호 배선
    (`use-room-presence`)이 들어와 서버가 실제 재실을 알게 됐으므로 이제 제대로
    판정할 수 있다.

    서버 재시작 직후 `active_rooms` 는 비어 있어 전부 차단이다 — 그게 안전한
    방향이고, 앱이 방에 들어가는 순간 자동 복구된다.

    ⚠ 이 게이트는 **새 요청만** 막는다. requester 가 이미 받아 RAM 에 들고 있는
    K_author 는 회수하지 못한다 — 그건 author 가 대화창을 떠날 때 쏘는 회수
    신호가 담당한다 (앱 `room-presence-gate.ts`).

    상위 (_handle_request) 가 _snapshot_connections 로 author 소켓 존재를 이미
    확인한 뒤 이 함수를 호출한다.
    """
    async with get_db() as db:
        required = await is_copresence_required(db, author_id, requester_id)
    if not required:
        return True
    async with manager.lock:
        return conversation_id in manager.active_rooms.get(author_id, set())


async def _handle_request(sender_id: str, raw: dict) -> None:
    """R 이 보낸 kauthor_request 를 A 에게 forward.

    검증 실패 · rate limit · A 오프라인 → 모두 sender 에게 error 프레임 반환.

    P2-CD Step 3 · peer 축 재배선. peer_user_id (payload) 와 author_user_id
    (payload) 는 1:1 K_author 문맥에서 동일한 상대 (A) 를 가리킨다. peer_user_id
    는 정책 조회 키 · author_user_id 는 라우팅 타깃. 서버가 sender_id 를 신뢰
    소스로 삼아 requester_user_id 를 삽입한다 (R 위조 방지).

    첫 요청 시 관계 row 가 없을 수 있어 ensure_peer_relation 으로 lazy 생성 —
    이후 offline/online broadcast 가 이 관계를 발견할 수 있게 된다.
    """
    try:
        req = KAuthorRequestPayload.model_validate(raw)
    except ValidationError:
        await _push_error(sender_id, raw.get("peer_user_id"), "invalid_payload")
        return

    if not await _rate_check(sender_id):
        await _push_error(sender_id, req.peer_user_id, "rate_limited")
        return

    target = req.author_user_id
    # 차단한 쌍(어느 쪽이든)은 forward 하지 않고 오프라인과 **같은** 오류를 준다 (2026-10-27) —
    # 온라인 · 재실 확인보다 먼저라 막힌 쪽이 상대가 켜져 있는지 알 수 없다. 관계 행도 만들지 않는다.
    async with get_db() as db:
        blocked = await relationships.is_blocked_either(db, sender_id, target)
    if blocked:
        await _push_error(sender_id, req.peer_user_id, "author_offline")
        return

    conns = await _snapshot_connections(target)
    if not conns:
        # author 오프라인 · 큐잉 안 함 · 즉시 실패 통지.
        await _push_error(sender_id, req.peer_user_id, "author_offline")
        return

    if not await _author_present(sender_id, target, req.peer_user_id):
        await _push_error(sender_id, req.peer_user_id, "author_not_present")
        return

    # 관계 lazy auto-provision · 양방향으로 · offline/online broadcast 가
    # 두 쪽 어느 방향에서 발동돼도 대상 peer 목록에 서로가 잡히게 한다.
    async with get_db() as db:
        await ensure_peer_relation(db, sender_id, target)
        await ensure_peer_relation(db, target, sender_id)

    # payload 원문 forward. requester_user_id 를 서버가 추가로 붙여 A 가
    # 어느 R 에게 회신할지 알 수 있도록 한다 (R 이 자기 자신을 명시하도록
    # 요구하면 위조 가능 · 서버 인증 sub 를 신뢰 소스로 사용).
    forward = dict(raw)
    forward["requester_user_id"] = sender_id
    await _push_to_recipient(target, forward)


async def _handle_response(sender_id: str, raw: dict) -> None:
    """A 가 보낸 kauthor_response 를 R 에게 forward.

    A 는 requester_user_id 필드로 대상 R 을 지정한다. rate limit 없음
    (요청 캡으로 이미 상한이 걸린다).
    """
    try:
        resp = KAuthorResponsePayload.model_validate(raw)
    except ValidationError:
        # A 가 잘못된 응답을 만든 경우 · A 에게 알림.
        await _push_error(sender_id, raw.get("peer_user_id"), "invalid_payload")
        return

    target = resp.requester_user_id
    # 차단한 쌍(어느 쪽이든)이면 조용히 버린다 (2026-10-27) — 요청 쪽에서 이미 막지만, 차단 전에
    # 받은 요청에 뒤늦게 답하는 경우까지.
    async with get_db() as db:
        blocked = await relationships.is_blocked_either(db, sender_id, target)
    if blocked:
        return

    conns = await _snapshot_connections(target)
    if not conns:
        # 요청 후 R 이 끊긴 경우 · A 에게 알려 세션 정리 유도.
        await _push_error(sender_id, resp.peer_user_id, "author_offline")
        return

    # sender_id (A 의 인증된 식별자) 를 author_user_id 로 덮어써 위조 방지.
    forward = dict(raw)
    forward["author_user_id"] = sender_id
    await _push_to_recipient(target, forward)



def _declared_conversations(raw: dict) -> list[str]:
    """프레임이 실어 온 **K_author 축** 목록 (`conversation_ids`).

    ## 왜 별도 필드인가 (방장별 방 분리 · 2026-08-10)

    `peer_ids` 는 **라우팅** 축이다 — 서버가 누구에게 push 할지 정하고, 관계 테이블과
    교집합을 내는 데 쓰므로 반드시 username 이어야 한다. 그런데 앱의 K_author 축은
    이제 방 id(`sd_…`)다. 같은 상대와 방이 둘이라 username 으로는 어느 방인지 정해지지
    않기 때문이다.

    두 값을 한 필드에 담을 수 없어 축을 갈랐다. 서버는 이 목록을 해석하지 않는다 —
    재실 기록(`_record_room_presence`)에 넣고, broadcast payload 에 그대로 되실어
    보낼 뿐이다. 검증할 것도 없다: `sender_id` 는 JWT 로 확정된 값이라 자기 재실만
    선언할 수 있고, 남의 방 id 를 적어 봤자 `_author_present` 는 **자기 자신의**
    active_rooms 만 조회하므로 남에게 영향을 줄 수 없다.

    없으면 빈 리스트 — 옛 클라이언트라 호출부가 `peer_ids` 로 떨어진다.
    """
    raw_ids = raw.get("conversation_ids")
    if not isinstance(raw_ids, list):
        return []
    return [c for c in raw_ids if isinstance(c, str) and c]


def _scoped_peers(all_peers: list[str], raw: dict) -> list[str]:
    """보낼 대상을 좁힌다 — 프레임에 `peer_ids` 가 있으면 그 교집합만.

    ## 왜 필요한가

    기본 정책이 "**그 방에 들어가 있어야** 상대가 내 메시지를 읽는다" 로 바뀌었다.
    방을 나가면 그 방 상대에게만 회수 신호를 보내야 하는데, 예전에는 이 핸들러가
    **내 K_author 관계 전부**에 뿌려서 다른 방 대화까지 같이 잠겼다.

    새 프레임을 만들지 않았다 — 이 핸들러는 이미 peer 마다 하나씩 push 하고 있어서
    목록에 필터를 하나 거는 것으로 충분하다.

    ## 여전히 서버는 아무것도 믿지 않는다

    요청한 목록을 그대로 쓰지 않고 **실제 관계가 있는 peer 와 교집합**을 낸다.
    관계 없는 사람에게 남의 이름으로 신호를 밀어 넣지 못한다. 목록이 없거나 비어
    있으면 예전대로 전체 — 옛 클라이언트도 그대로 동작한다.
    """
    requested = raw.get("peer_ids")
    if not isinstance(requested, list):
        return all_peers
    wanted = {p for p in requested if isinstance(p, str) and p}
    if not wanted:
        return all_peers
    return [p for p in all_peers if p in wanted]


def _copresence_reason(raw: dict) -> dict:
    """`reason` 을 그대로 실어 보낼지 결정한다.

    `copresence` 하나만 통과시킨다. 이 값이 붙은 회수 지시를 받은 앱은 그 작성자의
    키를 **전부** 버리지 않고 지목된 관계만 놓는다 — "방을 나갔다" 는 방 하나에
    대한 사건이라, 다른 방 대화까지 잠기면 사용자가 건드리지도 않은 관계가 사라진다.

    모르는 값은 버린다. 서버가 클라이언트의 문자열을 그대로 되뿌리면 수신자 쪽
    분기를 남이 고를 수 있게 된다.
    """
    return {"reason": "copresence"} if raw.get("reason") == "copresence" else {}


async def _record_room_presence(sender_id: str, room_ids: list[str], present: bool) -> None:
    """copresence 프레임 자체를 재실 기록의 근거로 삼는다.

    ## 왜 여기서도 기록하나 (room_active 가 이미 있는데)

    앱은 방에 들어갈 때 두 소켓으로 서로 다른 프레임을 보낸다 — 채팅 소켓의
    `room_active` 와 이 소켓의 `author_online` 이다. 그런데 상대는 `author_online`
    이 유발한 `restore_kauthor` 를 받고 **즉시** K_author 를 다시 요청한다. 그
    순간까지 `room_active` 가 아직 처리되지 않았으면 `_author_present` 가 막고,
    그 실패에는 재시도가 없어 잠금이 굳는다 — "잠금을 켠 방은 다시 들어와도 상대
    화면에 안 보인다" 가 이 경합이었다 (2026-08-07).

    같은 프레임이 재실을 기록하고 그 다음에 상대에게 밀면 순서가 보장된다. 소켓이
    하나라 프레임 간 순서가 뒤집히지 않는다.

    ## 위조 여지 없음

    `sender_id` 는 JWT 로 검증된 값이라 자기 재실만 선언할 수 있고, `peer_ids` 는
    이미 실 관계와 교집합을 낸 뒤다.

    ## 축 — 라우팅(username) 과 재실(대화 id) 을 갈랐다 (2026-08-10)

    `active_rooms` 를 읽는 쪽(`_author_present`)은 **요청이 실어 온 대화 id**
    (`req.peer_user_id` 슬롯)와 비교한다. 앱이 방장별 방 분리로 그 자리에 방 id
    (`sd_…`)를 싣기 시작했으므로, 여기에도 같은 방 id 가 들어가야 한다.

    그런데 `peer_ids` 는 **username 이어야만 하는** 값이다 — 서버가 그 목록으로
    누구에게 push 할지 정하고 관계 테이블과 교집합을 내기 때문이다. 그래서 앱이
    `conversation_ids` 를 따로 싣고(`room-presence-gate`), 이 함수는 그 목록을
    기록한다. 없으면 옛 클라이언트라 예전대로 `peer_ids` 로 떨어진다 — 그 빌드는
    K_author 축도 username 이라 축이 그대로 맞는다.
    """
    if not room_ids:
        return
    async with manager.lock:
        if present:
            manager.active_rooms[sender_id].update(room_ids)
            return
        rooms = manager.active_rooms.get(sender_id)
        if rooms is None:
            return
        rooms.difference_update(room_ids)
        if not rooms:
            manager.active_rooms.pop(sender_id, None)


async def _blocked_outside_secret_groups(db, sender_id: str, peers: list[str]) -> set[str]:
    """`peers` 중 생존 증명 · 복구 신호를 **보내지 않을** 사람 (2026-10-27).

    sender 와 어느 쪽으로든 차단 관계이면서 비밀 단톡(`sg_`)을 같이 쓰지 않는 사람이다.
    막힌 상대가 이 신호로 내가 모듈을 붙였는지 · 켜져 있는지를 실시간으로 보지 못하게 한다.

    ## 왜 비밀 단톡을 같이 쓰면 보내나

    받는 앱은 생존 증명이 90초 끊긴 작성자의 1:1 키와 **그룹 키를 함께** 버린다
    (앱 `author-alive-tracker.ts` · `expireSilentAuthors`). 그래서 차단을 이유로 생존 증명을
    끊으면 같이 쓰는 비밀 단톡까지 잠긴다 — 단톡은 차단의 영향을 받지 않아야 한다. 복구 신호
    (`restore_kauthor`)는 회수의 짝이라 같은 범위로 보낸다. 1:1 키 자체는 여전히 못 받는다 —
    `kauthor_request` · `kauthor_response` 는 차단한 쌍이면 단톡과 상관없이 막힌다.

    관계 행(peer_kauthor_meta)은 지우지 않는다 — 차단을 풀면 그대로 다시 가야 한다.
    """
    if not peers:
        return set()
    blocked = await relationships.blocked_among(db, sender_id, peers)
    if not blocked:
        return blocked
    return blocked - await relationships.secret_group_sharers(db, blocked, sender_id)


async def _handle_author_offline(sender_id: str, raw: dict) -> None:
    """Alice 의 author_offline 신호 처리 · K_author 즉시 revocation broadcast.

    Alice 자석 뗌 → Alice 폰 Hall 감지 → 서버 이 이벤트 전송. 서버는 sender_id
    가 K_author 관계를 맺고 있는 peer 목록을 peer_kauthor_meta 에서 조회해
    각 peer 에게 revoke_kauthor 를 push. Bob 폰 수신 → Alice K_author cache
    zeroize · UI 즉시 lock.

    보안:
    - JWT 검증된 sender_id 만 신뢰 · payload 의 author_id 는 무시 (자기 자신만 offline 가능)
    - Zero-knowledge · 발신자 · 수신자 · peer 목록만 서버 관찰 (콘텐츠 무관)
    - Rate limit 없음 (자석 뗌 · 자주 하는 이벤트 아님 · 남용 시 client bug)

    P2-CD Step 3 · room_ids 배열 → peer_ids 배열 (계획서 결정 사항).
    """
    # 자석 뗌(이유 없음)은 기기 단위 — 친구 프로필 배지의 처음 값으로 남긴다. 관계 행이
    # 없어 아래에서 돌아가더라도 기록은 해야 한다. 동시 접속(copresence)은 방 단위라 뺀다.
    if raw.get("reason") != "copresence":
        await manager.mark_module_seen(sender_id, PHONE_DEVICE_ID, False)
    # 회수는 차단한 상대에게도 보낸다 (2026-10-27) — 잠그기만 하고 아무것도 주지 않는다.
    # 빼면 차단 직후 자석을 떼도 막힌 상대 화면은 생존 증명 침묵(90초)까지 그대로 열려 있다.
    async with get_db() as db:
        all_peers = await list_peers_for(db, sender_id)
    peer_ids = _scoped_peers(all_peers, raw)
    if not peer_ids:
        return
    conversation_ids = _declared_conversations(raw)

    if raw.get("reason") == "copresence":
        await _record_room_presence(sender_id, conversation_ids or peer_ids, present=False)

    payload = {
        "kind": "revoke_kauthor",
        "author_id": sender_id,
        "peer_ids": peer_ids,
        # K_author 축은 라우팅 축과 다른 값이다 (방 id). 받는 쪽이 이 목록으로
        # 캐시를 회수한다 — 없으면 옛 계약대로 peer_ids 로 떨어진다.
        **({"conversation_ids": conversation_ids} if conversation_ids else {}),
        **_copresence_reason(raw),
    }
    for peer in peer_ids:
        await _push_to_recipient(peer, payload)


async def _handle_author_alive(sender_id: str, raw: dict) -> None:
    """서명된 생존 증명 중계 — Alice 모듈 → Alice 앱 → 여기 → peer 들.

    ## 왜 있는가

    `revoke_kauthor` 는 **신호가 오면 잠그는** 방식이라, 그 신호가 못 가면
    (서버 다운 · 상대의 비행기 모드) 상대는 K_author 를 계속 들고 읽는다. 이
    프레임은 반대로 **끊기면 잠근다** — 수신자가 90초 침묵 시 폐기한다.

    ## 서버는 아무것도 판단하지 않는다

    `attest_base64` 는 모듈이 Ed25519 로 서명한 72B 다. 서버는 열지도, 만들지도
    못한다 — **이 서버가 적대적이어도** 가짜 생존 증명을 지어낼 수 없다는 것이
    이 설계의 핵심이다. 그래서 여기서는 검증하지 않고 그대로 중계한다 (수신자
    앱이 모듈 identity pub 으로 검증).

    author_id 는 payload 를 믿지 않고 JWT sender_id 로 덮어쓴다 (남의 생존을
    대신 주장하지 못하게).

    큐잉하지 않는다 — 생존 증명은 **지금** 살아 있다는 뜻이라, 나중에 배달되면
    거짓이 된다. 오프라인 peer 는 다음 프레임을 받으면 되고, 못 받으면 잠기는
    것이 정답이다.
    """
    attest = raw.get("attest_base64")
    if not isinstance(attest, str) or not attest:
        return
    async with get_db() as db:
        all_peers = await list_peers_for(db, sender_id)
        # 차단한 상대는 빼되, 비밀 단톡을 같이 쓰면 보낸다 — 끊으면 그 단톡 키까지 버려진다.
        skip = await _blocked_outside_secret_groups(db, sender_id, all_peers)
    peer_ids = [p for p in all_peers if p not in skip]
    if not peer_ids:
        return

    payload = {
        "kind": "author_alive",
        "author_id": sender_id,
        "attest_base64": attest,
    }
    for peer in peer_ids:
        await _push_to_recipient(peer, payload)


async def _handle_author_online(sender_id: str, raw: dict) -> None:
    """Alice 의 author_online 신호 처리 · K_author 자동 복구 broadcast.

    Alice 자석 다시 붙임 → Mutual Auth 완결 → phase='ready' 도달 시 발신. 서버는
    sender_id 가 관계를 맺고 있는 peer 목록에 restore_kauthor 를 push. Bob 폰
    수신 → acquireRemoteKAuthor 자동 재획득 · UI 자동 잠금 해제.

    revoke 와 대칭 · offline 이후 online 짝 필수. 자석 뗐다가 다시 붙였을 때
    Bob 이 대화창을 나갔다 다시 들어와야 갱신되던 UX 문제 해결.

    보안:
    - JWT sender_id 만 신뢰 · payload 의 author_id 는 무시.
    - Zero-knowledge · 참여 peer 목록만 관찰.
    - Rate limit 없음 (모듈 붙임 · 자주 하는 이벤트 아님).
    """
    # 위 author_offline 과 대칭 — 관계 행이 없어도 기록한다.
    if raw.get("reason") != "copresence":
        await manager.mark_author_online(sender_id)
    async with get_db() as db:
        all_peers = await list_peers_for(db, sender_id)
        scoped = _scoped_peers(all_peers, raw)
        # 생존 증명과 같은 범위 — 차단한 상대는 빼되 비밀 단톡을 같이 쓰면 보낸다.
        skip = await _blocked_outside_secret_groups(db, sender_id, scoped)
    if not scoped:
        return
    conversation_ids = _declared_conversations(raw)

    # 재실 기록이 push 보다 **먼저** 와야 한다. 상대는 이 push 를 받자마자 다시
    # 요청하는데, 그때 게이트가 아직 "안 들어와 있음" 을 보면 영영 막힌다.
    # 재실은 내 기록이라 차단으로 빠지는 상대와 상관없이 남긴다 — 회수 쪽과 대칭.
    if raw.get("reason") == "copresence":
        await _record_room_presence(sender_id, conversation_ids or scoped, present=True)

    peer_ids = [p for p in scoped if p not in skip]
    if not peer_ids:
        return

    payload = {
        "kind": "restore_kauthor",
        "author_id": sender_id,
        "peer_ids": peer_ids,
        # 받는 쪽이 이 목록으로 K_author 를 재획득한다 (방 축). 위 revoke 와 대칭.
        **({"conversation_ids": conversation_ids} if conversation_ids else {}),
        **_copresence_reason(raw),
    }
    for peer in peer_ids:
        await _push_to_recipient(peer, payload)


async def _push_error(recipient_id: str, peer_user_id: str | None, error: str) -> None:
    """recipient 에게 error 프레임 push. peer_user_id 가 없으면 빈 문자열."""
    safe_peer = peer_user_id if isinstance(peer_user_id, str) else ""
    try:
        payload = KAuthorErrorPayload(
            kind="kauthor_response",
            peer_user_id=safe_peer,
            error=error,  # type: ignore[arg-type]
        ).model_dump()
    except ValidationError:
        # peer_user_id 조차 형식이 안 맞으면 원시 dict 로 전송 (검증 실패 통지가
        # 목적 · 이때 스키마 재검증에 막혀서 응답조차 못 주는 상황을 피한다).
        payload = {"kind": "kauthor_response", "peer_user_id": safe_peer, "error": error}
    await _push_to_recipient(recipient_id, payload)
