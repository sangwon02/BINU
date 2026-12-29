"""PC 비누 · 일반 1:1 읽음 커서 — PC 가 직접 보내기 · 표에 남기기 · 기기 소켓 알림 · 조회."""

import pytest

from binu_server.api.routers import normal_device_mailbox as mailbox
from tests.normal_e2ee.test_device_mailbox import FakeWebSocket, _setup


@pytest.fixture(autouse=True)
def _pc_enabled(monkeypatch):
    monkeypatch.setenv("BINU_PC_ENABLED", "1")
    from binu_server.api.routers import pc as pc_router

    pc_router._starts.clear()
    yield
    mailbox._sockets.clear()


async def _friends(client, a_h, b_h, a="alice", b="bobby"):
    await client.post("/friends/requests", json={"target_username": b}, headers=a_h)
    await client.post("/friends/requests", json={"target_username": a}, headers=b_h)


def _cursor(peer, up_to, **extra):
    return {
        "type": "read_cursor",
        "local_message_id": peer,
        "peer_user_id": peer,
        "payload": {"up_to_ts": up_to, **extra},
    }


def _plug(user, device):
    ws = FakeWebSocket("unused", [])
    mailbox._sockets.setdefault((user, device), set()).add(ws)
    return ws


async def _cursors(client, h):
    r = await client.get("/v2/normal/read-cursors", headers=h)
    assert r.status_code == 200, r.text
    return {(x["reader_user_id"], x["peer_user_id"]): x["up_to_ts"] for x in r.json()["items"]}


async def test_pc_read_cursor_is_stored_and_pushed_to_my_devices_and_peer_pcs(
    client, register_user
):
    alice_h, pc_h, claimed, bobby_h, _ = await _setup(client, register_user)
    await _friends(client, alice_h, bobby_h)
    alice_phone = _plug("alice", "phone")
    alice_pc = _plug("alice", claimed["device_id"])
    bobby_phone = _plug("bobby", "phone")
    bobby_pc = _plug("bobby", "pc-b")

    r = await client.post("/signals", json=_cursor("bobby", 1_700_000_000_123), headers=pc_h)
    assert r.status_code == 200, r.text

    frame = {
        "type": "read_cursor",
        "reader_user_id": "alice",
        "peer_user_id": "bobby",
        "up_to_ts": 1_700_000_000_123,
    }
    assert alice_phone.sent == [frame] and alice_pc.sent == [frame] and bobby_pc.sent == [frame]
    assert bobby_phone.sent == []  # 상대 휴대폰은 기존 /ws 로 받는다
    assert await _cursors(client, bobby_h) == {("alice", "bobby"): 1_700_000_000_123}

    # 같거나 작은 값은 그대로 · 알림도 없다
    for up_to in (1_700_000_000_123, 1_600_000_000_000):
        assert (
            await client.post("/signals", json=_cursor("bobby", up_to), headers=pc_h)
        ).status_code == 200
    assert len(alice_phone.sent) == 1
    assert await _cursors(client, pc_h) == {("alice", "bobby"): 1_700_000_000_123}


async def test_phone_read_cursor_is_stored_too_and_reaches_my_pc(client, register_user):
    alice_h, pc_h, claimed, bobby_h, _ = await _setup(client, register_user)
    await _friends(client, alice_h, bobby_h)
    alice_pc = _plug("alice", claimed["device_id"])

    r = await client.post("/signals", json=_cursor("bobby", 500, req=1), headers=alice_h)
    assert r.status_code == 200 and r.json()["status"] == "ok"
    assert alice_pc.sent[-1]["up_to_ts"] == 500
    # 상대도 내가 그 대화를 어디까지 읽었는지 조회할 수 있다
    assert await _cursors(client, bobby_h) == {("alice", "bobby"): 500}


async def test_pc_token_gets_only_plain_one_to_one_read_cursors(client, register_user):
    alice_h, pc_h, _, bobby_h, _ = await _setup(client, register_user)
    await _friends(client, alice_h, bobby_h)
    bad = [
        {**_cursor("bobby", 5), "type": "delete"},
        {**_cursor("bobby", 5), "room_id": "g_room", "peer_user_id": None},
        {**_cursor("bobby", 5), "local_message_id": "someone-else"},
        _cursor("bobby", 5, room_id="sd_" + "0" * 64),
        _cursor("bobby", 5, extra=1),
        _cursor("bobby", -1),
        _cursor("bobby", "5"),
    ]
    for body in bad:
        r = await client.post("/signals", json=body, headers=pc_h)
        assert r.status_code == 403, (body, r.text)
    assert await _cursors(client, pc_h) == {}


async def test_secret_and_blocked_cursors_are_not_stored(client, register_user):
    alice_h, pc_h, _, bobby_h, _ = await _setup(client, register_user)
    await _friends(client, alice_h, bobby_h)
    # 휴대폰의 비밀 1:1 커서(방 필드)는 남기지 않는다
    await client.post(
        "/signals", json=_cursor("bobby", 7, room_id="sd_" + "0" * 64), headers=alice_h
    )
    assert await _cursors(client, alice_h) == {}

    r = await client.post("/blocks", json={"target_username": "alice"}, headers=bobby_h)
    assert r.status_code == 200, r.text
    await client.post("/signals", json=_cursor("bobby", 9), headers=pc_h)
    await client.post("/signals", json=_cursor("bobby", 9), headers=alice_h)
    assert await _cursors(client, alice_h) == {}


async def test_feature_off_keeps_old_behaviour(client, register_user, monkeypatch):
    alice_h, pc_h, _, bobby_h, _ = await _setup(client, register_user)
    await _friends(client, alice_h, bobby_h)
    monkeypatch.setenv("BINU_PC_ENABLED", "0")
    assert (
        await client.post("/signals", json=_cursor("bobby", 5), headers=pc_h)
    ).status_code == 401
    r = await client.post("/signals", json=_cursor("bobby", 5), headers=alice_h)
    assert r.status_code == 200 and r.json()["status"] == "ok"
    assert (await client.get("/v2/normal/read-cursors", headers=alice_h)).status_code == 404

    monkeypatch.setenv("BINU_PC_ENABLED", "1")
    assert await _cursors(client, alice_h) == {}  # 꺼져 있던 동안은 남지 않았다
