"""1:1 봉투 · 세션 재수립 · peer 신호의 관계 게이트 (2026-10-27).

`POST /messages/send` (conversation_id 없음 = 1:1):
  - 어느 쪽이든 차단 → 200 `skipped: "blocked"` · 큐 · 라이브 · 알림 없음(`recipient_not_member`
    와 같은 모양 — 옛 앱이 실패로 보지 않고, 막힌 쪽은 차단을 모른다).
  - `message_kind == "secret"` → 더 보지 않는다(이미 있는 비밀 대화를 건드리지 않는다).
  - 그 밖(일반) → 비공개 계정이 승인하지 않은 사람이면 403 `recipient_private`.
  - 없는 받는 사람 · 공개 계정은 예전 그대로.
단톡 봉투(`conversation_id` = `g_` · `sg_`):
  - 서버에 방 행이 있는 진짜 단톡 → 멤버십만 본다. 멤버끼리의 차단은 보지 않는다.
  - 방 행이 없는 id(2026-10-29) → 1:1 과 같은 차단 · 비공개 판정을 건다. 다만 403 이 아니라
    200 `skipped: "blocked"` · `"recipient_private"` 이고 큐 · 라이브 · 알림이 없다. 지어낸 `g_`
    id 하나로 차단 · 비공개 게이트를 건너뛰고 알림까지 띄울 수 있었다.
`POST /messages/session_reset/request`: 차단한 쌍은 200 으로 끝내고 전달하지 않는다.
`POST /signals` (peer 축): 차단한 쌍은 200 `delivered: false` — 403 이 아니다.
"""

import asyncio

from sqlalchemy import func, select

from binu_server.api.routers.normal_e2ee import messages as messages_module
from binu_server.db import models
from binu_server.db.normal_e2ee import MessageQueue
from binu_server.realtime.manager import manager as realtime_manager


async def _queued(client) -> int:
    async with client.session_factory() as s:
        return (await s.execute(select(func.count()).select_from(MessageQueue))).scalar_one()


async def _settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


async def _block(client, blocker: str, blocked: str) -> None:
    async with client.session_factory() as s:
        s.add(models.UserBlock(blocker_username=blocker, blocked_username=blocked))
        await s.commit()


async def _follow(client, follower: str, followee: str) -> None:
    async with client.session_factory() as s:
        s.add(models.Follow(follower_username=follower, followee_username=followee))
        await s.commit()


async def _send(client, token, auth_headers, b64, recipient: str, **extra):
    return await client.post(
        "/messages/send",
        json={"recipient_id": recipient, "envelope_base64": b64(b"opaque"), **extra},
        headers=auth_headers(token),
    )


class _PushSpy:
    def __init__(self):
        self.calls: list[str] = []

    async def __call__(self, recipient_id: str, *_args, **_kwargs) -> int:
        self.calls.append(recipient_id)
        return 1


async def test_blocked_pair_is_skipped_without_queue_live_push_or_fcm(
    client, register_user, auth_headers, b64, monkeypatch
):
    ta = await register_user(client, "alice", "pw", "01000001101")
    tb = await register_user(client, "bobby", "pw", "01000001102")
    live = _PushSpy()
    fcm = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", fcm)
    await _block(client, "bobby", "alice")

    for token, to in ((ta, "bobby"), (tb, "alice")):
        for kind in (None, "secret"):
            extra = {"message_kind": kind} if kind else {}
            resp = await _send(client, token, auth_headers, b64, to, **extra)
            assert resp.status_code == 200, resp.text
            body = resp.json()
            assert (body["status"], body["skipped"]) == ("ok", "blocked")
            assert isinstance(body["delivery_receipt_id"], str)
    await _settle()

    assert await _queued(client) == 0
    assert live.calls == [] and fcm.calls == []


async def test_private_recipient_rejects_unapproved_normal_sends(
    client, register_user, auth_headers, b64
):
    ta = await register_user(client, "alice", "pw", "01000001103")
    tb = await register_user(client, "bobby", "pw", "01000001104")
    resp = await client.patch("/me/privacy", json={"is_private": True}, headers=auth_headers(tb))
    assert resp.status_code == 200
    await _follow(client, "alice", "bobby")  # 승인 대기 요청

    resp = await _send(client, ta, auth_headers, b64, "bobby")
    assert (resp.status_code, resp.json()["detail"]) == (403, "recipient_private")
    assert await _queued(client) == 0

    # 비밀 1:1 은 더 보지 않는다 — 이미 있는 비밀 대화를 건드리지 않는다.
    resp = await _send(client, ta, auth_headers, b64, "bobby", message_kind="secret")
    assert resp.status_code == 200
    assert "skipped" not in resp.json()

    # 비공개인 bobby 는 공개 alice 에게 보낼 수 있다(답장 방향).
    assert (await _send(client, tb, auth_headers, b64, "alice")).status_code == 200

    # 승인(bobby → alice 맞추가) 뒤에는 보낼 수 있다.
    await _follow(client, "bobby", "alice")
    resp = await _send(client, ta, auth_headers, b64, "bobby")
    assert resp.status_code == 200
    assert await _queued(client) == 3


async def test_public_and_unknown_recipients_keep_todays_behavior(
    client, register_user, auth_headers, b64
):
    ta = await register_user(client, "alice", "pw", "01000001105")
    await register_user(client, "bobby", "pw", "01000001106")

    # 아무 관계 없는 공개 계정 · 없는 사람 · 나 자신 — 모두 예전처럼 큐에 들어간다.
    for to in ("bobby", "nobody_xyz", "alice"):
        resp = await _send(client, ta, auth_headers, b64, to)
        assert resp.status_code == 200, to
        assert "skipped" not in resp.json()
    assert await _queued(client) == 3


ROOMLESS_GROUP = "g_" + "a" * 64
ROOMLESS_SECRET_GROUP = "sg_" + "b" * 64


async def _make_room(client, room_id: str, members: list[str]) -> None:
    async with client.session_factory() as s:
        s.add(models.Room(id=room_id, name="테스트 단톡", conversation_type="group"))
        await s.flush()
        for username in members:
            s.add(models.RoomMember(room_id=room_id, username=username))
        await s.commit()


async def test_group_envelopes_ignore_blocks_between_members(
    client, register_user, auth_headers, b64, monkeypatch
):
    """서버에 방 행이 있는 진짜 단톡은 차단과 상관없다 — 멤버십만 보고 그대로 배달한다."""
    ta = await register_user(client, "alice", "pw", "01000001107")
    tb = await register_user(client, "bobby", "pw", "01000001108")
    live = _PushSpy()
    fcm = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", fcm)
    group = "g_" + "c" * 64
    await _make_room(client, group, ["alice", "bobby"])
    await _block(client, "bobby", "alice")

    for token, to in ((ta, "bobby"), (tb, "alice")):
        resp = await _send(client, token, auth_headers, b64, to, conversation_id=group)
        assert resp.status_code == 200, resp.text
        assert "skipped" not in resp.json()
    await _settle()

    assert await _queued(client) == 2
    assert sorted(live.calls) == ["alice", "bobby"]
    assert sorted(fcm.calls) == ["alice", "bobby"]


async def test_roomless_group_id_between_a_blocked_pair_is_skipped(
    client, register_user, auth_headers, b64, monkeypatch
):
    """방 행이 없는 `g_` · `sg_` id 로는 차단을 건너뛰지 못한다 — 200 skipped · 큐 · 라이브 · 알림 없음."""
    ta = await register_user(client, "alice", "pw", "01000001115")
    tb = await register_user(client, "bobby", "pw", "01000001116")
    live = _PushSpy()
    fcm = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", fcm)
    await _block(client, "bobby", "alice")

    for token, to in ((ta, "bobby"), (tb, "alice")):
        for group in (ROOMLESS_GROUP, ROOMLESS_SECRET_GROUP):
            resp = await _send(client, token, auth_headers, b64, to, conversation_id=group)
            assert resp.status_code == 200, resp.text
            body = resp.json()
            assert (body["status"], body["skipped"]) == ("ok", "blocked")
            assert isinstance(body["delivery_receipt_id"], str)
    await _settle()

    assert await _queued(client) == 0
    assert live.calls == [] and fcm.calls == []


async def test_roomless_group_id_to_an_unapproved_private_recipient_is_skipped(
    client, register_user, auth_headers, b64, monkeypatch
):
    """방 행이 없는 id 는 비공개 계정 게이트도 받는다 — 403 이 아니라 200 skipped(옛 앱이 실패로
    띄우지 않게)."""
    ta = await register_user(client, "alice", "pw", "01000001117")
    tb = await register_user(client, "bobby", "pw", "01000001118")
    live = _PushSpy()
    fcm = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", fcm)
    resp = await client.patch("/me/privacy", json={"is_private": True}, headers=auth_headers(tb))
    assert resp.status_code == 200
    await _follow(client, "alice", "bobby")  # 승인 대기 요청

    for group in (ROOMLESS_GROUP, ROOMLESS_SECRET_GROUP):
        resp = await _send(client, ta, auth_headers, b64, "bobby", conversation_id=group)
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert (body["status"], body["skipped"]) == ("ok", "recipient_private")
    await _settle()
    assert await _queued(client) == 0
    assert live.calls == [] and fcm.calls == []

    # 비공개인 bobby 는 공개 alice 에게 보낼 수 있다 · 승인 뒤에는 alice 도 보낼 수 있다.
    resp = await _send(client, tb, auth_headers, b64, "alice", conversation_id=ROOMLESS_GROUP)
    assert "skipped" not in resp.json()
    await _follow(client, "bobby", "alice")
    resp = await _send(client, ta, auth_headers, b64, "bobby", conversation_id=ROOMLESS_GROUP)
    assert "skipped" not in resp.json()
    assert await _queued(client) == 2


async def test_session_reset_between_a_blocked_pair_is_not_relayed(
    client, register_user, auth_headers, monkeypatch
):
    await register_user(client, "alice", "pw", "01000001109")
    tb = await register_user(client, "bobby", "pw", "01000001110")
    live = _PushSpy()
    monkeypatch.setattr(messages_module, "_push_to_recipient", live)
    await _block(client, "alice", "bobby")

    resp = await client.post(
        "/messages/session_reset/request",
        json={"sender_id": "alice"},
        headers=auth_headers(tb),
    )

    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}
    assert live.calls == []


async def test_peer_signal_between_a_blocked_pair_is_dropped_with_200(
    client, register_user, auth_headers
):
    await register_user(client, "alice", "pw", "01000001111")
    tb = await register_user(client, "bobby", "pw", "01000001112")
    await _follow(client, "alice", "bobby")
    await _follow(client, "bobby", "alice")
    await _block(client, "alice", "bobby")

    resp = await client.post(
        "/signals",
        json={
            "type": "read_cursor",
            "local_message_id": "alice",
            "peer_user_id": "alice",
            "payload": {"up_to_ts": 1},
        },
        headers=auth_headers(tb),
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["delivered"] is False


async def test_peer_signal_to_a_private_account_needs_approval(client, register_user, auth_headers):
    await register_user(client, "alice", "pw", "01000001113")
    tb = await register_user(client, "bobby", "pw", "01000001114")
    await _follow(client, "bobby", "alice")

    body = {
        "type": "reaction",
        "local_message_id": "m1",
        "peer_user_id": "alice",
        "payload": {"emoji": "x"},
    }
    # 공개 alice — 한 방향 추가 사이에도 반응 · 읽음 같은 일반 신호는 간다.
    resp = await client.post("/signals", json=body, headers=auth_headers(tb))
    assert resp.status_code == 200, resp.text

    async with client.session_factory() as s:
        alice = await s.get(models.User, "alice")
        alice.is_private = True
        await s.commit()
    resp = await client.post("/signals", json=body, headers=auth_headers(tb))
    assert (resp.status_code, resp.json()["detail"]) == (403, "Peer relation not established")
