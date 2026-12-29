"""Characterization tests: ConnectionManager IN-MEMORY presence/connection.

Pins the CURRENT behaviour of the in-memory (NO database) methods on
`serverPostgres.ConnectionManager`:
  - __init__          (~117) — initial in-memory containers
  - accept            (~130) — ws.accept() then add to the user's socket set
  - remove            (~135) — drop a socket; pop the user when its set empties
  - is_online         (~143) — truthiness of the user's socket set
  - send_user         (~928) — fan out a dict/str payload to all of a user's sockets

These methods were each read to confirm they touch NO DB session
(AsyncSessionLocal / get_db / db). `send_user` delegates to the module
helper `_send_json_many` (serverHelper.py), which is also purely in-memory.

ADD-ONLY tests. Do NOT modify serverPostgres.py. ConnectionManager() is
instantiated directly — no DB, no engine, no FastAPI app needed.

Notable behaviours pinned below (characterization, not fixes):
  * `send_user` with a *str* payload wraps it as
    `{"type": "system", "ts": <iso>, "text": <payload>}` and dispatches via
    `send_json` — so `send_text` is NEVER called by these methods.
  * `_send_json_many` uses `asyncio.gather(..., return_exceptions=True)`, so a
    socket raising inside `send_json` is SWALLOWED — `send_user` never raises and
    still delivers to the other sockets.
  * `accept` calls `ws.accept()` BEFORE registering the socket.
  * The per-user socket container is a `set`, so a duplicate `accept` of the same
    ws object is deduplicated (but `ws.accept()` still runs each time).
  * `remove` of the last socket pops the username key entirely; `remove` of an
    unknown user / unknown ws is a silent no-op.
"""

import asyncio
from collections import defaultdict, deque

import pytest

from binu_server.realtime.manager import ConnectionManager


# ---------------------------------------------------------------------------
# Test double: records every call the production code makes on a WebSocket.
# ---------------------------------------------------------------------------
class FakeWebSocket:
    """Minimal async WebSocket stand-in.

    Records accept() calls and every json/text payload into `.sent`.
    `raise_on_send` lets a test simulate a dead socket to pin the
    exception-swallowing behaviour of `_send_json_many`.
    """

    def __init__(self, raise_on_send: bool = False):
        self.accept_calls = 0
        self.sent: list = []
        self.raise_on_send = raise_on_send

    async def accept(self):
        self.accept_calls += 1

    async def send_json(self, data):
        if self.raise_on_send:
            raise RuntimeError("socket is dead")
        self.sent.append(("json", data))

    async def send_text(self, s):
        if self.raise_on_send:
            raise RuntimeError("socket is dead")
        self.sent.append(("text", s))


@pytest.fixture
def cm():
    return ConnectionManager()


# ---------------------------------------------------------------------------
# __init__ : initial in-memory state
# ---------------------------------------------------------------------------
def test_init_starts_with_empty_containers(cm):
    assert isinstance(cm.user_conns, defaultdict)
    assert dict(cm.user_conns) == {}
    assert isinstance(cm.offline_dm, defaultdict)
    assert dict(cm.offline_dm) == {}
    assert isinstance(cm.presence_friend_subs, defaultdict)
    assert dict(cm.presence_friend_subs) == {}
    assert cm.module_off_users == set()
    assert isinstance(cm.module_off_users, set)
    assert isinstance(cm.lock, asyncio.Lock)


def test_init_user_conns_default_factory_is_set(cm):
    # defaultdict(set): missing key materialises an empty set on access.
    created = cm.user_conns["ghost"]
    assert created == set()
    assert isinstance(created, set)


def test_init_offline_dm_default_is_bounded_deque(cm):
    dq = cm.offline_dm["ghost"]
    assert isinstance(dq, deque)
    assert dq.maxlen == 100


# ---------------------------------------------------------------------------
# accept
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_accept_calls_ws_accept_and_registers(cm):
    ws = FakeWebSocket()
    await cm.accept("alice", ws)
    assert ws.accept_calls == 1
    assert cm.user_conns["alice"] == {ws}


@pytest.mark.asyncio
async def test_accept_multiple_sockets_one_user(cm):
    ws1, ws2 = FakeWebSocket(), FakeWebSocket()
    await cm.accept("alice", ws1)
    await cm.accept("alice", ws2)
    assert cm.user_conns["alice"] == {ws1, ws2}
    assert ws1.accept_calls == 1
    assert ws2.accept_calls == 1


@pytest.mark.asyncio
async def test_accept_duplicate_same_ws_dedupes_but_reaccepts(cm):
    # The container is a set, so adding the same ws twice keeps a single entry,
    # yet ws.accept() runs on each accept() call.
    ws = FakeWebSocket()
    await cm.accept("alice", ws)
    await cm.accept("alice", ws)
    assert cm.user_conns["alice"] == {ws}
    assert ws.accept_calls == 2


@pytest.mark.asyncio
async def test_accept_separate_users_isolated(cm):
    a, b = FakeWebSocket(), FakeWebSocket()
    await cm.accept("alice", a)
    await cm.accept("bob", b)
    assert cm.user_conns["alice"] == {a}
    assert cm.user_conns["bob"] == {b}


# ---------------------------------------------------------------------------
# remove
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_remove_last_socket_pops_user(cm):
    ws = FakeWebSocket()
    await cm.accept("alice", ws)
    await cm.remove("alice", ws)
    # key removed entirely (not left as an empty set).
    assert "alice" not in cm.user_conns
    assert await cm.is_online("alice") is False


@pytest.mark.asyncio
async def test_remove_one_of_many_keeps_user_online(cm):
    ws1, ws2 = FakeWebSocket(), FakeWebSocket()
    await cm.accept("alice", ws1)
    await cm.accept("alice", ws2)
    await cm.remove("alice", ws1)
    assert cm.user_conns["alice"] == {ws2}
    assert await cm.is_online("alice") is True


@pytest.mark.asyncio
async def test_remove_unknown_user_is_noop(cm):
    ws = FakeWebSocket()
    # No exception; nothing created.
    await cm.remove("nobody", ws)
    assert "nobody" not in cm.user_conns


@pytest.mark.asyncio
async def test_remove_unknown_ws_for_known_user_is_noop(cm):
    ws1, ws2 = FakeWebSocket(), FakeWebSocket()
    await cm.accept("alice", ws1)
    await cm.remove("alice", ws2)  # ws2 never registered
    assert cm.user_conns["alice"] == {ws1}


# ---------------------------------------------------------------------------
# is_online
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_is_online_false_for_unknown_user(cm):
    assert await cm.is_online("ghost") is False


@pytest.mark.asyncio
async def test_is_online_query_does_not_create_key(cm):
    # is_online uses .get, so it must NOT materialise a defaultdict entry.
    await cm.is_online("ghost")
    assert "ghost" not in cm.user_conns


@pytest.mark.asyncio
async def test_is_online_true_after_accept(cm):
    ws = FakeWebSocket()
    await cm.accept("alice", ws)
    assert await cm.is_online("alice") is True


# ---------------------------------------------------------------------------
# send_user
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_send_user_dict_payload_sent_as_is_to_all_sockets(cm):
    ws1, ws2 = FakeWebSocket(), FakeWebSocket()
    await cm.accept("alice", ws1)
    await cm.accept("alice", ws2)
    payload = {"type": "ping", "n": 1}
    await cm.send_user("alice", payload)
    assert ws1.sent == [("json", payload)]
    assert ws2.sent == [("json", payload)]


@pytest.mark.asyncio
async def test_send_user_str_payload_wrapped_as_system_event(cm):
    ws = FakeWebSocket()
    await cm.accept("alice", ws)
    await cm.send_user("alice", "hello")
    assert len(ws.sent) == 1
    channel, data = ws.sent[0]
    # str payloads go through send_json (NOT send_text) wrapped via _evt().
    assert channel == "json"
    assert data["type"] == "system"
    assert data["text"] == "hello"
    assert "ts" in data


@pytest.mark.asyncio
async def test_send_user_never_uses_send_text(cm):
    ws = FakeWebSocket()
    await cm.accept("alice", ws)
    await cm.send_user("alice", "hi")
    await cm.send_user("alice", {"type": "x"})
    assert all(channel == "json" for channel, _ in ws.sent)


@pytest.mark.asyncio
async def test_send_user_offline_user_is_silent_noop(cm):
    # No sockets registered -> no error, nothing sent.
    await cm.send_user("ghost", {"type": "x"})
    # is_online query path also confirms no key was created.
    assert "ghost" not in cm.user_conns


@pytest.mark.asyncio
async def test_send_user_swallows_socket_exception_and_delivers_to_others(cm):
    # _send_json_many uses gather(return_exceptions=True): a dead socket does
    # not raise and does not block delivery to the healthy socket.
    dead = FakeWebSocket(raise_on_send=True)
    alive = FakeWebSocket()
    await cm.accept("alice", dead)
    await cm.accept("alice", alive)
    payload = {"type": "ping"}
    await cm.send_user("alice", payload)  # must not raise
    assert alive.sent == [("json", payload)]
    assert dead.sent == []
