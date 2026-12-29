"""`/ws` 의 `join` 은 이미 멤버인 방만 통과시키고, 아무도 방에 넣지 않는다.

2026-11-22 보안: 옛 `join` 은 초대 · 역할 · 차단 · 정원을 보지 않고 RoomMember 를 만들었다
(없는 방 id 면 방까지 만들었다). 방 id 나 그룹 **제목**만 알면 아무 그룹에나 들어갈 수
있었고, 앱은 서버 멤버 목록을 믿고 sender key 를 넘겨 줬다. 새 입장은 REST(초대 · 멤버
추가)로만 한다. `create_room` 은 만든 사람만 그 새 방에 넣는다.
"""

from sqlalchemy import select

from binu_server.api.routers.ws import ws_endpoint
from binu_server.db.models import Room, RoomMember
from tests.integration.test_group_conversations import (
    _auth,
    _make_group_id,
    _register_and_login,
)
from tests.integration.test_ws_friend_mutations import ScriptedWS


async def _members(client, room_id: str) -> set[str]:
    async with client.session_factory() as s:
        rows = await s.execute(select(RoomMember.username).where(RoomMember.room_id == room_id))
        return {name for (name,) in rows.all()}


async def _room_ids(client) -> set[str]:
    async with client.session_factory() as s:
        return {rid for (rid,) in (await s.execute(select(Room.id))).all()}


async def _group(client, token: str, title: str) -> str:
    created = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": title, "member_usernames": []},
        headers=_auth(token),
    )
    assert created.status_code in (200, 201), created.text
    return created.json()["conversation_id"]


async def test_ws_join_does_not_add_a_stranger_to_a_group(client):
    owner = await _register_and_login(client, "u_owner", "01090006601")
    intruder = await _register_and_login(client, "u_intruder", "01090006602")
    room_id = await _group(client, owner, "Family Trip")
    assert await _members(client, room_id) == {"u_owner"}

    ws = ScriptedWS(
        intruder,
        [
            {"type": "join", "room_id": room_id},  # 방 id 로
            {"type": "join", "room": "Family Trip"},  # 그룹 제목으로
        ],
    )
    await ws_endpoint(ws)

    assert await _members(client, room_id) == {"u_owner"}
    errors = [f for f in ws.sent if f.get("type") == "error"]
    assert [e["code"] for e in errors] == ["JOIN_FORBIDDEN", "JOIN_FORBIDDEN"]
    # 방 멤버에게 "joined" 시스템 이벤트도 나가지 않는다.
    assert [f for f in ws.sent if f.get("type") == "system"] == []


async def test_ws_join_by_unknown_id_or_name_creates_nothing(client):
    token = await _register_and_login(client, "u_squatter", "01090006603")
    before = await _room_ids(client)

    ws = ScriptedWS(
        token,
        [
            # 앞으로 만들어질 방 id 를 미리 차지하던 경로 — 이제 방이 생기지 않는다.
            {"type": "join", "room_id": "g_attacker_chosen_id"},
            {"type": "join", "room": "brand-new-name"},
        ],
    )
    await ws_endpoint(ws)

    assert await _room_ids(client) == before
    assert [f.get("code") for f in ws.sent if f.get("type") == "error"] == [
        "JOIN_FORBIDDEN",
        "JOIN_FORBIDDEN",
    ]


async def test_ws_join_is_a_no_op_for_an_existing_member(client):
    owner = await _register_and_login(client, "u_member", "01090006604")
    room_id = await _group(client, owner, "Already In")

    ws = ScriptedWS(
        owner, [{"type": "join", "room_id": room_id}, {"type": "join", "room": "Already In"}]
    )
    await ws_endpoint(ws)

    assert await _members(client, room_id) == {"u_member"}
    assert [f for f in ws.sent if f.get("type") == "error"] == []


async def test_ws_create_room_enrolls_only_the_creator(client):
    maker = await _register_and_login(client, "u_maker", "01090006605")
    other = await _register_and_login(client, "u_other", "01090006606")

    ws = ScriptedWS(maker, [{"type": "create_room", "name": "scratch"}])
    await ws_endpoint(ws)
    acks = [f for f in ws.sent if f.get("type") == "create_room_ack"]
    assert len(acks) == 1 and acks[0]["status"] == "CREATED"
    room_id = acks[0]["room_id"]
    assert await _members(client, room_id) == {"u_maker"}

    # 다른 사람은 그 방 id · 이름을 알아도 들어가지 못한다.
    ws2 = ScriptedWS(
        other, [{"type": "join", "room_id": room_id}, {"type": "join", "room": "scratch"}]
    )
    await ws_endpoint(ws2)
    assert await _members(client, room_id) == {"u_maker"}
    assert [f.get("code") for f in ws2.sent if f.get("type") == "error"] == [
        "JOIN_FORBIDDEN",
        "JOIN_FORBIDDEN",
    ]
