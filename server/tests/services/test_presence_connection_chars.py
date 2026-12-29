"""Characterization tests: ConnectionManager presence / connection-lifecycle (add-only).

Why: these methods become a future PresenceMixin and are NOT yet characterized by
test_presence_inmemory.py (which only pins accept/remove/is_online/send_user + initial
state) or test_realtime_media_chars.py.  Lock current behavior — including quirks —
ahead of the PresenceMixin extraction.  ADD-ONLY; production code is NOT modified.

Targets (approx. line numbers in serverPostgres.py):
  - flush_offline                        (~198) — drain offline_dm deque to online
                                                  sockets, then flush DB outbound queue
  - handle_module_off                    (~176) — mark sender OFF + push signal to
                                                  the sender's secret-room peers
  - handle_module_heartbeat              (~187) — un-mark OFF + push heartbeat signal
  - subscribe_presence_friends           (~237) — add observer ws to friend-sub set
  - unsubscribe_presence_friends         (~241) — drop ws; pop observer when set empties
  - online_friends_snapshot              (~249) — followees that are currently online
  - broadcast_presence_change_to_followers (~270) — fan presence_change to followers'
                                                  subscribed sockets

Two isolation tiers (mirroring the existing suite):
  * Pure in-memory methods (subscribe/unsubscribe, flush_offline's deque path) use a
    bare ConnectionManager() — no DB needed.
  * DB-touching methods (module off/heartbeat → secret-peer push, online_friends_snapshot,
    broadcast_presence_change_to_followers, flush_offline's _flush_outbound_queue tail)
    use an in-memory aiosqlite engine with both AsyncSessionLocal sessionmakers
    monkeypatched, same as test_realtime_media_chars.py.

Pinned "surprising" behaviors (characterization, NOT fixes):
  * flush_offline drains the per-user offline_dm deque and clears it, then delivers each
    item to the user's online sockets.  flush_offline ALWAYS calls _flush_outbound_queue
    at the end (opening a DB session) even when the in-memory deque was empty — which is
    why every flush_offline test here uses the DB harness.
  * FIXED (#S4): if the user has queued offline DMs but NO connected sockets,
    flush_offline now re-queues the items under the already-held lock (the old no-sockets
    branch re-acquired the non-reentrant `self.lock` and deadlocked).  See
    test_flush_offline_requeues_when_queued_but_no_sockets.
  * handle_module_off ADDS the sender to module_off_users (idempotent: a set) and pushes a
    signal ONLY to peers that share a *secret* room with the sender — normal-room peers
    and the sender themselves receive nothing.
  * handle_module_heartbeat DISCARDs the sender from module_off_users (no error if never
    OFF) and pushes a module_heartbeat signal to the same secret-room peer set.
  * The OFF/heartbeat signal is delivered only to *online* peers; offline peers are
    silently skipped (best-effort WS, no DB queueing here).
  * subscribe_presence_friends stores the raw ws in a per-observer set (dedupes the same
    ws).  unsubscribe removes it and POPS the observer key entirely when the last sub
    goes — symmetric to user_conns/remove.
  * online_friends_snapshot returns one dict per *online* mutual friend only, sorted by name
    (case-insensitive), and reports the friend's live socket count under "connections".
    Offline friends are omitted; one-way followees and strangers are never included even if
    online (2026-10-27: presence is mutual-only).
  * broadcast_presence_change_to_followers sends to the sockets that the subject's *mutual
    friends* subscribed via subscribe_presence_friends — NOT to their chat sockets, and not to
    one-way followers (2026-10-27).  A friend who never subscribed receives nothing.
"""

import asyncio
import json
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager

_NORMAL = "r_norm01"
_SECRET = "r_secr01"


# ---------------------------------------------------------------------------
# FakeWebSocket (same double pattern as the existing characterization tests)
# ---------------------------------------------------------------------------


class FakeWebSocket:
    """Minimal async WebSocket stand-in; records send_json payloads in `.sent`."""

    def __init__(self, raise_on_send: bool = False):
        self.accept_calls = 0
        self.sent: list = []
        self.raise_on_send = raise_on_send

    async def accept(self):
        self.accept_calls += 1

    async def send_json(self, data):
        if self.raise_on_send:
            raise RuntimeError("socket is dead")
        self.sent.append(data)

    async def send_text(self, s):  # pragma: no cover - presence paths use send_json only
        self.sent.append(("text", s))


# ---------------------------------------------------------------------------
# Pure in-memory fixture (no DB) — for sub/unsub + flush_offline deque path
# ---------------------------------------------------------------------------


@pytest_asyncio.fixture
async def cm():
    return ConnectionManager()


# ---------------------------------------------------------------------------
# DB harness — in-memory aiosqlite + monkeypatched sessionmakers + seed
# ---------------------------------------------------------------------------


@pytest_asyncio.fixture
async def harness(monkeypatch):
    """In-memory sqlite + both AsyncSessionLocal patched + a small social graph.

    Seed:
      users: alice (Alice), bob (Bob), carol (Carol), dave (Dave)
      follows: alice->bob, alice->carol  (alice follows bob & carol)
               bob->alice                 (bob follows alice)
      rooms: one secret room {alice, bob}, one normal room {alice, carol}
    """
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
                models.User(username="alice", password="x", nickname="Alice"),
                models.User(username="bob", password="x", nickname="Bob"),
                models.User(username="carol", password="x", nickname="Carol"),
                models.User(username="dave", password="x", nickname="Dave"),
            ]
        )
        s.add_all(
            [
                models.Follow(follower_username="alice", followee_username="bob"),
                models.Follow(follower_username="alice", followee_username="carol"),
                models.Follow(follower_username="bob", followee_username="alice"),
            ]
        )
        s.add_all(
            [
                models.Room(id=_SECRET, name="secret", conversation_type="secret"),
                models.Room(id=_NORMAL, name="normal", conversation_type="normal"),
            ]
        )
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id=_SECRET, username="alice"),
                models.RoomMember(room_id=_SECRET, username="bob"),
                models.RoomMember(room_id=_NORMAL, username="alice"),
                models.RoomMember(room_id=_NORMAL, username="carol"),
            ]
        )
        await s.commit()

    manager = ConnectionManager()
    try:
        yield SimpleNamespace(manager=manager, sessionmaker=sessionmaker)
    finally:
        await engine.dispose()


def _dm_item(room="r1", frm="alice", text="hi", ts="2026-01-01T00:00:00+00:00", **extra):
    item = {"room": room, "from": frm, "text": text, "ts": ts}
    item.update(extra)
    return item


# ===========================================================================
# flush_offline  (in-memory deque path)
# ===========================================================================


# NOTE: flush_offline ALWAYS calls _flush_outbound_queue at the end, which opens a
# real DB session.  Even the in-memory-deque assertions therefore need the patched
# sqlite sessionmaker, so these tests use the `harness` fixture (its OutboundMessage
# table is simply empty for the deque-only cases).


async def test_flush_offline_delivers_queued_items_to_online_socket(harness):
    mgr = harness.manager
    ws = FakeWebSocket()
    await mgr.accept("alice", ws)
    mgr.offline_dm["alice"].append(_dm_item(text="m1"))
    mgr.offline_dm["alice"].append(_dm_item(text="m2"))

    await mgr.flush_offline("alice")

    # Both queued DMs delivered as offline_dm events; queue drained.
    types = [e["type"] for e in ws.sent]
    assert types == ["offline_dm", "offline_dm"]
    texts = {e["text"] for e in ws.sent}
    assert texts == {"m1", "m2"}
    assert len(mgr.offline_dm["alice"]) == 0


async def test_flush_offline_event_shape(harness):
    mgr = harness.manager
    ws = FakeWebSocket()
    await mgr.accept("alice", ws)
    mgr.offline_dm["alice"].append(
        _dm_item(room="r9", frm="bob", text="yo", ts="2026-02-02T03:04:05+00:00")
    )

    await mgr.flush_offline("alice")

    evt = ws.sent[0]
    assert evt["type"] == "offline_dm"
    assert evt["room"] == "r9"
    assert evt["from"] == "bob"
    # No explicit from_nickname in the item -> falls back to the "from" value.
    assert evt["from_nickname"] == "bob"
    assert evt["text"] == "yo"
    assert evt["at"] == "2026-02-02T03:04:05+00:00"


async def test_flush_offline_uses_explicit_from_nickname_when_present(harness):
    mgr = harness.manager
    ws = FakeWebSocket()
    await mgr.accept("alice", ws)
    mgr.offline_dm["alice"].append(_dm_item(frm="bob", from_nickname="Bobby"))

    await mgr.flush_offline("alice")

    assert ws.sent[0]["from_nickname"] == "Bobby"


async def test_flush_offline_requeues_when_queued_but_no_sockets(harness):
    """FIXED (#S4): flush_offline must NOT deadlock when the user has queued offline
    DMs but no connected sockets.

    Previously the no-sockets branch re-acquired `self.lock` while the outer
    ``async with self.lock`` was still held; `asyncio.Lock` is not reentrant, so the
    call blocked forever.  The fix extends the deque directly under the already-held
    outer lock.  We assert the call completes promptly AND the items are re-queued
    (kept for a later flush once the user reconnects).
    """
    mgr = harness.manager
    mgr.offline_dm["alice"].append(_dm_item(text="keep"))
    assert "alice" not in mgr.user_conns  # offline

    # Completes well within the timeout (no deadlock).
    await asyncio.wait_for(mgr.flush_offline("alice"), timeout=0.5)

    # Items are preserved in the queue for a later flush.
    assert [item["text"] for item in mgr.offline_dm["alice"]] == ["keep"]


async def test_flush_offline_empty_queue_is_noop(harness):
    mgr = harness.manager
    ws = FakeWebSocket()
    await mgr.accept("alice", ws)
    # No queued items at all.
    await mgr.flush_offline("alice")
    assert ws.sent == []
    # Querying the deque must not have left stray content.
    assert len(mgr.offline_dm["alice"]) == 0


async def test_flush_offline_unknown_user_is_noop(harness):
    mgr = harness.manager
    # No queue, no sockets -> silent.
    await mgr.flush_offline("ghost")
    # flush_offline ends by calling _flush_outbound_queue which short-circuits
    # for an offline user; nothing observable changes.
    assert "ghost" not in mgr.user_conns


# ===========================================================================
# flush_offline  (DB outbound-queue tail)
# ===========================================================================


async def test_flush_offline_also_flushes_db_outbound_to_online_user(harness):
    """flush_offline's tail (_flush_outbound_queue) pushes pending DB rows too."""
    mgr = harness.manager
    async with harness.sessionmaker() as s:
        s.add(
            models.OutboundMessage(
                room_id=_NORMAL,
                local_id="lid-1",
                sender="carol",
                recipient="alice",
                kind="message",
                payload_json=json.dumps({"ciphertext_body": "CT", "body_nonce": "N"}),
                expires_at=datetime.now(timezone.utc).replace(year=2099),
            )
        )
        await s.commit()

    ws = FakeWebSocket()
    await mgr.accept("alice", ws)

    await mgr.flush_offline("alice")

    msg_events = [e for e in ws.sent if e.get("type") == "message"]
    assert len(msg_events) == 1
    assert msg_events[0]["local_id"] == "lid-1"
    assert msg_events[0]["ciphertext_body"] == "CT"


# ===========================================================================
# handle_module_off / handle_module_heartbeat
# ===========================================================================


async def test_handle_module_off_marks_user_and_signals_secret_peer(harness):
    mgr = harness.manager
    bob_ws = FakeWebSocket()
    await mgr.accept("bob", bob_ws)  # bob shares the SECRET room with alice

    await mgr.handle_module_off("alice")

    # alice is now flagged OFF.
    assert "alice" in mgr.module_off_users
    # bob (secret-room peer) received a module_off signal.
    sigs = [e for e in bob_ws.sent if e.get("type") == "signal"]
    assert len(sigs) == 1
    assert sigs[0]["signal_type"] == "module_off"
    assert sigs[0]["sender"] == "alice"


async def test_handle_module_off_does_not_signal_normal_room_peer(harness):
    mgr = harness.manager
    # carol shares only the NORMAL room with alice -> must NOT get the signal.
    carol_ws = FakeWebSocket()
    await mgr.accept("carol", carol_ws)

    await mgr.handle_module_off("alice")

    assert carol_ws.sent == []
    assert "alice" in mgr.module_off_users


async def test_handle_module_off_does_not_signal_sender_self(harness):
    mgr = harness.manager
    alice_ws = FakeWebSocket()
    await mgr.accept("alice", alice_ws)

    await mgr.handle_module_off("alice")

    # The sender themselves is excluded from the secret-peer push.
    assert alice_ws.sent == []


async def test_handle_module_off_idempotent(harness):
    mgr = harness.manager
    await mgr.handle_module_off("alice")
    await mgr.handle_module_off("alice")
    assert mgr.module_off_users == {"alice"}


async def test_handle_module_heartbeat_clears_off_and_signals(harness):
    mgr = harness.manager
    bob_ws = FakeWebSocket()
    await mgr.accept("bob", bob_ws)

    await mgr.handle_module_off("alice")
    assert "alice" in mgr.module_off_users

    await mgr.handle_module_heartbeat("alice")
    # OFF flag cleared.
    assert "alice" not in mgr.module_off_users
    # bob received both signals; last is the heartbeat.
    sigs = [e for e in bob_ws.sent if e.get("type") == "signal"]
    assert sigs[-1]["signal_type"] == "module_heartbeat"
    assert sigs[-1]["sender"] == "alice"


async def test_handle_module_heartbeat_without_prior_off_is_safe(harness):
    mgr = harness.manager
    bob_ws = FakeWebSocket()
    await mgr.accept("bob", bob_ws)
    # discard() on a not-present element must not raise.
    await mgr.handle_module_heartbeat("alice")
    assert "alice" not in mgr.module_off_users
    sigs = [e for e in bob_ws.sent if e.get("type") == "signal"]
    assert len(sigs) == 1
    assert sigs[0]["signal_type"] == "module_heartbeat"


async def test_handle_module_off_offline_peer_skipped_no_error(harness):
    mgr = harness.manager
    # bob is a secret peer but is OFFLINE -> best-effort push reaches nobody.
    await mgr.handle_module_off("alice")  # must not raise
    assert "alice" in mgr.module_off_users


# ===========================================================================
# subscribe_presence_friends / unsubscribe_presence_friends
# ===========================================================================


async def test_subscribe_presence_friends_adds_ws(cm):
    ws = FakeWebSocket()
    await cm.subscribe_presence_friends("alice", ws)
    assert cm.presence_friend_subs["alice"] == {ws}


async def test_subscribe_presence_friends_dedupes_same_ws(cm):
    ws = FakeWebSocket()
    await cm.subscribe_presence_friends("alice", ws)
    await cm.subscribe_presence_friends("alice", ws)
    assert cm.presence_friend_subs["alice"] == {ws}


async def test_unsubscribe_presence_friends_pops_observer_when_empty(cm):
    ws = FakeWebSocket()
    await cm.subscribe_presence_friends("alice", ws)
    await cm.unsubscribe_presence_friends("alice", ws)
    # Observer key removed entirely once its last sub is gone.
    assert "alice" not in cm.presence_friend_subs


async def test_unsubscribe_keeps_observer_with_remaining_subs(cm):
    ws1, ws2 = FakeWebSocket(), FakeWebSocket()
    await cm.subscribe_presence_friends("alice", ws1)
    await cm.subscribe_presence_friends("alice", ws2)
    await cm.unsubscribe_presence_friends("alice", ws1)
    assert cm.presence_friend_subs["alice"] == {ws2}


async def test_unsubscribe_unknown_observer_is_noop(cm):
    ws = FakeWebSocket()
    await cm.unsubscribe_presence_friends("nobody", ws)
    assert "nobody" not in cm.presence_friend_subs


async def test_unsubscribe_unknown_ws_is_noop(cm):
    ws1, ws2 = FakeWebSocket(), FakeWebSocket()
    await cm.subscribe_presence_friends("alice", ws1)
    await cm.unsubscribe_presence_friends("alice", ws2)  # ws2 never subscribed
    assert cm.presence_friend_subs["alice"] == {ws1}


# ===========================================================================
# online_friends_snapshot
# ===========================================================================


async def test_online_friends_snapshot_only_online_followees(harness):
    mgr = harness.manager
    # alice follows bob & carol. Bring only bob online.
    bob_ws = FakeWebSocket()
    await mgr.accept("bob", bob_ws)

    snap = await mgr.online_friends_snapshot("alice")

    assert [row["username"] for row in snap] == ["bob"]
    assert snap[0]["name"] == "Bob"
    assert snap[0]["nickname"] == "Bob"
    assert snap[0]["connections"] == 1


async def test_online_friends_snapshot_reports_connection_count(harness):
    mgr = harness.manager
    await mgr.accept("bob", FakeWebSocket())
    await mgr.accept("bob", FakeWebSocket())  # bob has two sockets

    snap = await mgr.online_friends_snapshot("alice")
    assert snap[0]["username"] == "bob"
    assert snap[0]["connections"] == 2


async def test_online_friends_snapshot_excludes_non_followees(harness):
    mgr = harness.manager
    # dave is online but alice does NOT follow dave.
    await mgr.accept("dave", FakeWebSocket())
    snap = await mgr.online_friends_snapshot("alice")
    assert all(row["username"] != "dave" for row in snap)


async def test_online_friends_snapshot_sorted_by_name_case_insensitive(harness):
    mgr = harness.manager
    # carol 이 alice 를 맞추가해 친구가 된다 — 스냅샷은 친구(서로 추가)만 담는다.
    async with harness.sessionmaker() as s:
        s.add(models.Follow(follower_username="carol", followee_username="alice"))
        await s.commit()
    await mgr.accept("bob", FakeWebSocket())
    await mgr.accept("carol", FakeWebSocket())
    snap = await mgr.online_friends_snapshot("alice")
    names = [row["name"] for row in snap]
    assert names == sorted(names, key=lambda n: n.lower())
    assert names == ["Bob", "Carol"]


async def test_online_friends_snapshot_excludes_one_way_followees(harness):
    """2026-10-27 — alice 가 carol 을 추가만 했다(carol 은 맞추가 안 함). 접속 중이어도 안 보인다.

    공개 계정은 승인 없이 추가되니, 한 방향으로 보여 주면 아무나 남의 접속 여부를 본다.
    """
    mgr = harness.manager
    await mgr.accept("carol", FakeWebSocket())
    await mgr.accept("bob", FakeWebSocket())

    snap = await mgr.online_friends_snapshot("alice")

    assert [row["username"] for row in snap] == ["bob"]


async def test_online_friends_snapshot_empty_when_no_followees_online(harness):
    mgr = harness.manager
    # Nobody online.
    snap = await mgr.online_friends_snapshot("alice")
    assert snap == []


# ===========================================================================
# broadcast_presence_change_to_followers
# ===========================================================================


async def test_broadcast_presence_reaches_subscribed_follower(harness):
    mgr = harness.manager
    # bob follows alice. bob subscribes his presence-friends socket.
    bob_sub = FakeWebSocket()
    await mgr.subscribe_presence_friends("bob", bob_sub)

    await mgr.broadcast_presence_change_to_followers("alice", "online")

    assert len(bob_sub.sent) == 1
    evt = bob_sub.sent[0]
    assert evt["type"] == "presence_change"
    assert evt["scope"] == "friends"
    assert evt["user"] == "alice"
    assert evt["name"] == "Alice"
    assert evt["status"] == "online"


async def test_broadcast_presence_skips_unsubscribed_follower(harness):
    mgr = harness.manager
    # bob follows alice but has a plain chat socket, NOT a presence-friends sub.
    bob_chat = FakeWebSocket()
    await mgr.accept("bob", bob_chat)

    await mgr.broadcast_presence_change_to_followers("alice", "online")

    # The chat socket is not a presence subscriber -> receives nothing.
    assert bob_chat.sent == []


async def test_broadcast_presence_not_sent_to_one_way_follower(harness):
    """2026-10-27 — dave 가 alice 를 추가만 했다(alice 는 맞추가 안 함). 접속 변화를 받지 않는다."""
    mgr = harness.manager
    async with harness.sessionmaker() as s:
        s.add(models.Follow(follower_username="dave", followee_username="alice"))
        await s.commit()
    dave_sub = FakeWebSocket()
    bob_sub = FakeWebSocket()
    await mgr.subscribe_presence_friends("dave", dave_sub)
    await mgr.subscribe_presence_friends("bob", bob_sub)

    await mgr.broadcast_presence_change_to_followers("alice", "online")

    assert dave_sub.sent == []
    assert len(bob_sub.sent) == 1


async def test_broadcast_presence_not_sent_to_non_follower(harness):
    mgr = harness.manager
    # carol does NOT follow alice (alice follows carol, not the reverse).
    carol_sub = FakeWebSocket()
    await mgr.subscribe_presence_friends("carol", carol_sub)

    await mgr.broadcast_presence_change_to_followers("alice", "offline")

    assert carol_sub.sent == []


# ---------------------------------------------------------------------------
# offline reason (2026-10-21) — 앱을 완전히 종료했을 때만 상대 비밀 메시지를 잠근다.
# ---------------------------------------------------------------------------


async def test_broadcast_presence_offline_carries_reason(harness):
    mgr = harness.manager
    bob_sub = FakeWebSocket()
    await mgr.subscribe_presence_friends("bob", bob_sub)

    await mgr.broadcast_presence_change_to_followers("alice", "offline", reason="stale")

    assert bob_sub.sent[0]["status"] == "offline"
    assert bob_sub.sent[0]["reason"] == "stale"


async def test_broadcast_presence_without_reason_keeps_old_shape(harness):
    """옛 앱(신호 없음)은 예전 모양 그대로 받는다 — `reason` 칸 자체가 없다."""
    mgr = harness.manager
    bob_sub = FakeWebSocket()
    await mgr.subscribe_presence_friends("bob", bob_sub)

    await mgr.broadcast_presence_change_to_followers("alice", "offline")

    assert "reason" not in bob_sub.sent[0]


def test_offline_reason_by_last_heartbeat():
    from binu_server.api.routers.ws import WS_HB_ALIVE_WINDOW_S, offline_reason

    # 신호를 한 번도 안 보낸 옛 앱 — 이유를 붙이지 않는다(받는 쪽은 예전처럼 잠근다).
    assert offline_reason(None, 100.0) is None
    # 앱 종료: 마지막 신호가 몇 초 전 → closed (잠근다).
    assert offline_reason(97.0, 100.0) == "closed"
    assert offline_reason(100.0 - WS_HB_ALIVE_WINDOW_S, 100.0) == "closed"
    # iOS 백그라운드 정지: 서버 ping 타임아웃으로 20~40초 뒤에 끊긴다 → stale (안 잠근다).
    assert offline_reason(75.0, 100.0) == "stale"
