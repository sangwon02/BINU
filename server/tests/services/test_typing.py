"""'작성 중' 표시 릴레이 (2026-10-30) — `POST /typing` · `PresenceMixin.relay_typing`.

받는 앱이 상대의 마스티콘을 작게 띄우는 실시간 신호다. 여기서는

1. 지금 접속한 사람에게만 · 저장 없이(OutboundMessage 에 쌓지 않는다) 보낸다.
2. 관계 게이트는 `/signals` peer 축과 같다 — 차단은 조용히 빼고, 일반은 보낼 수 있는 사이
   (`can_send_normal`) 또는 같은 방, 비밀은 친구 또는 같은 방.
3. 같은 방 · 같은 받는 사람들에게 너무 잦은 start 는 거르고 stop 은 늘 보낸다 · 자기 자신 · 중복은
   뺀다. 다른 1:1 · 나눠 보낸 큰 단톡 묶음은 서로 막지 않는다 (2026-10-31).
4. 마스티콘 값은 짧은 소문자 id 만 싣는다 — 다른 값은 None(신호는 간다).
5. 응답은 늘 `{"status": "ok"}` — 몇 명에게 실렸는지(접속 여부)를 알려 주지 않는다 (2026-10-31).
6. 차단 · 추가처럼 관계가 바뀌면 기억한 게이트를 바로 지운다 (2026-10-31).

를 고정한다.
"""

from types import SimpleNamespace

import pytest
import pytest_asyncio
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager
from binu_server.schemas import AddFriendRequestPayload, BlockUserPayload, TypingPayload
from binu_server.serialization import build_follow_request_id
from binu_server.services import presence as presence_module

_GROUP = "g_" + "c" * 64


class FakeWebSocket:
    def __init__(self):
        self.sent: list = []

    async def accept(self):
        pass

    async def send_json(self, data):
        self.sent.append(data)


@pytest_asyncio.fixture
async def harness(monkeypatch):
    """alice ↔ bob 친구 · carol 은 alice 와 같은 단톡(친구 아님) · dave 는 비공개(alice 를 안 받음) ·
    mallory 는 alice 가 차단."""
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
            + [models.User(username="dave", password="x", nickname="Dave", is_private=True)]
        )
        s.add(models.Room(id=_GROUP, name="group", conversation_type="group"))
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id=_GROUP, username="alice"),
                models.RoomMember(room_id=_GROUP, username="carol"),
                models.Follow(follower_username="alice", followee_username="bob"),
                models.Follow(follower_username="bob", followee_username="alice"),
                models.UserBlock(blocker_username="alice", blocked_username="mallory"),
            ]
        )
        await s.commit()

    mgr = ConnectionManager()
    sockets = {}
    for user in ("bob", "carol", "dave", "mallory", "alice"):
        sockets[user] = FakeWebSocket()
        await mgr.accept(user, sockets[user])
    try:
        yield SimpleNamespace(manager=mgr, sessionmaker=sessionmaker, ws=sockets)
    finally:
        await engine.dispose()


@pytest.fixture
def clock(monkeypatch):
    """`relay_typing` 의 시계 — 거르기(1초) · 게이트 기억(60초)을 시간으로 넘긴다."""
    now = [100.0]
    monkeypatch.setattr(presence_module.time, "monotonic", lambda: now[0])
    return now


def _typing(ws) -> list[dict]:
    return [e for e in ws.sent if e.get("type") == "typing"]


async def test_start_goes_live_to_a_friend_with_the_masticon(harness):
    res = await harness.manager.relay_typing(
        "alice", TypingPayload(peer_user_ids=["bob"], masticon="octopus")
    )

    assert res == {"status": "ok"}
    [event] = _typing(harness.ws["bob"])
    assert event["sender"] == "alice"
    assert event["state"] == "start"
    assert event["masticon"] == "octopus"
    assert event["conversation_id"] is None
    assert event["secret"] is False
    # 저장하지 않는다 — 재접속 때 지난 '작성 중' 이 되살아나면 안 된다.
    async with harness.sessionmaker() as s:
        assert (
            await s.execute(select(func.count()).select_from(models.OutboundMessage))
        ).scalar() == 0


async def test_offline_people_get_nothing(harness):
    await harness.manager.remove("bob", harness.ws["bob"])
    res = await harness.manager.relay_typing("alice", TypingPayload(peer_user_ids=["bob"]))
    assert res == {"status": "ok"}
    assert _typing(harness.ws["bob"]) == []


async def test_response_never_tells_who_is_online(harness):
    """(2026-10-31) 예전 `delivered` 는 친구가 아닌 사람에게도 공개 계정의 접속 여부를 알려 줬다 —
    실렸든 안 실렸든(접속 · 미접속 · 차단 · 거르기) 답이 같아야 한다."""
    mgr = harness.manager
    online = await mgr.relay_typing("mallory", TypingPayload(peer_user_ids=["carol"]))
    await mgr.remove("carol", harness.ws["carol"])
    offline = await mgr.relay_typing(
        "mallory", TypingPayload(peer_user_ids=["carol"], conversation_id=_GROUP)
    )
    blocked = await mgr.relay_typing("mallory", TypingPayload(peer_user_ids=["alice"]))
    throttled = await mgr.relay_typing("mallory", TypingPayload(peer_user_ids=["alice"]))

    assert online == offline == blocked == throttled == {"status": "ok"}
    for res in (online, offline, blocked, throttled):
        assert "delivered" not in res
    # 실제로는 접속해 있던 carol 에게만 실렸다.
    assert len(_typing(harness.ws["carol"])) == 1


async def test_group_typing_follows_each_persons_gate(harness):
    await harness.manager.relay_typing(
        "alice",
        TypingPayload(
            peer_user_ids=["bob", "carol", "dave", "mallory", "alice", "bob"],
            conversation_id=_GROUP,
        ),
    )

    # bob 친구 · carol 같은 방 → 간다. dave 비공개(안 받음) · mallory 차단 · 자기 자신 → 안 간다.
    assert [e["conversation_id"] for e in _typing(harness.ws["bob"])] == [_GROUP]
    assert len(_typing(harness.ws["carol"])) == 1
    for user in ("dave", "mallory", "alice"):
        assert _typing(harness.ws[user]) == []


async def test_secret_typing_needs_friend_or_same_room(harness):
    await harness.manager.relay_typing(
        "alice",
        TypingPayload(
            peer_user_ids=["bob", "carol", "dave"], conversation_id="sd_" + "a" * 64, secret=True
        ),
    )
    assert _typing(harness.ws["bob"])[0]["secret"] is True
    assert len(_typing(harness.ws["carol"])) == 1
    assert _typing(harness.ws["dave"]) == []


async def test_blocked_side_cannot_send_either(harness):
    await harness.manager.relay_typing("mallory", TypingPayload(peer_user_ids=["alice"]))
    assert _typing(harness.ws["alice"]) == []


async def test_rapid_starts_are_throttled_but_stop_always_goes(harness, clock):
    mgr = harness.manager
    bob = harness.ws["bob"]

    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["bob"]))
    clock[0] += 0.3
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["bob"]))
    assert len(_typing(bob)) == 1
    # 다른 방은 따로 센다.
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["bob"], conversation_id=_GROUP))
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["bob"], state="stop"))
    # stop 뒤의 start 는 바로 간다(다시 쓰기 시작).
    clock[0] += 0.1
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["bob"]))
    assert [e["state"] for e in _typing(bob)] == ["start", "start", "stop", "start"]


async def test_starts_to_two_different_one_to_ones_both_go(harness, clock):
    """(2026-10-31) 일반 1:1 은 방 id 가 없다 — 예전에는 모든 1:1 이 거르기 한 칸을 같이 써서, B 방을
    stop 없이 띄워 둔 채 C 방에서 1초 안에 쓰기 시작하면 C 에게 가지 않았다."""
    mgr = harness.manager
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["bob"]))
    clock[0] += 0.2
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["carol"]))

    assert len(_typing(harness.ws["bob"])) == 1
    assert len(_typing(harness.ws["carol"])) == 1


async def test_a_big_group_split_into_chunks_reaches_every_chunk(harness, clock):
    """(2026-10-31) 100명이 넘는 단톡은 앱이 받는 사람을 나눠 보낸다(같은 방 · 같은 순간) — 둘째
    묶음이 첫 묶음의 거르기에 걸리면 안 된다. 같은 묶음을 1초 안에 다시 보내면 여전히 거른다."""
    mgr = harness.manager
    await mgr.relay_typing(
        "alice", TypingPayload(peer_user_ids=["bob", "dave"], conversation_id=_GROUP)
    )
    await mgr.relay_typing(
        "alice", TypingPayload(peer_user_ids=["carol", "mallory"], conversation_id=_GROUP)
    )
    clock[0] += 0.3
    await mgr.relay_typing(
        "alice", TypingPayload(peer_user_ids=["bob", "dave"], conversation_id=_GROUP)
    )

    assert len(_typing(harness.ws["bob"])) == 1
    assert len(_typing(harness.ws["carol"])) == 1


async def test_blocking_stops_typing_at_once_despite_the_cached_gate(harness, clock):
    """(2026-10-31) 예전에는 게이트 기억(60초)이 남아 차단한 사람의 '작성 중' 이 길게는 1분 동안
    계속 넘어왔다. 차단 해제도 바로 반영된다."""
    mgr = harness.manager
    bob = harness.ws["bob"]
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["bob"]))
    assert len(_typing(bob)) == 1  # 허용이 기억됐다.

    await mgr.block_user("bob", BlockUserPayload(target_username="alice"))
    clock[0] += 2.0  # 거르기 창은 지났고, 게이트 기억(60초)은 아직이다.
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["bob"]))
    assert len(_typing(bob)) == 1

    await mgr.unblock_user("bob", "alice")
    clock[0] += 2.0
    # 차단이 친구(Follow)를 지웠지만 bob 은 공개 계정이라 일반 '작성 중' 은 다시 받는다.
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["bob"]))
    assert len(_typing(bob)) == 2


async def test_a_new_follow_opens_the_gate_without_waiting(harness, clock):
    """비공개 dave 는 alice 를 안 받았다(거부가 기억된다). dave 가 alice 를 추가하면 바로 받는다."""
    mgr = harness.manager
    dave = harness.ws["dave"]
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["dave"]))
    assert _typing(dave) == []

    await mgr.create_friend_request(
        "dave", AddFriendRequestPayload(target_username="alice"), push=False
    )
    clock[0] += 2.0
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["dave"]))
    assert len(_typing(dave)) == 1


@pytest.mark.parametrize(
    "remove",
    [
        pytest.param(lambda mgr: mgr.remove_friend("bob", "alice"), id="remove_friend"),
        pytest.param(lambda mgr: mgr.unfollow("bob", "alice"), id="unfollow"),
        pytest.param(lambda mgr: mgr.remove_follow("bob", "alice"), id="remove_follow"),
    ],
)
async def test_ending_a_friendship_stops_secret_typing_at_once(harness, clock, remove):
    """(2026-10-31) 친구 사이를 끊는 길마다 게이트 기억을 바로 지운다 — 남으면 끊은 뒤에도 비밀
    '작성 중' 이 길게는 1분 동안 계속 넘어갔다."""
    mgr = harness.manager
    bob = harness.ws["bob"]
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["bob"], secret=True))
    assert len(_typing(bob)) == 1  # 허용이 기억됐다.

    await remove(mgr)
    clock[0] += 2.0  # 거르기 창은 지났고, 게이트 기억(60초)은 아직이다.
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["bob"], secret=True))
    assert len(_typing(bob)) == 1


async def test_rejecting_a_request_clears_the_gate_memory(harness, clock):
    """(2026-10-31) 거절도 관계를 바꾼다 — 그 사이의 게이트 기억을 지운다."""
    mgr = harness.manager
    await mgr.create_friend_request(
        "alice", AddFriendRequestPayload(target_username="dave"), push=False
    )
    clock[0] += 2.0
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["dave"]))
    assert any({k[0], k[1]} == {"alice", "dave"} for k in mgr.typing_gate_cache)

    await mgr.reject_friend_request("dave", build_follow_request_id("alice", "dave"))

    assert not any({k[0], k[1]} == {"alice", "dave"} for k in mgr.typing_gate_cache)


async def test_a_gate_answer_read_across_an_invalidation_is_not_cached(harness, monkeypatch):
    """DB 를 묻는 사이(await) 관계가 바뀌면 그 답은 바뀌기 전 것일 수 있다 — 이번 한 번만 쓰고
    기억하지 않는다(다음 요청이 다시 묻는다)."""
    mgr = harness.manager
    original = type(mgr)._typing_gate

    async def gate_then_block(self, db, sender, peer, *, secret):
        verdict = await original(self, db, sender, peer, secret=secret)
        self.invalidate_typing_gate(sender, peer)  # 그 사이 다른 요청이 관계를 바꿨다.
        return verdict

    monkeypatch.setattr(type(mgr), "_typing_gate", gate_then_block)
    await mgr.relay_typing("alice", TypingPayload(peer_user_ids=["bob"]))

    assert len(_typing(harness.ws["bob"])) == 1
    assert mgr.typing_gate_cache == {}


def test_invalidate_clears_both_directions_and_both_kinds():
    mgr = ConnectionManager()
    for key in [
        ("alice", "bob", False),
        ("alice", "bob", True),
        ("bob", "alice", False),
        ("bob", "alice", True),
        ("alice", "carol", False),
    ]:
        mgr.typing_gate_cache[key] = (True, 0.0)

    mgr.invalidate_typing_gate("bob", "alice")

    assert mgr.typing_gate_cache == {("alice", "carol", False): (True, 0.0)}


def test_masticon_value_is_a_short_lowercase_id():
    assert TypingPayload(peer_user_ids=["b"], masticon="Lime").masticon == "lime"
    assert TypingPayload(peer_user_ids=["b"], masticon="<script>").masticon is None
    assert TypingPayload(peer_user_ids=["b"], masticon="x" * 17).masticon is None
    assert TypingPayload(peer_user_ids=["b"], masticon=3).masticon is None
    assert TypingPayload(peer_user_ids=["b"]).masticon is None
