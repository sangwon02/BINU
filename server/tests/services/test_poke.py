"""콕 찌르기 (2026-11-11) — `PokeMixin`.

1. 친구(서로 추가)만 찌를 수 있다 — 친구 아님 · 차단 · 자기 자신은 403.
2. 찌르면 받는 사람에게 `poke.received` 와 알림(`type=poke`). 1분 안에 다시 찔러도 알림은 한 번.
3. 반응하면 방이 열리고 두 사람에게 `poke.room.opened` — 서로의 공개키가 실린다.
4. 방의 글은 봉인된 채 상대에게 간다. 남의 방은 404.
5. 한 명이 나가면 방이 사라지고 두 사람에게 `poke.room.closed`.
6. "나중에 할게" 는 받은 쪽 목록에서만 내린다 — 찌른 쪽은 그대로다.
"""

import asyncio
from types import SimpleNamespace

import pytest
import pytest_asyncio
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager
from binu_server.schemas.poke import PokeMessagePayload, PokeReactPayload, PokeSendPayload

KEY_A = "A" * 43 + "="
KEY_B = "B" * 43 + "="


class FakeWebSocket:
    def __init__(self):
        self.sent: list = []

    async def accept(self):
        pass

    async def send_json(self, data):
        self.sent.append(data)

    def of(self, type_: str) -> list[dict]:
        return [m for m in self.sent if isinstance(m, dict) and m.get("type") == type_]


@pytest_asyncio.fixture
async def harness(monkeypatch):
    """alice ↔ bob 친구 · carol 은 alice 를 한쪽만 추가 · mallory 는 alice 가 차단(서로 추가)."""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    sessionmaker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with engine.begin() as conn:
        await conn.run_sync(models.Base.metadata.create_all)
    monkeypatch.setattr(database, "AsyncSessionLocal", sessionmaker)

    async with sessionmaker() as s:
        s.add_all(
            [
                models.User(username=u, password="x", nickname=u.capitalize())
                for u in ("alice", "bob", "carol", "mallory")
            ]
        )
        await s.flush()
        s.add_all(
            [
                models.Follow(follower_username="alice", followee_username="bob"),
                models.Follow(follower_username="bob", followee_username="alice"),
                models.Follow(follower_username="carol", followee_username="alice"),
                models.Follow(follower_username="alice", followee_username="mallory"),
                models.Follow(follower_username="mallory", followee_username="alice"),
                models.UserBlock(blocker_username="alice", blocked_username="mallory"),
            ]
        )
        await s.commit()

    mgr = ConnectionManager()
    pushes: list[dict] = []

    async def fake_push(recipient, *, kind, sender, data):
        pushes.append({"to": recipient, "kind": kind, "from": sender, "data": data})
        return 1

    monkeypatch.setattr(mgr, "_push_poke", fake_push)
    sockets = {}
    for user in ("alice", "bob", "carol"):
        sockets[user] = FakeWebSocket()
        await mgr.accept(user, sockets[user])
    try:
        yield SimpleNamespace(manager=mgr, ws=sockets, pushes=pushes)
    finally:
        await engine.dispose()


async def _settle():
    for _ in range(5):
        await asyncio.sleep(0)


@pytest.mark.asyncio
@pytest.mark.parametrize("target", ["carol", "mallory", "alice", "nobody"])
async def test_only_friends_can_be_poked(harness, target):
    with pytest.raises(HTTPException) as err:
        await harness.manager.send_poke(
            "alice", PokeSendPayload(to_user_id=target, public_key=KEY_A)
        )
    assert err.value.status_code == 403


@pytest.mark.asyncio
async def test_poke_notifies_once_within_resend_window(harness):
    mgr = harness.manager
    first = await mgr.send_poke("alice", PokeSendPayload(to_user_id="bob", public_key=KEY_A))
    again = await mgr.send_poke("alice", PokeSendPayload(to_user_id="bob", public_key=KEY_A))
    await _settle()
    assert first["status"] == "sent" and again["poke_id"] == first["poke_id"]
    received = harness.ws["bob"].of("poke.received")
    assert len(received) == 1
    assert received[0]["payload"] == {
        "poke_id": first["poke_id"],
        "from_user_id": "alice",
        "public_key": KEY_A,
        "at": first["at"],
    }
    assert harness.pushes == [
        {
            "to": "bob",
            "kind": "poke",
            "from": "alice",
            "data": {"type": "poke", "pokeId": first["poke_id"]},
        }
    ]
    listed = await mgr.list_pokes("bob")
    assert [p["poke_id"] for p in listed["incoming"]] == [first["poke_id"]]
    assert [p["to_user_id"] for p in (await mgr.list_pokes("alice"))["outgoing"]] == ["bob"]


@pytest.mark.asyncio
async def test_react_opens_room_and_messages_relay_sealed(harness):
    mgr = harness.manager
    poke = await mgr.send_poke("alice", PokeSendPayload(to_user_id="bob", public_key=KEY_A))
    room = await mgr.react_poke(
        "bob",
        poke["poke_id"],
        PokeReactPayload(kind="text", ciphertext="c1", nonce="n1", public_key=KEY_B),
    )
    await _settle()
    assert room["peer_user_id"] == "alice" and room["peer_public_key"] == KEY_A
    assert [m["ciphertext"] for m in room["messages"]] == ["c1"]
    opened_alice = harness.ws["alice"].of("poke.room.opened")[0]["payload"]
    assert opened_alice["peer_public_key"] == KEY_B and opened_alice["my_public_key"] == KEY_A
    assert harness.pushes[-1] == {
        "to": "alice",
        "kind": "opened",
        "from": "bob",
        "data": {"type": "poke_room", "roomId": room["room_id"]},
    }
    # 받은 콕은 사라지고 방만 남는다.
    assert (await mgr.list_pokes("bob"))["incoming"] == []
    assert [r["room_id"] for r in (await mgr.list_pokes("alice"))["rooms"]] == [room["room_id"]]

    msg = await mgr.post_poke_message(
        "alice", room["room_id"], PokeMessagePayload(kind="text", ciphertext="c2", nonce="n2")
    )
    relayed = harness.ws["bob"].of("poke.room.message")[-1]["payload"]
    assert relayed == {"room_id": room["room_id"], "message": msg}
    assert msg["ciphertext"] == "c2" and msg["from_user_id"] == "alice"

    # 남의 방은 없는 방과 같다.
    with pytest.raises(HTTPException) as err:
        await mgr.get_poke_room("carol", room["room_id"])
    assert err.value.status_code == 404

    # 열린 방이 있으면 다시 찔러도 그 방을 알려 준다.
    again = await mgr.send_poke("alice", PokeSendPayload(to_user_id="bob", public_key=KEY_A))
    assert again == {"status": "room_open", "room_id": room["room_id"]}


@pytest.mark.asyncio
async def test_leaving_closes_room_for_both(harness):
    mgr = harness.manager
    poke = await mgr.send_poke("alice", PokeSendPayload(to_user_id="bob", public_key=KEY_A))
    room = await mgr.react_poke(
        "bob", poke["poke_id"], PokeReactPayload(kind="poke", public_key=KEY_B)
    )
    assert room["messages"][0]["kind"] == "poke" and room["messages"][0]["ciphertext"] is None
    await mgr.leave_poke_room("alice", room["room_id"])
    for user in ("alice", "bob"):
        closed = harness.ws[user].of("poke.room.closed")
        assert closed[-1]["payload"] == {"room_id": room["room_id"], "by_user_id": "alice"}
        assert (await mgr.list_pokes(user))["rooms"] == []
    with pytest.raises(HTTPException):
        await mgr.get_poke_room("bob", room["room_id"])


@pytest.mark.asyncio
async def test_dismiss_hides_only_for_receiver(harness):
    mgr = harness.manager
    poke = await mgr.send_poke("alice", PokeSendPayload(to_user_id="bob", public_key=KEY_A))
    await mgr.dismiss_poke("bob", poke["poke_id"])
    assert (await mgr.list_pokes("bob"))["incoming"] == []
    assert len((await mgr.list_pokes("alice"))["outgoing"]) == 1
    assert harness.ws["alice"].of("poke.room.closed") == []


def test_text_message_needs_ciphertext():
    with pytest.raises(ValidationError):
        PokeMessagePayload(kind="text")
    assert PokeMessagePayload(kind="poke", ciphertext="x", nonce="y").ciphertext is None
