"""정상 채팅 그룹 SKDM 릴레이 라우터 테스트 (P2-B 이후).

P2-B (2026-08-03) 로 · 그룹 create/invite/leave/members 라우터는 · 봉인
GroupState (`/groups/*` · `api/routers/groups.py`) 로 이관됐다. 여기 라우터
(`/normal_e2ee/api/routers/groups.py`) 는 · SKDM opaque fanout 만 담당.

서버는 · 봉인 GroupState 를 · 열지 못하므로 · 클라이언트가 · 계산한 · recipient
리스트를 · 그대로 · fanout · 한다. 다만 봉투마다 `/messages/send` 의 단톡 봉투와 같은
판정을 건다 (2026-10-29 · 맨 아래 `키 배포 게이트` 절).
"""

import asyncio
import hashlib

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from binu_server.api.routers.normal_e2ee import messages as messages_module
from binu_server.db import models

# Phase A · 256-bit group id (docs/GROUP_ID_SIGNAL_PARITY.md · 앱 생성 · 서버는 opaque relay).
_G256 = "g_" + "ab" * 32  # 66자
_G256B = "g_" + "12" * 32
_G256C = "g_" + "34" * 32
_SG256 = "sg_" + "cd" * 32  # 67자


async def _make_users(client, register_user):
    ta = await register_user(client, "alice", "pw", "01000000401")
    tb = await register_user(client, "bobby", "pw", "01000000402")
    tc = await register_user(client, "carol", "pw", "01000000403")
    return ta, tb, tc


async def test_sender_key_dist_fanout(client, register_user, auth_headers, b64):
    """SKDM 봉투를 · 각 recipient · MessageQueue 에 · 큐잉."""
    ta, _, _ = await _make_users(client, register_user)
    dist = await client.post(
        "/groups/sender_key_dist",
        json={
            "group_id": _G256,
            "envelopes": [
                {"recipient_id": "bobby", "envelope_base64": b64(b"seed_for_bobby")},
                {"recipient_id": "carol", "envelope_base64": b64(b"seed_for_carol")},
            ],
        },
        headers=auth_headers(ta),
    )
    assert dist.status_code == 200, dist.text
    assert dist.json()["fanout_count"] == 2

    from sqlalchemy import select as _select

    from binu_server.db.normal_e2ee import MessageQueue

    async with client.session_factory() as db:
        rows = (
            (
                await db.execute(
                    _select(MessageQueue).order_by(MessageQueue.id.asc())
                )
            )
            .scalars()
            .all()
        )
    by_recipient = {row.recipient_id: row.envelope_base64 for row in rows}
    assert by_recipient == {
        "bobby": b64(b"seed_for_bobby"),
        "carol": b64(b"seed_for_carol"),
    }


async def test_sender_key_dist_returns_delivered_list(
    client, register_user, auth_headers, b64
):
    """`decodeSenderKeyDistributionResponse` 는 · retry 대상을 · `delivered` 로 · 계산."""
    ta, _, _ = await _make_users(client, register_user)
    dist = await client.post(
        "/groups/sender_key_dist",
        json={
            "group_id": _G256B,
            "envelopes": [
                {"recipient_id": "bobby", "envelope_base64": b64(b"seed_bobby")},
                {"recipient_id": "carol", "envelope_base64": b64(b"seed_carol")},
            ],
        },
        headers=auth_headers(ta),
    )
    assert dist.status_code == 200
    body = dist.json()
    assert body["status"] == "ok"
    assert body["fanout_count"] == 2
    assert set(body["delivered"]) == {"bobby", "carol"}


async def test_sender_key_dist_requires_auth(client, b64):
    resp = await client.post(
        "/groups/sender_key_dist",
        json={
            "group_id": _G256C,
            "envelopes": [{"recipient_id": "bobby", "envelope_base64": b64(b"x")}],
        },
    )
    assert resp.status_code == 401


# ---------------------------------------------------------------------------
# POST /groups/{group_id}/sender_key_dist/request · UnknownGroup 자동 복구
# ---------------------------------------------------------------------------


async def test_sender_key_dist_request_ok(client, register_user, auth_headers):
    """P2-B 이후 · 서버는 · 그룹/멤버 존재 여부 · 검증하지 않고 · sender 에게 signal push.

    Fire-and-forget · sender 오프라인이면 · silently · drop · 응답은 · 200.
    """
    ta, tb, _ = await _make_users(client, register_user)
    _ = ta
    resp = await client.post(
        "/groups/g_deadbeef04/sender_key_dist/request",
        json={"sender_id": "alice"},
        headers=auth_headers(tb),
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "ok"


async def test_sender_key_dist_request_requires_auth(client, register_user):
    ta, _, _ = await _make_users(client, register_user)
    resp = await client.post(
        "/groups/g_x/sender_key_dist/request",
        json={"sender_id": "alice"},
    )
    assert resp.status_code == 401
    _ = ta


# ---------------------------------------------------------------------------
# Phase A · 256-bit group id 회귀 (2026-08-06)
#
# Phase A 에서 group id 가 앱 생성 256-bit (`g_`/`sg_` + hex64) 로 바뀌었는데
# schemas/normal_e2ee.py 만 옛 패턴에 머물러 **새 형식 그룹의 SKDM·메시지가
# 전부 422** 였다 (그룹 채팅 자체가 동작 불능). 아래 테스트는 그 회귀를 고정한다.
# 기존 테스트가 전부 옛 단축 id (`g_deadbeef01`) 만 써서 놓쳤던 자리다.
# ---------------------------------------------------------------------------

async def test_sender_key_dist_accepts_256bit_group_id(
    client, register_user, auth_headers, b64
):
    """Phase A 정상 그룹 id (g_ + hex64) 로 SKDM fanout 이 통과해야 한다."""
    ta, _, _ = await _make_users(client, register_user)
    resp = await client.post(
        "/groups/sender_key_dist",
        json={
            "group_id": _G256,
            "envelopes": [{"recipient_id": "bobby", "envelope_base64": b64(b"seed")}],
        },
        headers=auth_headers(ta),
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["fanout_count"] == 1


async def test_sender_key_dist_accepts_secret_group_id(
    client, register_user, auth_headers, b64
):
    """비밀 그룹 id (sg_ + hex64 · 67자) 도 통과해야 한다."""
    ta, _, _ = await _make_users(client, register_user)
    resp = await client.post(
        "/groups/sender_key_dist",
        json={
            "group_id": _SG256,
            "envelopes": [{"recipient_id": "bobby", "envelope_base64": b64(b"seed")}],
        },
        headers=auth_headers(ta),
    )
    assert resp.status_code == 200, resp.text


async def test_message_send_accepts_256bit_conversation_id(
    client, register_user, auth_headers, b64
):
    """그룹 fan-out 은 conversation_id 를 항상 싣는다 — 새 형식이 통과해야 한다.

    이 필드를 싣는 경로는 그룹 하나뿐이다 (1:1 은 정상·비밀 모두 미전달 ·
    비밀 1:1 은 `kind='secret'` 로 라우팅 · normal-message-api.ts 참고).
    """
    ta, _, _ = await _make_users(client, register_user)
    for cid in (_G256, _SG256):
        resp = await client.post(
            "/messages/send",
            json={
                "recipient_id": "bobby",
                "envelope_base64": b64(b"opaque"),
                "conversation_id": cid,
            },
            headers=auth_headers(ta),
        )
        assert resp.status_code == 200, f"{cid} rejected: {resp.text}"


async def test_message_send_still_rejects_malformed_conversation_id(
    client, register_user, auth_headers, b64
):
    """인젝션 방어 + 규약 단일화 — group.py 정본 패턴을 벗어나면 전부 422.

    옛 단축 id (`g_deadbeef01`) 와 레거시 방 id (`r_...`) 도 이제 거부한다.
    배포 전이라 마이그레이션 대상이 없고, 같은 값에 두 규약이 공존하는 것이
    바로 이번 회귀(Phase A 때 한쪽만 갱신)의 원인이었기 때문이다.
    """
    ta, _, _ = await _make_users(client, register_user)
    for bad in (
        "../../etc/passwd",
        "g_" + "zz" * 32,  # non-hex
        "g_" + "ab" * 33,  # hex 66 · 상한 초과
        "x_" + "ab" * 32,  # 알 수 없는 접두
        "g_deadbeef01",  # 옛 단축 형식 · Phase A 규약 위반
        "r_c9654c5b",  # 레거시 방 id · 그룹 축 아님
    ):
        resp = await client.post(
            "/messages/send",
            json={
                "recipient_id": "bobby",
                "envelope_base64": b64(b"opaque"),
                "conversation_id": bad,
            },
            headers=auth_headers(ta),
        )
        assert resp.status_code == 422, f"{bad} should be rejected"


# ---------------------------------------------------------------------------
# 키 배포 게이트 (2026-10-29) — SKDM · 그룹 마스터 키
#
# 두 엔드포인트는 아무 검사 없이 아무 group_id 로 아무에게나 큐 · 라이브 push 를 했다. 받는
# 앱은 모르는 그룹이라도 Sender Chain · 마스터 키를 설치하고 그 뒤 단톡 메시지를 알림과 함께
# 띄웠다 — `/messages/send` 에 건 차단 · 비공개 게이트를 키 배포로 돌아 건너뛰었다. 이제
# 봉투마다 `/messages/send` 의 단톡 봉투와 같은 판정을 건다:
#   - 방 행이 있는 진짜 단톡 → 멤버십만(멤버끼리의 차단은 안 본다) · 멤버 아닌 발신자는 403.
#   - 방 행이 없는 id → 차단한 쌍 · 승인 전 비공개 계정 몫만 건너뛴다.
# 건너뛴 봉투는 큐 · 라이브 push 가 없고, 응답은 200 이며 그 사람도 `delivered` 에 남는다(옛
# 앱이 실패로 보고 매 발신마다 다시 보내지 않게). 사유는 `skipped` 로만 덧붙는다.
# ---------------------------------------------------------------------------

_ROOM_GROUP = "g_" + "ef" * 32
_ROOM_SECRET_GROUP = "sg_" + "fe" * 32
_ROOMLESS_GROUP = "g_" + "a1" * 32
_ROOMLESS_SECRET_GROUP = "sg_" + "b2" * 32


class _PushSpy:
    def __init__(self):
        self.calls: list[tuple[str, dict]] = []

    async def __call__(self, recipient_id: str, item: dict) -> None:
        self.calls.append((recipient_id, item))

    @property
    def recipients(self) -> list[str]:
        return sorted(r for r, _ in self.calls)


async def _settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


async def _queue_rows(client) -> list[tuple[str, str | None]]:
    from sqlalchemy import select as _select

    from binu_server.db.normal_e2ee import MessageQueue

    async with client.session_factory() as db:
        rows = (await db.execute(_select(MessageQueue))).scalars().all()
    return sorted((row.recipient_id, row.conversation_id) for row in rows)


async def _make_room(client, room_id: str, members: list[str]) -> None:
    async with client.session_factory() as db:
        db.add(models.Room(id=room_id, name="키 배포 테스트방", conversation_type="group"))
        await db.flush()
        for username in members:
            db.add(models.RoomMember(room_id=room_id, username=username))
        await db.commit()


async def _block(client, blocker: str, blocked: str) -> None:
    async with client.session_factory() as db:
        db.add(models.UserBlock(blocker_username=blocker, blocked_username=blocked))
        await db.commit()


async def _follow(client, follower: str, followee: str) -> None:
    async with client.session_factory() as db:
        db.add(models.Follow(follower_username=follower, followee_username=followee))
        await db.commit()


async def _skdm(client, token, auth_headers, b64, group_id: str, recipients: list[str]):
    return await client.post(
        "/groups/sender_key_dist",
        json={
            "group_id": group_id,
            "envelopes": [
                {"recipient_id": r, "envelope_base64": b64(f"seed_{r}".encode())}
                for r in recipients
            ],
        },
        headers=auth_headers(token),
    )


async def _master_key(client, token, auth_headers, b64, group_id: str, recipients: list[str]):
    return await client.post(
        f"/groups/{group_id}/master_key_dist",
        json={
            "envelopes": [
                {"recipient_id": r, "envelope_base64": b64(f"mk_{r}".encode())} for r in recipients
            ]
        },
        headers=auth_headers(token),
    )


async def test_skdm_to_real_group_members_is_delivered_even_between_a_blocked_pair(
    client, register_user, auth_headers, b64, monkeypatch
):
    """진짜 단톡(방 행 있음)은 예전처럼 배달한다 — 멤버끼리의 차단은 보지 않고, 응답 모양도 그대로."""
    ta, _, _ = await _make_users(client, register_user)
    live = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    for group in (_ROOM_GROUP, _ROOM_SECRET_GROUP):
        await _make_room(client, group, ["alice", "bobby", "carol"])
    await _block(client, "bobby", "alice")

    for group in (_ROOM_GROUP, _ROOM_SECRET_GROUP):
        resp = await _skdm(client, ta, auth_headers, b64, group, ["bobby", "carol"])
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body == {"status": "ok", "fanout_count": 2, "delivered": ["bobby", "carol"]}
    await _settle()

    assert await _queue_rows(client) == sorted(
        (r, g) for r in ("bobby", "carol") for g in (_ROOM_GROUP, _ROOM_SECRET_GROUP)
    )
    assert live.recipients == ["bobby", "bobby", "carol", "carol"]
    assert {item["conversation_id"] for _, item in live.calls} == {
        _ROOM_GROUP,
        _ROOM_SECRET_GROUP,
    }


async def test_skdm_to_someone_not_in_the_real_group_is_skipped(
    client, register_user, auth_headers, b64, monkeypatch
):
    """방에 없는 사람(나간 사람) 몫만 건너뛴다. 그 사람도 `delivered` 에 남아 옛 앱이 다시 보내지 않는다."""
    ta, _, _ = await _make_users(client, register_user)
    live = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    await _make_room(client, _ROOM_GROUP, ["alice", "bobby"])

    resp = await _skdm(client, ta, auth_headers, b64, _ROOM_GROUP, ["bobby", "carol"])
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "ok"
    assert body["delivered"] == ["bobby", "carol"]
    assert body["fanout_count"] == 1
    assert body["skipped"] == [{"recipient_id": "carol", "reason": "recipient_not_member"}]
    await _settle()

    assert await _queue_rows(client) == [("bobby", _ROOM_GROUP)]
    assert live.recipients == ["bobby"]


async def test_skdm_from_a_non_member_of_a_real_group_is_rejected(
    client, register_user, auth_headers, b64, monkeypatch
):
    """멤버가 아닌 발신자는 `/messages/send` 처럼 403 — 앞 봉투까지 아무것도 큐에 들어가지 않는다."""
    _, _, tc = await _make_users(client, register_user)
    live = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    await _make_room(client, _ROOM_GROUP, ["alice", "bobby"])

    resp = await _skdm(client, tc, auth_headers, b64, _ROOM_GROUP, ["alice", "bobby"])
    assert (resp.status_code, resp.json()["detail"]) == (403, "not a member of this group")
    await _settle()

    assert await _queue_rows(client) == []
    assert live.calls == []


async def test_skdm_with_a_roomless_group_id_between_a_blocked_pair_is_skipped(
    client, register_user, auth_headers, b64, monkeypatch
):
    """방 행이 없는 `g_` · `sg_` id 로는 차단을 건너뛰지 못한다 — 큐 · 라이브 push 없이 200."""
    ta, tb, _ = await _make_users(client, register_user)
    live = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    await _block(client, "bobby", "alice")

    for token, to in ((ta, "bobby"), (tb, "alice")):
        for group in (_ROOMLESS_GROUP, _ROOMLESS_SECRET_GROUP):
            resp = await _skdm(client, token, auth_headers, b64, group, [to])
            assert resp.status_code == 200, resp.text
            body = resp.json()
            assert body["status"] == "ok"
            assert body["delivered"] == [to]
            assert body["fanout_count"] == 0
            assert body["skipped"] == [{"recipient_id": to, "reason": "blocked"}]
    await _settle()

    assert await _queue_rows(client) == []
    assert live.calls == []


async def test_skdm_with_a_roomless_group_id_to_an_unapproved_private_recipient_is_skipped(
    client, register_user, auth_headers, b64, monkeypatch
):
    """비공개 계정의 승인 전 사람 몫만 건너뛰고, 같은 묶음의 공개 계정 몫은 그대로 간다."""
    ta, tb, _ = await _make_users(client, register_user)
    live = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    resp = await client.patch("/me/privacy", json={"is_private": True}, headers=auth_headers(tb))
    assert resp.status_code == 200
    await _follow(client, "alice", "bobby")  # 승인 대기 요청

    resp = await _skdm(client, ta, auth_headers, b64, _ROOMLESS_GROUP, ["bobby", "carol"])
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["delivered"] == ["bobby", "carol"]
    assert body["fanout_count"] == 1
    assert body["skipped"] == [{"recipient_id": "bobby", "reason": "recipient_private"}]
    await _settle()
    assert await _queue_rows(client) == [("carol", _ROOMLESS_GROUP)]
    assert live.recipients == ["carol"]

    # 승인(bobby → alice 맞추가) 뒤에는 간다.
    await _follow(client, "bobby", "alice")
    resp = await _skdm(client, ta, auth_headers, b64, _ROOMLESS_GROUP, ["bobby"])
    assert resp.json() == {"status": "ok", "fanout_count": 1, "delivered": ["bobby"]}
    await _settle()
    assert live.recipients == ["bobby", "carol"]


async def test_master_key_to_real_group_members_is_delivered_with_the_old_shape(
    client, register_user, auth_headers, b64, monkeypatch
):
    """진짜 단톡의 마스터 키 배포는 예전처럼 간다 — 응답에 `skipped` 키도 없다."""
    ta, _, _ = await _make_users(client, register_user)
    live = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    await _make_room(client, _ROOM_GROUP, ["alice", "bobby", "carol"])
    await _block(client, "carol", "alice")

    resp = await _master_key(client, ta, auth_headers, b64, _ROOM_GROUP, ["bobby", "carol"])
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"status": "ok", "delivered": ["bobby", "carol"]}
    await _settle()

    assert await _queue_rows(client) == [("bobby", _ROOM_GROUP), ("carol", _ROOM_GROUP)]
    assert live.recipients == ["bobby", "carol"]


async def test_master_key_is_gated_like_skdm(client, register_user, auth_headers, b64, monkeypatch):
    """마스터 키도 SKDM 과 같은 판정 — 방에 없는 사람 · 방 행 없는 id 의 차단한 쌍 · 비공개
    계정의 승인 전 사람 몫은 건너뛰고, 멤버 아닌 발신자는 403."""
    ta, tb, tc = await _make_users(client, register_user)
    live = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    await _make_room(client, _ROOM_GROUP, ["alice", "bobby"])
    await _block(client, "bobby", "alice")
    resp = await client.patch("/me/privacy", json={"is_private": True}, headers=auth_headers(tc))
    assert resp.status_code == 200

    resp = await _master_key(client, ta, auth_headers, b64, _ROOM_GROUP, ["bobby", "carol"])
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "status": "ok",
        "delivered": ["bobby", "carol"],
        "skipped": [{"recipient_id": "carol", "reason": "recipient_not_member"}],
    }

    resp = await _master_key(
        client, ta, auth_headers, b64, _ROOMLESS_SECRET_GROUP, ["bobby", "carol"]
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "status": "ok",
        "delivered": ["bobby", "carol"],
        "skipped": [
            {"recipient_id": "bobby", "reason": "blocked"},
            {"recipient_id": "carol", "reason": "recipient_private"},
        ],
    }

    resp = await _master_key(client, tc, auth_headers, b64, _ROOM_GROUP, ["alice"])
    assert (resp.status_code, resp.json()["detail"]) == (403, "not a member of this group")
    await _settle()

    assert await _queue_rows(client) == [("bobby", _ROOM_GROUP)]
    assert live.recipients == ["bobby"]
    _ = tb


async def test_master_key_with_a_non_group_path_id_is_gated_too(
    client, register_user, auth_headers, b64, monkeypatch
):
    """path id 는 형식 검사가 없다. `g_` · `sg_` 가 아닌 id 의 프레임은 받는 앱이 1:1 로 열기 때문에
    방 행이 없는 id 처럼 차단 · 비공개를 본다 — 막힌 쌍은 건너뛰고, 공개 계정은 예전처럼 간다."""
    ta, _, _ = await _make_users(client, register_user)
    live = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    await _block(client, "bobby", "alice")

    resp = await _master_key(client, ta, auth_headers, b64, "not_a_group", ["bobby", "carol"])
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "status": "ok",
        "delivered": ["bobby", "carol"],
        "skipped": [{"recipient_id": "bobby", "reason": "blocked"}],
    }
    await _settle()

    assert await _queue_rows(client) == [("carol", "not_a_group")]
    assert live.recipients == ["carol"]


# --------------------------------------------------------------------------- #
# 공개 계정으로 직접 초대받은 멤버의 왕복 (2026-11-05)
# --------------------------------------------------------------------------- #


async def _publish_keys(client, token, auth_headers, b64, username: str) -> None:
    """identity + 서명된 prekey + one-time prekey — 남이 X3DH 를 시작할 수 있는 상태로 만든다."""
    priv = Ed25519PrivateKey.generate()
    resp = await client.post(
        "/identity/register",
        json={
            "user_id": username,
            "identity_pub_base64": b64(priv.public_key().public_bytes_raw()),
        },
        headers=auth_headers(token),
    )
    assert resp.status_code == 201, resp.text
    spk_pub = hashlib.sha256(f"spk:{username}".encode()).digest()
    resp = await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 1,
            "signed_prekey_pub_base64": b64(spk_pub),
            "signed_prekey_signature_base64": b64(priv.sign(bytes([0x05]) + spk_pub)),
            "signed_prekey_timestamp_ms": 1_000_000,
            "one_time_prekeys": [
                {"key_id": i, "public_key_base64": b64(f"otp_{username}_{i}".encode())}
                for i in range(1, 5)
            ],
        },
        headers=auth_headers(token),
    )
    assert resp.status_code == 201, resp.text


async def test_public_one_way_member_works_end_to_end_in_a_normal_group(
    client, register_user, auth_headers, b64, monkeypatch
):
    """alice 가 공개 계정 bobby 를 한쪽 추가로 초대한다. carol 은 alice 의 친구인 비공개 계정이고
    bobby 를 추가하지 않았다. 그래도 bobby 는 키를 받고 주고, 메시지를 양쪽으로 주고받는다."""
    ta, tb, tc = await _make_users(client, register_user)
    live = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    await _follow(client, "alice", "bobby")
    await _follow(client, "alice", "carol")
    await _follow(client, "carol", "alice")
    resp = await client.patch("/me/privacy", json={"is_private": True}, headers=auth_headers(tc))
    assert resp.status_code == 200, resp.text
    for token, username in ((ta, "alice"), (tb, "bobby"), (tc, "carol")):
        await _publish_keys(client, token, auth_headers, b64, username)

    created = await client.post(
        "/conversations/group",
        json={"id": _ROOM_GROUP, "title": "공개 초대", "member_usernames": ["bobby", "carol"]},
        headers=auth_headers(ta),
    )
    assert created.status_code == 200, created.text

    # 1) identity · prekey 번들 — 나를 추가하지 않은 사람 것도 받는다.
    for token, target in ((ta, "bobby"), (tb, "alice"), (tb, "carol"), (tc, "bobby")):
        resp = await client.get(f"/identity/{target}", headers=auth_headers(token))
        assert resp.status_code == 200, resp.text
        resp = await client.get(f"/prekeys/{target}", headers=auth_headers(token))
        assert resp.status_code == 200, resp.text
        assert resp.json()["one_time_prekey"] is not None

    # 2) 마스터 키 — 방장에서 친구 아닌 멤버로.
    resp = await _master_key(client, ta, auth_headers, b64, _ROOM_GROUP, ["bobby", "carol"])
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"status": "ok", "delivered": ["bobby", "carol"]}

    # 3) SKDM — 초대받은 사람에게서도, 비공개 멤버에게서도 간다.
    expected = {"tb": ["alice", "carol"], "tc": ["alice", "bobby"], "ta": ["bobby", "carol"]}
    for label, token in (("ta", ta), ("tb", tb), ("tc", tc)):
        resp = await _skdm(client, token, auth_headers, b64, _ROOM_GROUP, expected[label])
        assert resp.status_code == 200, resp.text
        assert resp.json() == {
            "status": "ok",
            "fanout_count": 2,
            "delivered": expected[label],
        }

    # 4) 단톡 메시지 — bobby ↔ carol 양쪽으로.
    for token, recipient in ((tb, "carol"), (tb, "alice"), (tc, "bobby"), (ta, "bobby")):
        resp = await client.post(
            "/messages/send",
            json={
                "recipient_id": recipient,
                "envelope_base64": b64(b"group message"),
                "conversation_id": _ROOM_GROUP,
            },
            headers=auth_headers(token),
        )
        assert resp.status_code == 200, resp.text
        assert "skipped" not in resp.json()

    await _settle()
    rows = await _queue_rows(client)
    # 마스터 키 2 + SKDM 6 + 메시지 4 — 빠진 봉투가 없다.
    assert len(rows) == 12
    assert {group for _, group in rows} == {_ROOM_GROUP}
    assert rows.count(("carol", _ROOM_GROUP)) == 4

    # 방 밖의 1:1 게이트는 그대로다 — 비공개 carol 은 bobby 를 추가하지 않았다.
    resp = await client.post(
        "/messages/send",
        json={"recipient_id": "carol", "envelope_base64": b64(b"direct")},
        headers=auth_headers(tb),
    )
    assert (resp.status_code, resp.json()["detail"]) == (403, "recipient_private")
