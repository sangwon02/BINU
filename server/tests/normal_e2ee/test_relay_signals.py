"""복구 요청 보관 · 전달 (2026-11-11).

단톡 키 재요청은 받는 사람이 접속해 있지 않으면 예전엔 버렸다. 모두가 한꺼번에 앱을 켜는 동안
요청이 사라져 단톡 메시지를 영영 못 열었다(운영 2026-11-11). 이제는 보관했다가 받는 사람이
`/kauthor/relay` 에 붙을 때 전한다. 프레임 모양은 그대로다(옛 앱 호환). 세션 재설정 요청은
보관하지 않는다 — 늦게 도착하면 그 사이 새로 맺은 세션을 다시 부순다.
"""

from datetime import timedelta

from sqlalchemy import select, update

from binu_server.db import session as _db
from binu_server.db.normal_e2ee import PendingRelaySignal, _now_utc
from binu_server.services import relay_signals


async def _make_users(client, register_user):
    ta = await register_user(client, "alice", "pw", "01000000201")
    tb = await register_user(client, "bobby", "pw", "01000000202")
    return ta, tb


async def _rows(recipient: str) -> list[PendingRelaySignal]:
    async with _db.AsyncSessionLocal() as s:
        return list(
            (
                await s.execute(
                    select(PendingRelaySignal).where(PendingRelaySignal.recipient_id == recipient)
                )
            )
            .scalars()
            .all()
        )


async def test_key_request_to_offline_sender_is_held_and_delivered_once(
    client, register_user, auth_headers
):
    _, tb = await _make_users(client, register_user)
    for _ in range(3):  # 밀린 요청이 여러 번 와도 한 줄
        resp = await client.post(
            "/groups/g_deadbeef04/sender_key_dist/request",
            json={"sender_id": "alice", "persist": True},
            headers=auth_headers(tb),
        )
        assert resp.status_code == 200, resp.text
    assert len(await _rows("alice")) == 1

    held = await relay_signals.peek("alice")
    assert [payload for _, payload in held] == [
        {"kind": "sender_key_dist_request", "group_id": "g_deadbeef04", "requester_id": "bobby"}
    ]
    # 보내기 전에는 남아 있다 — 보내다 끊기면 다음 접속에 다시 간다.
    assert len(await relay_signals.peek("alice")) == 1
    await relay_signals.drop([row_id for row_id, _ in held])
    assert await relay_signals.peek("alice") == []
    assert await _rows("alice") == []


async def test_session_reset_request_is_not_held(client, register_user, auth_headers):
    """늦게 도착한 세션 재설정은 그 사이 새로 맺은 세션을 부순다 — 보관하지 않는다."""
    _, tb = await _make_users(client, register_user)
    resp = await client.post(
        "/messages/session_reset/request",
        json={"sender_id": "alice"},
        headers=auth_headers(tb),
    )
    assert resp.status_code == 200, resp.text
    assert await _rows("alice") == []


async def test_key_request_is_held_when_only_message_socket_is_up(
    client, register_user, auth_headers, monkeypatch
):
    """앱은 키 재요청을 relay 소켓에서만 듣는다 — 메시지 소켓만 붙어 있으면 보관한다."""
    from binu_server.api.routers.normal_e2ee import messages as messages_module

    async def only_message_socket(_user: str) -> bool:
        return False

    pushed: list[dict] = []

    async def fake_push(_user: str, item: dict) -> None:
        pushed.append(item)

    monkeypatch.setattr(messages_module, "_has_relay_socket", only_message_socket)
    monkeypatch.setattr(messages_module, "_push_to_recipient", fake_push)
    _, tb = await _make_users(client, register_user)
    await client.post(
        "/groups/g_deadbeef05/sender_key_dist/request",
        json={"sender_id": "alice", "persist": True},
        headers=auth_headers(tb),
    )
    assert pushed == []
    assert len(await _rows("alice")) == 1


async def test_key_request_goes_live_when_relay_socket_is_up(
    client, register_user, auth_headers, monkeypatch
):
    from binu_server.api.routers.normal_e2ee import messages as messages_module

    async def relay_up(_user: str) -> bool:
        return True

    pushed: list[dict] = []

    async def fake_push(_user: str, item: dict) -> None:
        pushed.append(item)

    monkeypatch.setattr(messages_module, "_has_relay_socket", relay_up)
    monkeypatch.setattr(messages_module, "_push_to_recipient", fake_push)
    _, tb = await _make_users(client, register_user)
    await client.post(
        "/groups/g_deadbeef06/sender_key_dist/request",
        json={"sender_id": "alice", "persist": True},
        headers=auth_headers(tb),
    )
    assert pushed == [
        {"kind": "sender_key_dist_request", "group_id": "g_deadbeef06", "requester_id": "bobby"}
    ]
    assert await _rows("alice") == []


async def test_expired_held_requests_are_dropped(client, register_user, auth_headers):
    _, tb = await _make_users(client, register_user)
    await client.post(
        "/groups/g_deadbeef07/sender_key_dist/request",
        json={"sender_id": "alice", "persist": True},
        headers=auth_headers(tb),
    )
    async with _db.AsyncSessionLocal() as s:
        await s.execute(
            update(PendingRelaySignal).values(created_at=_now_utc() - timedelta(days=8))
        )
        await s.commit()
    assert await relay_signals.peek("alice") == []
    assert await _rows("alice") == []


async def test_held_requests_are_capped_per_recipient(client, monkeypatch):
    _ = client  # 테스트 DB 를 붙인다
    monkeypatch.setattr(relay_signals, "MAX_PER_RECIPIENT", 3)
    for i in range(5):
        await relay_signals.hold("alice", {"kind": "sender_key_dist_request", "n": i}, f"k{i}")
    held = await relay_signals.peek("alice")
    assert [h["n"] for _, h in held] == [2, 3, 4]


async def test_old_app_key_request_is_not_held(client, register_user, auth_headers):
    """옛 앱(persist 없음)의 요청은 예전처럼 바로 전하고 끝낸다 — 옛 앱이 이미 복구한 뒤 늦게 최신 키를
    받으면 아직 못 연 앞 메시지를 버리기 때문이다."""
    _, tb = await _make_users(client, register_user)
    resp = await client.post(
        "/groups/g_deadbeef08/sender_key_dist/request",
        json={"sender_id": "alice"},
        headers=auth_headers(tb),
    )
    assert resp.status_code == 200, resp.text
    assert await _rows("alice") == []


async def test_relay_that_connects_while_holding_still_gets_the_request(
    client, register_user, auth_headers, monkeypatch
):
    """보관하는 사이 relay 가 붙으면, 그 접속이 빈 보관함을 읽고 지나가도 바로 보낸다."""
    from binu_server.api.routers.normal_e2ee import messages as messages_module

    answers = iter([False, True])

    async def relay_state(_user: str) -> bool:
        return next(answers)

    pushed: list[dict] = []

    async def fake_push(_user: str, item: dict) -> None:
        pushed.append(item)

    async def fake_relay_send(_user: str, item: dict) -> bool:
        pushed.append(item)
        return True

    monkeypatch.setattr(messages_module, "_has_relay_socket", relay_state)
    monkeypatch.setattr(messages_module, "_push_to_recipient", fake_push)
    monkeypatch.setattr(messages_module, "_send_to_relay", fake_relay_send)
    _, tb = await _make_users(client, register_user)
    await client.post(
        "/groups/g_deadbeef09/sender_key_dist/request",
        json={"sender_id": "alice", "persist": True},
        headers=auth_headers(tb),
    )
    assert pushed == [
        {"kind": "sender_key_dist_request", "group_id": "g_deadbeef09", "requester_id": "bobby"}
    ]
    assert await _rows("alice") == []


async def test_held_request_survives_a_failed_relay_send(
    client, register_user, auth_headers, monkeypatch
):
    """보관하는 사이 relay 가 붙었다가 보내는 순간 끊기면, 요청은 지우지 않고 다음 접속 때 다시 간다."""
    from binu_server.api.routers.normal_e2ee import messages as messages_module

    answers = iter([False, True])

    async def relay_state(_user: str) -> bool:
        return next(answers)

    async def relay_gone(_user: str, _item: dict) -> bool:
        return False

    monkeypatch.setattr(messages_module, "_has_relay_socket", relay_state)
    monkeypatch.setattr(messages_module, "_send_to_relay", relay_gone)
    _, tb = await _make_users(client, register_user)
    await client.post(
        "/groups/g_deadbeef0a/sender_key_dist/request",
        json={"sender_id": "alice", "persist": True},
        headers=auth_headers(tb),
    )
    assert len(await _rows("alice")) == 1

