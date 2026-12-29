"""PC 비누 — 친구 · 단톡 · 작성 중 · 찌르기를 `/ws` 에 붙지 않는 PC 소켓에도 바로 알린다."""

import pytest

from binu_server.api.routers import normal_device_mailbox as mailbox
from tests.normal_e2ee.test_device_mailbox import FakeWebSocket, _setup

G = "g_" + "ab" * 32


@pytest.fixture(autouse=True)
def _unplug():
    yield
    mailbox._sockets.clear()


def _plug(user, device):
    ws = FakeWebSocket("unused", [])
    mailbox._sockets.setdefault((user, device), set()).add(ws)
    return ws


async def _join(client, register_user, name, phone):
    return {"Authorization": f"Bearer {await register_user(client, name, 'pw', phone)}"}


async def test_friend_changes_reach_both_sides_pcs(client, register_user):
    a_h = await _join(client, register_user, "alice", "01011112222")
    b_h = await _join(client, register_user, "bobby", "01033334444")
    alice_pc, bobby_pc = _plug("alice", "pc1"), _plug("bobby", "pc2")
    alice_phone = _plug("alice", mailbox.PHONE_DEVICE_ID)

    r = await client.post("/friends/requests", json={"target_username": "alice"}, headers=b_h)
    assert r.status_code == 200, r.text
    [frame] = alice_pc.sent
    assert frame["type"] == "friend.request.created" and frame["alert"] is True
    assert frame["payload"]["username"] == "bobby"
    assert [f["type"] for f in bobby_pc.sent] == ["friend.changed"]
    # 휴대폰 기기 소켓에는 보내지 않는다 — 휴대폰은 `/ws` 로 이미 받는다.
    assert alice_phone.sent == []

    await client.delete("/friends/bobby", headers=a_h)
    assert (bobby_pc.sent[-1]["type"], bobby_pc.sent[-1]["alert"]) == ("friend.removed", False)
    assert alice_pc.sent[-1] == {"type": "friend.changed"}


async def test_group_member_changes_reach_pcs_with_the_actor(client, register_user):
    a_h = await _join(client, register_user, "alice", "01011112222")
    b_h = await _join(client, register_user, "bobby", "01033334444")
    c_h = await _join(client, register_user, "carol", "01055556666")
    for name, h in (("bobby", b_h), ("carol", c_h)):
        await client.post("/friends/requests", json={"target_username": name}, headers=a_h)
        await client.post("/friends/requests", json={"target_username": "alice"}, headers=h)
    pcs = {u: _plug(u, f"pc-{u}") for u in ("alice", "bobby", "carol")}
    changed = {"type": "group_changed", "group_id": G, "actor": "alice"}

    r = await client.post(
        "/conversations/group",
        json={"id": G, "title": "방", "member_usernames": ["bobby"]},
        headers=a_h,
    )
    assert r.status_code == 200, r.text
    assert pcs["bobby"].sent == [changed] and pcs["carol"].sent == []

    await client.post(f"/conversations/{G}/members", json={"usernames": ["carol"]}, headers=a_h)
    assert changed in pcs["carol"].sent and pcs["bobby"].sent.count(changed) == 2
    [room] = (await client.get("/conversations?type=group", headers=a_h)).json()
    assert set(room["member_joined_at"]) == {"alice", "bobby", "carol"}

    for ws in pcs.values():
        ws.sent.clear()
    await client.delete(f"/conversations/{G}/members/carol", headers=a_h)
    assert [pcs[u].sent for u in ("alice", "bobby", "carol")] == [[changed]] * 3


async def _befriend(client, a_h, b_h, a="alice", b="bobby"):
    await client.post("/friends/requests", json={"target_username": b}, headers=a_h)
    await client.post("/friends/requests", json={"target_username": a}, headers=b_h)


async def test_typing_from_and_to_a_pc(client, register_user, monkeypatch):
    monkeypatch.setenv("BINU_PC_ENABLED", "1")
    _, pc_h, _, _, _ = await _setup(client, register_user)
    bobby_pc = _plug("bobby", "pc2")
    bobby_phone = _plug("bobby", mailbox.PHONE_DEVICE_ID)

    body = {"peer_user_ids": ["bobby"], "state": "start"}
    r = await client.post("/typing", json=body, headers=pc_h)
    assert (r.status_code, r.json()) == (200, {"status": "ok"})
    [frame] = bobby_pc.sent
    assert (frame["type"], frame["sender"], frame["state"]) == ("typing", "alice", "start")
    # 휴대폰은 `/ws` 로 받는다 — 기기 소켓에는 넣지 않는다.
    assert bobby_phone.sent == []

    # 비밀방 신호는 PC 가 보내지도, PC 로 가지도 않는다.
    r = await client.post("/typing", json={**body, "secret": True}, headers=pc_h)
    assert r.status_code == 403 and len(bobby_pc.sent) == 1


async def test_pc_renames_a_normal_group_and_everyone_hears(client, register_user, monkeypatch):
    monkeypatch.setenv("BINU_PC_ENABLED", "1")
    alice_h, pc_h, _, bobby_h, _ = await _setup(client, register_user)
    await _befriend(client, alice_h, bobby_h)
    r = await client.post(
        "/conversations/group",
        json={"id": G, "title": "방", "member_usernames": ["bobby"]},
        headers=alice_h,
    )
    assert r.status_code == 200, r.text
    bobby_pc = _plug("bobby", "pc2")

    info = {"title": "새 이름", "description": "설명"}
    r = await client.patch(f"/conversations/{G}/info", json=info, headers=pc_h)
    assert r.status_code == 200, r.text
    assert bobby_pc.sent == [{"type": "group_changed", "group_id": G, "actor": "alice"}]
    [room] = (await client.get("/conversations?type=group", headers=bobby_h)).json()
    assert (room["title"], room["description"]) == ("새 이름", "설명")

    # 비밀 단톡은 PC 토큰을 받지 않는다 · 방장이 아니면 휴대폰과 같이 403.
    r = await client.patch(f"/conversations/s{G}/info", json=info, headers=pc_h)
    assert r.status_code == 401
    r = await client.patch(f"/conversations/{G}/info", json=info, headers=bobby_h)
    assert r.status_code == 403


async def test_poke_from_a_pc_reaches_phones_and_pcs(client, register_user, monkeypatch):
    monkeypatch.setenv("BINU_PC_ENABLED", "1")
    alice_h, pc_h, _, bobby_h, _ = await _setup(client, register_user)
    await _befriend(client, alice_h, bobby_h)
    alice_pc, bobby_pc = _plug("alice", "pc1"), _plug("bobby", "pc2")
    key = lambda c: c * 43 + "="  # noqa: E731

    r = await client.post(
        "/pokes", json={"to_user_id": "bobby", "public_key": key("A")}, headers=pc_h
    )
    assert r.status_code == 200, r.text
    assert bobby_pc.sent[-1]["type"] == "poke.received"
    [poke] = (await client.get("/pokes", headers=bobby_h)).json()["incoming"]

    react = {"public_key": key("B"), "kind": "poke"}
    r = await client.post(f"/pokes/{poke['poke_id']}/react", json=react, headers=bobby_h)
    assert r.status_code == 200, r.text
    assert alice_pc.sent[-1]["type"] == "poke.room.opened"
    assert alice_pc.sent[-1]["payload"]["peer_public_key"] == key("B")
    room = r.json()["room_id"]
    r = await client.post(f"/pokes/rooms/{room}/messages", json={"kind": "poke"}, headers=pc_h)
    assert r.status_code == 200 and bobby_pc.sent[-1]["type"] == "poke.room.message"
    assert (await client.post(f"/pokes/rooms/{room}/leave", headers=pc_h)).status_code == 200
    assert bobby_pc.sent[-1]["type"] == "poke.room.closed"
