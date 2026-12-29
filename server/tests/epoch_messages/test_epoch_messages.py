"""Recipient isolation, immutable retries and live-only authenticated control."""

import asyncio
import base64
import json

import httpx
import pytest
import pytest_asyncio
from fastapi import WebSocketDisconnect
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from binu_server import app
from binu_server.api.deps import create_access_token
from binu_server.api.routers import epoch_messages as router
from binu_server.db import session as database
from binu_server.db.epoch_messages import EpochMessage
from binu_server.db.models import Follow, User


def headers(user, epoch=0):
    return {"Authorization": "Bearer " + create_access_token(user, epoch)}


def body(delivery=1, recipient="bob", raw=b"opaque ciphertext"):
    return {
        "recipient_id": recipient,
        "room_id": "se_" + "a" * 32,
        "delivery_id": f"{delivery:032x}",
        "envelope_base64": base64.b64encode(raw).decode(),
    }


@pytest_asyncio.fixture
async def harness(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'messages.db'}")
    factory = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with engine.begin() as connection:
        await connection.run_sync(database.Base.metadata.create_all)
    monkeypatch.setattr(database, "AsyncSessionLocal", factory)
    router._connections.clear()
    async with factory() as session:
        for user in ("alice", "bob", "carol", "outsider"):
            session.add(User(username=user, password="test"))
        for peer in ("alice", "carol"):
            session.add(Follow(follower_username=peer, followee_username="bob"))
            session.add(Follow(follower_username="bob", followee_username=peer))
        await session.commit()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield client, factory
    router._connections.clear()
    await engine.dispose()


async def send(client, data=None, user="alice", epoch=0):
    return await client.post("/epoch/messages", json=data or body(), headers=headers(user, epoch))


async def pending(client, user="bob", query=""):
    return await client.get("/epoch/messages" + query, headers=headers(user))


async def ack(client, receipt, user="bob"):
    return await client.delete("/epoch/messages/" + receipt, headers=headers(user))


async def test_body_owner_isolation_ack_tombstone_and_exact_retry(harness):
    client, factory = harness
    first = await send(client)
    assert first.status_code == 200
    receipt = first.json()["receipt_id"]
    assert (await send(client)).json() == first.json()
    assert (await pending(client, "alice")).json() == {"messages": [], "next_cursor": None}
    assert (await pending(client, "carol")).json() == {"messages": [], "next_cursor": None}
    messages = (await pending(client)).json()["messages"]
    assert messages == [
        {
            "receipt_id": receipt,
            "sender_id": "alice",
            **{key: value for key, value in body().items() if key != "recipient_id"},
        }
    ]
    assert (await pending(client)).json()["messages"] == messages  # GET never drains
    assert (await ack(client, receipt, "alice")).status_code == 404
    assert (await ack(client, receipt, "carol")).status_code == 404
    assert (await ack(client, receipt)).status_code == 200
    assert (await ack(client, receipt)).status_code == 200
    assert (await pending(client)).json() == {"messages": [], "next_cursor": None}
    assert (await send(client)).json() == first.json()
    assert (await pending(client)).json() == {"messages": [], "next_cursor": None}
    assert (await send(client, body(raw=b"different"))).status_code == 409
    async with factory() as session:
        row = (
            await session.execute(select(EpochMessage).where(EpochMessage.receipt_id == receipt))
        ).scalar_one()
        assert row.envelope_base64 is None
        assert len(row.content_hash) == 64


async def test_auth_relation_and_server_stamped_author(harness):
    client, factory = harness
    assert (await client.post("/epoch/messages", json=body())).status_code == 401
    assert (await client.get("/epoch/messages")).status_code == 401
    assert (await send(client, user="outsider")).status_code == 403
    assert (await send(client, body(recipient="alice"))).status_code == 403
    assert (await send(client, {**body(), "sender_id": "carol"})).status_code == 422
    async with factory() as session:
        await session.execute(update(User).where(User.username == "alice").values(session_epoch=1))
        await session.commit()
    assert (await send(client)).status_code == 401
    assert (await send(client, epoch=1)).status_code == 200


@pytest.mark.parametrize(
    "change",
    [
        {"room_id": "legacy-room"},
        {"delivery_id": "x" * 32},
        {"envelope_base64": "Zh=="},
        {"envelope_base64": "!!!="},
        {"envelope_base64": ""},
        {"envelope_base64": base64.b64encode(b"x" * (128 * 1024 + 1)).decode()},
    ],
)
async def test_strict_transport_boundary_no_ciphertext_echo(harness, change):
    client, _ = harness
    response = await send(client, {**body(), **change})
    assert response.status_code == 422
    assert response.json() == {"detail": "invalid epoch request"}
    assert response.headers["cache-control"] == "no-store"


async def test_bounded_queue_and_fetch(harness, monkeypatch):
    client, _ = harness
    monkeypatch.setattr(router, "MAX_PENDING", 2)
    first = await send(client, body(1))
    assert (await send(client, body(2))).status_code == 200
    assert (await send(client, body(3))).status_code == 429
    assert (await send(client, body(1))).json() == first.json()  # retry while full
    assert len((await pending(client, query="?limit=1")).json()["messages"]) == 1
    assert (await pending(client, query="?limit=101")).status_code == 422
    await ack(client, first.json()["receipt_id"])
    assert (await send(client, body(3))).status_code == 200


async def test_concurrent_retry_and_capacity_are_transactional(harness, monkeypatch):
    client, _ = harness
    results = await asyncio.gather(*(send(client) for _ in range(6)))
    assert all(result.status_code == 200 for result in results)
    assert len({result.json()["receipt_id"] for result in results}) == 1
    monkeypatch.setattr(router, "MAX_PENDING", 2)
    results = await asyncio.gather(send(client, body(2)), send(client, body(3), user="carol"))
    assert sorted(result.status_code for result in results) == [200, 429]
    assert len((await pending(client)).json()["messages"]) == 2


async def test_commit_failure_does_not_publish_or_persist(harness, monkeypatch):
    client, factory = harness
    from sqlalchemy.ext.asyncio import AsyncSession

    original = AsyncSession.commit

    async def fail(_self):
        raise RuntimeError("simulated commit failure")

    monkeypatch.setattr(AsyncSession, "commit", fail)
    with pytest.raises(RuntimeError, match="simulated"):
        await send(client)
    monkeypatch.setattr(AsyncSession, "commit", original)
    assert (await pending(client)).json() == {"messages": [], "next_cursor": None}
    assert (await send(client)).status_code == 200


class Socket:
    def __init__(self, user, epoch=0):
        self.headers = {"authorization": headers(user, epoch)["Authorization"]}
        self.query_params = {}
        self.incoming = asyncio.Queue()
        self.outgoing = asyncio.Queue()
        self.closed = None

    async def accept(self):
        pass

    async def close(self, code):
        self.closed = code
        self.incoming.put_nowait(None)

    async def receive_text(self):
        value = await self.incoming.get()
        if value is None:
            raise WebSocketDisconnect()
        return value

    async def send_json(self, value):
        self.outgoing.put_nowait(value)

    async def next(self):
        return await asyncio.wait_for(self.outgoing.get(), 2)

    def control(self, peer, payload):
        self.incoming.put_nowait(
            json.dumps({"kind": "control", "to_user_id": peer, "payload": payload})
        )


async def connect(user, epoch=0):
    socket = Socket(user, epoch)
    task = asyncio.create_task(router.relay(socket))
    assert await socket.next() == {"kind": "ready"}
    return socket, task


async def stop(*pairs):
    for socket, _ in pairs:
        socket.incoming.put_nowait(None)
    await asyncio.gather(*(task for _, task in pairs))


async def test_live_control_auth_sender_and_no_persistent_queue(harness):
    client, factory = harness
    alice = await connect("alice")
    bob = await connect("bob")
    try:
        alice[0].control("bob", {"opaque": "encrypted control"})
        assert await bob[0].next() == {
            "kind": "control",
            "sender_id": "alice",
            "payload": {"opaque": "encrypted control"},
        }
        alice[0].control("outsider", {})
        assert await alice[0].next() == {"kind": "error", "error": "peer_not_allowed"}
        async with factory() as session:
            assert (await session.execute(select(EpochMessage))).scalars().all() == []
        await stop(bob)
        assert await alice[0].next() == {"kind": "peer_offline", "peer_id": "bob"}
        alice[0].control("bob", {"must_not_queue": True})
        assert await alice[0].next() == {"kind": "peer_offline", "peer_id": "bob"}
        bob = await connect("bob")
        await asyncio.sleep(0)
        assert bob[0].outgoing.empty()
        await send(client)
        assert await bob[0].next() == {"kind": "message_available"}
    finally:
        await stop(alice, bob)


async def test_replacement_does_not_unregister_new_socket(harness):
    alice = await connect("alice")
    bob = await connect("bob")
    new_alice = await connect("alice")
    try:
        await alice[1]
        assert alice[0].closed == 1008
        assert await bob[0].next() == {"kind": "peer_offline", "peer_id": "alice"}
        bob[0].control("alice", {"new": True})
        assert (await new_alice[0].next())["payload"] == {"new": True}
    finally:
        await stop(bob, new_alice)


async def test_stale_session_cannot_send_or_receive_control(harness):
    _, factory = harness
    alice = await connect("alice")
    bob = await connect("bob")
    try:
        async with factory() as session:
            await session.execute(
                update(User).where(User.username == "alice").values(session_epoch=1)
            )
            await session.commit()
        bob[0].control("alice", {"secret": True})
        assert await bob[0].next() == {"kind": "peer_offline", "peer_id": "alice"}
        await alice[1]
        assert alice[0].outgoing.empty()
        stale = Socket("alice")
        await router.relay(stale)
        assert stale.closed == 1008
    finally:
        await stop(alice, bob)


@pytest.mark.parametrize(
    "raw,code",
    [
        ('{"kind":"control","to_user_id":"bob","payload":{},"sender_id":"carol"}', 1008),
        ("x" * (64 * 1024 + 1), 1009),
    ],
)
async def test_bad_control_closes_without_forwarding(harness, raw, code):
    alice = await connect("alice")
    alice[0].incoming.put_nowait(raw)
    await alice[1]
    assert alice[0].closed == code


async def test_room_filter_and_keyset_paging_survive_ack(harness):
    client, _ = harness
    room_b = "se_" + "b" * 32
    receipts = []
    for delivery in range(1, 5):
        response = await send(
            client, {**body(delivery), "room_id": room_b if delivery == 4 else body()["room_id"]}
        )
        receipts.append(response.json()["receipt_id"])
    filtered = (await pending(client, query="?room_id=" + room_b)).json()
    assert [row["receipt_id"] for row in filtered["messages"]] == receipts[3:]
    assert filtered["next_cursor"] is None
    first = (await pending(client, query="?limit=2")).json()
    assert [row["receipt_id"] for row in first["messages"]] == receipts[:2]
    assert first["next_cursor"]
    # Removing rows before the cursor must not skip the next page.
    for receipt in receipts[:2]:
        await ack(client, receipt)
    page = (await pending(client, query="?limit=2&cursor=" + first["next_cursor"])).json()
    assert [row["receipt_id"] for row in page["messages"]] == receipts[2:]
    assert page["next_cursor"] is None
    assert (await pending(client, "carol", "?cursor=" + first["next_cursor"])).json() == {
        "messages": [],
        "next_cursor": None,
    }
    assert (await pending(client, query="?cursor=invalid")).status_code == 422
    assert (await pending(client, query="?room_id=legacy")).status_code == 422
