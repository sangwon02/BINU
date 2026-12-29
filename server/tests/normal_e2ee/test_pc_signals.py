"""PC 비누 · 일반채팅 반응 · 모두에게 삭제 · 단톡 읽음을 PC 와 맞추기 (2026-12-10)."""

import base64
import json

import pytest

from binu_server.api.routers import normal_device_mailbox as mailbox
from tests.normal_e2ee.test_device_mailbox import DISCONNECT, FakeWebSocket, _setup
from tests.normal_e2ee.test_pc_pairing import _link, _phone

GROUP = "g_" + "a" * 64
MID = "0" * 31 + "1"


@pytest.fixture(autouse=True)
def _pc_enabled(monkeypatch):
    monkeypatch.setenv("BINU_PC_ENABLED", "1")
    from binu_server.api.routers import pc as pc_router

    pc_router._starts.clear()
    yield
    mailbox._sockets.clear()


async def _befriend(client, a_h, b_h):
    await client.post("/friends/requests", json={"target_username": "bobby"}, headers=a_h)
    await client.post("/friends/requests", json={"target_username": "alice"}, headers=b_h)


async def _group(session_factory, *users):
    from binu_server.db.models import Room, RoomMember

    async with session_factory() as db:
        db.add(Room(id=GROUP, name="단톡", title="우리 방", conversation_type="group"))
        await db.flush()
        for u in users:
            db.add(RoomMember(room_id=GROUP, username=u))
        await db.commit()


async def _waiting(token: str, *, signals: bool = True) -> list[tuple]:
    """그 기기가 지금 붙으면 받는 신호들 — (보낸 사람, 내용)."""
    ws = FakeWebSocket(token, [DISCONNECT], query={"signals": "1"} if signals else None)
    await mailbox.subscribe_normal_device_messages(ws)
    return [
        (x["sender_user_id"], json.loads(base64.b64decode(x["envelope_base64"])))
        for x in ws.sent
        if x["route"] == "signal"
    ]


def _token(h: dict) -> str:
    return h["Authorization"][7:]


def _signal(kind, payload=None, **target):
    return {"type": kind, "local_message_id": MID, "payload": payload, **target}


async def test_peer_reaction_and_delete_wait_for_an_offline_pc(client, register_user):
    alice_h, pc_h, _, bobby_h, _ = await _setup(client, register_user)
    await _befriend(client, alice_h, bobby_h)
    for body in (
        _signal("reaction", {"emoji": "heart"}, peer_user_id="alice"),
        _signal("delete", peer_user_id="alice"),
    ):
        assert (await client.post("/signals", json=body, headers=bobby_h)).status_code == 200
    assert await _waiting(_token(pc_h)) == [
        ("bobby", {"type": "reaction", "id": MID, "to": "alice", "emoji": "heart"}),
        ("bobby", {"type": "delete", "id": MID, "to": "alice"}),
    ]
    # 상대가 한 일은 내 휴대폰 메시지함에는 없다 — 휴대폰은 예전처럼 /ws 로 받는다
    assert await _waiting(_token(alice_h)) == []
    # 이 신호를 모르는 옛 PC 앱에는 주지 않는다(ack 를 못 해 다음 글이 막히지 않게)
    assert await _waiting(_token(pc_h), signals=False) == []


async def test_pc_action_reaches_my_phone_and_members_pcs_but_not_itself(
    client, register_user, session_factory
):
    alice_h, pc_h, _, bobby_h, carol_h = await _setup(client, register_user)
    dave_h, dave_priv = await _phone(client, register_user, "dave", "01077778888")
    dave_pc, _ = await _link(client, dave_h, dave_priv, "dave")
    await _group(session_factory, "alice", "dave", "carol")

    r = await client.post(
        "/signals", json=_signal("reaction", {"emoji": None}, room_id=GROUP), headers=pc_h
    )
    assert r.status_code == 200, r.text
    got = [("alice", {"type": "reaction", "id": MID, "group": GROUP, "emoji": None})]
    assert await _waiting(_token(alice_h)) == got
    assert await _waiting(dave_pc["pc_token"]) == got
    assert await _waiting(_token(pc_h)) == []
    # 멤버 휴대폰에는 예전 단톡 신호로 남는다(옛 앱도 그대로)
    from sqlalchemy import select

    from binu_server.db.models import OutboundMessage

    async with session_factory() as db:
        rows = (await db.execute(select(OutboundMessage))).scalars().all()
    assert {(x.recipient, x.signal_type) for x in rows} == {
        ("dave", "reaction"),
        ("carol", "reaction"),
    }


async def test_pc_token_signal_shapes(client, register_user, session_factory):
    alice_h, pc_h, _, bobby_h, _ = await _setup(client, register_user)
    await _befriend(client, alice_h, bobby_h)
    await _group(session_factory, "bobby")  # alice 는 멤버가 아니다
    bad = [
        _signal("edit", {"emoji": "heart"}, peer_user_id="bobby"),
        _signal("reaction", {"emoji": "heart", "x": 1}, peer_user_id="bobby"),
        _signal("reaction", {"emoji": 3}, peer_user_id="bobby"),
        _signal("delete", room_id="sg_" + "a" * 64),
        _signal("delete", {"room_id": "sd_" + "0" * 64}, peer_user_id="bobby"),
        {**_signal("delete", peer_user_id="bobby"), "local_message_id": "bobby"},
        _signal("delete", room_id=GROUP),
        {
            "type": "read_cursor",
            "local_message_id": GROUP,
            "room_id": GROUP,
            "payload": {"up_to_ts": 5},
        },
    ]
    for body in bad:
        r = await client.post("/signals", json=body, headers=pc_h)
        assert r.status_code == 403, (body, r.text)
    assert await _waiting(_token(alice_h)) == []


async def test_blocked_peer_gets_nothing(client, register_user):
    alice_h, pc_h, _, bobby_h, _ = await _setup(client, register_user)
    await _befriend(client, alice_h, bobby_h)
    r = await client.post("/blocks", json={"target_username": "bobby"}, headers=alice_h)
    assert r.status_code == 200, r.text
    body = _signal("reaction", {"emoji": "heart"}, peer_user_id="alice")
    assert (await client.post("/signals", json=body, headers=bobby_h)).status_code == 200
    assert await _waiting(_token(pc_h)) == []


async def test_group_read_cursor_is_stored_listed_and_pushed(
    client, register_user, session_factory
):
    alice_h, pc_h, claimed, bobby_h, carol_h = await _setup(client, register_user)
    await _group(session_factory, "alice", "carol")

    def plug(user, device):
        ws = FakeWebSocket("unused", [])
        mailbox._sockets.setdefault((user, device), set()).add(ws)
        return ws

    alice_phone, alice_pc = plug("alice", "phone"), plug("alice", claimed["device_id"])
    carol_phone, bobby_pc = plug("carol", "phone"), plug("bobby", "pc-b")

    def cursor(up_to):
        return {
            "type": "read_cursor",
            "local_message_id": GROUP,
            "room_id": GROUP,
            "payload": {"up_to_ts": up_to},
        }

    # 옛 휴대폰(carol)이 예전처럼 보낸 읽음이 멤버의 PC 에 간다
    assert (await client.post("/signals", json=cursor(700), headers=carol_h)).status_code == 200
    frame = {"type": "group_read_cursor", "group_id": GROUP}
    assert alice_pc.sent == [{**frame, "reader_user_id": "carol", "up_to_ts": 700}]
    assert alice_phone.sent == []

    # 내가 PC 에서 읽으면 내 휴대폰도 안다
    assert (await client.post("/signals", json=cursor(900), headers=pc_h)).status_code == 200
    assert alice_phone.sent == [{**frame, "reader_user_id": "alice", "up_to_ts": 900}]
    assert [x["reader_user_id"] for x in carol_phone.sent] == ["carol"]  # 남의 휴대폰은 /ws 로
    assert bobby_pc.sent == []  # 멤버가 아니다

    r = (await client.get("/v2/normal/read-cursors", headers=pc_h)).json()
    assert r["items"] == []  # 옛 앱이 1:1 로 읽지 않게 단톡은 따로 준다
    assert {(x["reader_user_id"], x["group_id"], x["up_to_ts"]) for x in r["groups"]} == {
        ("carol", GROUP, 700),
        ("alice", GROUP, 900),
    }
    assert (await client.get("/v2/normal/read-cursors", headers=bobby_h)).json()["groups"] == []


async def test_pc_can_read_avatar_recipes_but_not_write(client, register_user):
    _, pc_h, _, _, _ = await _setup(client, register_user)
    r = await client.post("/pixel-recipes/query", json={"usernames": ["bobby"]}, headers=pc_h)
    assert r.status_code == 200 and r.json() == {"recipes": []}
    r = await client.put("/me/pixel-recipe", json={"recipe": {}}, headers=pc_h)
    assert r.status_code == 401
