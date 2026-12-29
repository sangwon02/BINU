"""1:1 읽음 커서 기억 — 받는 사람이 꺼져 있을 때 온 커서를 /ws 접속 때 다시 준다 (2026-10-27).

왜: 1:1(일반 · 비밀) 신호는 서버에 방이 없어 큐 없이 라이브로만 흘린다(`_queue_signal_for_peer`).
받는 사람이 꺼져 있으면 읽음 커서가 사라졌고, 두 사람이 서로 다른 때에만 켜져 있으면 보낸 쪽의
재전송(상대 접속 알림 · req 답)도 끝내 만나지 못했다 — 상대가 읽었는데 "1" 이 남았다.

서버는 (받는 사람 → (보낸 사람, 방 범위)) 마다 **가장 큰 읽음 시각 하나만** 메모리에 기억했다가
받는 사람이 /ws 에 붙으면 라이브와 같은 모양(req 없음)으로 다시 준다. 여기서는

1. 꺼져 있는 상대에게 온 커서: `delivered` 는 False 그대로 · 기억은 한다 · DB 에는 안 쓴다.
2. 접속 때 (보낸 사람, 방 범위)마다 한 장 — 가장 큰 값 · req 없음 · 라이브와 같은 모양에 재생
   표시(`replay`)만 더 붙는다 · 라이브 프레임에는 그 표시가 없다.
3. 일반 1:1 과 비밀 1:1(`sd_…` — payload room_id · 옛 빌드의 local_message_id) 범위가 따로다.
4. 수명(7일) · 받는 사람당 500개 상한 · 커서 아닌 신호 · 못 읽는 값은 기억하지 않는다.
   다시 안 오는 받는 사람의 몫도 한 시간에 한 번 쓸어 낸다.
5. 재생이 터져도 접속은 산다 · 더는 보낼 수 없게 된 사람(차단 · 비공개 승인 전)의 커서는 주지
   않는다 · 라이브는 그대로다.
6. 방 범위는 일반 1:1 과 두 사람 사이의 비밀 방 두 개뿐 — 아무 방 필드로 받는 사람 몫을 채워
   진짜 친구의 커서를 밀어낼 수 없다. 재생의 관계 게이트(한 번에 묻기)는 라이브 게이트와 같다.
7. 관계 게이트는 방 범위마다 다르다 (2026-10-27) — 일반 1:1 범위는 일반 규칙(받는 사람이 공개
   이거나 나를 추가함), 비밀 1:1 범위는 비밀 규칙(친구 또는 같은 방). 차단한 쌍은 403 없이
   조용히 버리고 기억하지 않는다.

를 고정한다.
"""

import json
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import and_, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager
from binu_server.services import messaging as messaging_module
from binu_server.services.messaging import (
    PEER_READ_CURSOR_CAP,
    PEER_READ_CURSOR_REPLAY_FIELD,
    PEER_READ_CURSOR_SWEEP_EVERY,
    PEER_READ_CURSOR_TTL,
    peer_read_cursor_scope,
    remember_peer_read_cursor,
    secret_direct_room_ids_for,
)

# alice ↔ bob: 친구(양방향 follow) · carol: alice 와 같은 그룹의 비친구 멤버 · mallory: 남.
_GROUP = "g_" + "c" * 64
# alice · bob 사이의 비밀 1:1 방 두 개 — 앱 `secret-direct-room-id.test.ts` 가 고정한 값과 같다.
# alice 가 방장인 방 · bob 이 방장인 방.
_SD_MINE = "sd_85adfb117a16b641077fc1308f2e4c87260adf805a8d5ca808eb5db03afb06de"
_SD_THEIRS = "sd_1090926830cfa5c1ab3110cc3c8676d0050578ad85dae102fea072d480433bc0"
# 형식만 맞는 남의 방 id — 이 두 사람 사이의 방이 아니다.
_SD_FOREIGN = "sd_" + "a" * 64

_T0 = datetime(2026, 10, 27, 12, 0, tzinfo=timezone.utc)


class FakeWebSocket:
    def __init__(self):
        self.sent: list = []

    async def accept(self):
        pass

    async def send_json(self, data):
        self.sent.append(data)


@pytest_asyncio.fixture
async def harness(monkeypatch):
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
        s.add(models.Room(id=_GROUP, name="group", conversation_type="group"))
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id=_GROUP, username="alice"),
                models.RoomMember(room_id=_GROUP, username="carol"),
                models.Follow(follower_username="alice", followee_username="bob"),
                models.Follow(follower_username="bob", followee_username="alice"),
            ]
        )
        await s.commit()

    try:
        yield SimpleNamespace(manager=ConnectionManager(), sessionmaker=sessionmaker)
    finally:
        await engine.dispose()


async def _send_cursor(mgr, up_to, *, sender="bob", to="alice", lmid=None, **extra):
    """보낸 앱이 POST /signals(peer 축)로 보내는 커서 — 일반 1:1 의 local_message_id 는 받는
    사람 이름(보낸 쪽의 대화 id)이다."""
    payload = {"up_to_ts": up_to, **extra}
    return await mgr._queue_signal_for_peer(to, sender, "read_cursor", lmid or to, payload)


async def _connect(mgr, user="alice") -> FakeWebSocket:
    """`/ws` 접속 순서 그대로 — accept → 큐 재생 → 1:1 커서 재생."""
    ws = FakeWebSocket()
    await mgr.accept(user, ws)
    await mgr.flush_offline(user)
    await mgr.replay_peer_read_cursors(user, ws)
    return ws


def _cursor_frames(ws) -> list[dict]:
    return [
        e for e in ws.sent if e.get("type") == "signal" and e.get("signal_type") == "read_cursor"
    ]


def _summary(frames) -> list[tuple]:
    return [
        (f["sender"], f.get("room_id"), f["local_message_id"], f["up_to_ts"], "req" in f)
        for f in frames
    ]


def _remembered(mgr, recipient="alice") -> dict:
    bucket = mgr.peer_read_cursors.get(recipient) or {}
    return {key: cursor.up_to_ts for key, cursor in bucket.items()}


def _at(monkeypatch, when: datetime) -> None:
    monkeypatch.setattr(messaging_module, "now_utc", lambda: when)


# ---------------------------------------------------------------------------
# 기억
# ---------------------------------------------------------------------------


async def test_offline_peer_is_not_delivered_but_the_cursor_is_remembered(harness):
    mgr = harness.manager

    delivered = await _send_cursor(mgr, 1_000, req=1)

    # 응답은 예전 그대로 "라이브로 못 갔다" — 보낸 앱의 재전송(상대 접속 시)을 끄지 않는다.
    assert delivered is False
    assert _remembered(mgr) == {("bob", ""): 1_000}
    # 메모리에만 — 큐(DB)에는 아무것도 안 쓴다.
    async with harness.sessionmaker() as s:
        count = (await s.execute(select(func.count()).select_from(models.OutboundMessage))).one()
    assert count == (0,)


async def test_online_peer_still_gets_the_live_frame_and_memory_keeps_the_max(harness):
    mgr = harness.manager
    live = FakeWebSocket()
    await mgr.accept("alice", live)

    assert await _send_cursor(mgr, 500) is True
    assert await _send_cursor(mgr, 300) is True

    # 라이브는 예전처럼 온 값을 그대로 흘린다(작은 값도) — 받는 앱이 큰 값만 남긴다.
    assert [f["up_to_ts"] for f in _cursor_frames(live)] == [500, 300]
    assert _remembered(mgr) == {("bob", ""): 500}

    ws = await _connect(mgr)
    assert [f["up_to_ts"] for f in _cursor_frames(ws)] == [500]


async def _set_private(sessionmaker, username: str, value: bool = True) -> None:
    async with sessionmaker() as s:
        user = await s.get(models.User, username)
        user.is_private = value
        await s.commit()


async def _block(sessionmaker, blocker: str, blocked: str) -> None:
    async with sessionmaker() as s:
        s.add(models.UserBlock(blocker_username=blocker, blocked_username=blocked))
        await s.commit()


async def test_stranger_to_a_private_account_is_rejected_before_anything_is_remembered(harness):
    """비공개 계정(alice)이 승인하지 않은 사람의 일반 커서는 403 — 기억 전에 막힌다."""
    await _set_private(harness.sessionmaker, "alice")
    with pytest.raises(HTTPException) as exc:
        await _send_cursor(harness.manager, 1_000, sender="mallory")
    assert exc.value.status_code == 403
    assert harness.manager.peer_read_cursors == {}


async def test_stranger_to_a_public_account_may_send_a_normal_cursor(harness):
    """공개 계정에는 일반 1:1 을 보낼 수 있으니(2026-10-27) 그 읽음 커서도 간다."""
    assert await _send_cursor(harness.manager, 1_000, sender="mallory") is False
    assert _remembered(harness.manager) == {("mallory", ""): 1_000}


async def test_stranger_secret_scope_cursor_is_rejected(harness):
    """비밀 1:1 범위 커서는 비밀 규칙(친구 또는 같은 방) — 공개 계정이어도 남은 403."""
    mallory_rooms = secret_direct_room_ids_for("mallory", "alice")
    with pytest.raises(HTTPException) as exc:
        await _send_cursor(
            harness.manager,
            1_000,
            sender="mallory",
            lmid=mallory_rooms[0],
            room_id=mallory_rooms[0],
        )
    assert exc.value.status_code == 403
    assert harness.manager.peer_read_cursors == {}


@pytest.mark.parametrize(("blocker", "blocked"), [("alice", "bob"), ("bob", "alice")])
async def test_blocked_pair_cursor_is_dropped_silently_and_not_remembered(
    harness, blocker, blocked
):
    """차단한 쌍은 403 없이 버린다 — 막힌 쪽 응답은 "상대가 꺼져 있다" 와 같다."""
    mgr = harness.manager
    live = FakeWebSocket()
    await mgr.accept("alice", live)
    await _block(harness.sessionmaker, blocker, blocked)

    assert await _send_cursor(mgr, 1_000) is False

    assert _cursor_frames(live) == []
    assert mgr.peer_read_cursors == {}


async def test_other_signals_are_not_remembered(harness):
    mgr = harness.manager
    for signal_type in ("delete", "edit", "reaction", "secret_media_save_request", "room_leave"):
        await mgr._queue_signal_for_peer(
            "alice", "bob", signal_type, "alice", {"up_to_ts": 1_000, "room_id": _SD_MINE}
        )

    assert mgr.peer_read_cursors == {}
    assert (await _connect(mgr)).sent == []


@pytest.mark.parametrize(
    "payload",
    [
        None,
        {},
        {"up_to_ts": "1000"},
        {"up_to_ts": True},
        {"up_to_ts": None},
        {"up_to_ts": [1000]},
        {"up_to_ts": float("nan")},
        {"up_to_ts": float("inf")},
        # 309자리 이상 — float 로 바꿀 때 OverflowError (큐 행과 같은 검사).
        {"up_to_ts": 9 * 10**400},
        # 받는 앱이 버리는 값.
        {"up_to_ts": 0},
        {"up_to_ts": -5},
        # 메모리에 남는 값이라 아무 길이나 받지 않는다.
        {"up_to_ts": 1_000, "room_id": "x" * 300},
    ],
)
async def test_unreadable_values_are_not_remembered_and_live_relay_is_unchanged(harness, payload):
    mgr = harness.manager
    live = FakeWebSocket()
    await mgr.accept("alice", live)

    delivered = await mgr._queue_signal_for_peer("alice", "bob", "read_cursor", "alice", payload)

    assert delivered is True
    assert len(live.sent) == 1
    assert mgr.peer_read_cursors == {}


async def test_overlong_local_message_id_is_not_remembered(harness):
    mgr = harness.manager
    await _send_cursor(mgr, 1_000, lmid="y" * 300)
    assert mgr.peer_read_cursors == {}


async def test_unreadable_value_never_lowers_or_replaces_the_remembered_one(harness):
    mgr = harness.manager
    await _send_cursor(mgr, 1_000)
    await _send_cursor(mgr, "2000")
    await _send_cursor(mgr, 9 * 10**400)
    await _send_cursor(mgr, 400)

    assert _remembered(mgr) == {("bob", ""): 1_000}


async def test_remember_failure_does_not_break_the_live_relay(harness, monkeypatch):
    mgr = harness.manager
    live = FakeWebSocket()
    await mgr.accept("alice", live)

    def boom(*_args, **_kw):
        raise RuntimeError("unexpected")

    monkeypatch.setattr(messaging_module, "remember_peer_read_cursor", boom)

    assert await _send_cursor(mgr, 1_000) is True
    assert [f["up_to_ts"] for f in _cursor_frames(live)] == [1_000]


# ---------------------------------------------------------------------------
# 방 범위
# ---------------------------------------------------------------------------


def test_secret_direct_room_ids_match_the_app_derivation():
    # 앱 `secretDirectRoomIdsFor(self, peer)` 와 같은 값 · 같은 순서(내가 방장인 방이 먼저).
    assert secret_direct_room_ids_for("alice", "bob") == (_SD_MINE, _SD_THEIRS)
    assert secret_direct_room_ids_for("bob", "alice") == (_SD_THEIRS, _SD_MINE)
    # 앱처럼 앞뒤 공백을 빼고 소문자로 바꿔 넣는다.
    assert secret_direct_room_ids_for(" Alice ", "BOB") == (_SD_MINE, _SD_THEIRS)
    assert secret_direct_room_ids_for("alice", "  ") == ()


def test_scope_follows_the_receiving_app_room_resolution():
    def scope(lmid, payload, sender="bob", recipient="alice"):
        return peer_read_cursor_scope(lmid, payload, sender, recipient)

    # 1. payload 의 방 필드 — 두 사람 사이의 비밀 방이면.
    assert scope("alice", {"room_id": _SD_MINE}) == _SD_MINE
    assert scope(_SD_THEIRS, {"room_id": _SD_MINE}) == _SD_MINE
    assert scope("alice", {"room_id": _SD_THEIRS}) == _SD_THEIRS
    # 2. 방 필드를 안 싣는 옛 빌드 — local_message_id 가 비밀 1:1 방 id.
    assert scope(_SD_THEIRS, {}) == _SD_THEIRS
    # 3. 그 밖은 일반 1:1.
    assert scope("alice", {}) == ""
    assert scope("alice", {"room_id": ""}) == ""
    assert scope("alice", {"room_id": 123}) == ""
    assert scope("sd_" + "Z" * 64, {}) == ""
    assert scope("sd_" + "a" * 63, {}) == ""
    # 두 사람 사이의 비밀 방이 아니면 기억하지 않는다 — 받는 앱도 버린다.
    assert scope("alice", {"room_id": _SD_FOREIGN}) is None
    assert scope(_SD_FOREIGN, {}) is None
    assert scope("alice", {"room_id": "junk"}) is None
    assert scope("alice", {"room_id": "g_" + "c" * 64}) is None
    assert scope("alice", {"room_id": "x" * 300}) is None
    # 같은 방 id 라도 다른 두 사람 사이에서 온 것이면 남의 방이다.
    assert scope("carol", {"room_id": _SD_MINE}, sender="carol") is None


async def test_reconnect_replays_one_frame_per_sender_and_scope_with_the_max_and_no_req(harness):
    mgr = harness.manager
    # bob 의 일반 1:1 커서 — 첫 장은 req(방 진입), 늦게 온 작은 값도 있다.
    await _send_cursor(mgr, 100, req=1)
    await _send_cursor(mgr, 300)
    await _send_cursor(mgr, 200)
    # bob 의 비밀 1:1 (내가 방장인 방) — 새 앱은 방 id 를 payload 에 싣는다.
    await _send_cursor(mgr, 50, lmid=_SD_MINE, room_id=_SD_MINE, req=1)
    await _send_cursor(mgr, 70, lmid=_SD_MINE, room_id=_SD_MINE)
    # bob 의 다른 비밀 1:1 (bob 이 방장인 방) — 방 필드를 안 싣는 옛 빌드.
    await _send_cursor(mgr, 900, lmid=_SD_THEIRS)
    # carol(같은 그룹의 비친구 멤버)의 일반 1:1 커서.
    await _send_cursor(mgr, 10, sender="carol")

    ws = await _connect(mgr)
    expected = [
        ("bob", None, "alice", 300, False),
        ("bob", _SD_MINE, _SD_MINE, 70, False),
        ("bob", None, _SD_THEIRS, 900, False),
        ("carol", None, "alice", 10, False),
    ]
    assert _summary(_cursor_frames(ws)) == expected
    # 커서 말고는 아무것도 안 보낸다.
    assert len(ws.sent) == len(expected)

    # 주고 나서도 지우지 않는다 — 다음 접속(반쯤 끊긴 소켓이 삼켰을 수도 있다)에도 같은 것.
    ws2 = await _connect(mgr)
    assert _summary(_cursor_frames(ws2)) == expected


async def test_normal_and_secret_scopes_never_overwrite_each_other(harness):
    mgr = harness.manager
    await _send_cursor(mgr, 9_000, lmid=_SD_MINE, room_id=_SD_MINE)
    await _send_cursor(mgr, 1_000)

    assert _remembered(mgr) == {("bob", _SD_MINE): 9_000, ("bob", ""): 1_000}


async def test_replayed_frame_has_the_live_frame_shape_without_req_plus_the_marker(harness):
    mgr = harness.manager
    live = FakeWebSocket()
    await mgr.accept("alice", live)
    await _send_cursor(mgr, 1_730_000_000_123, lmid=_SD_MINE, room_id=_SD_MINE, req=1)
    [live_frame] = _cursor_frames(live)
    await mgr.remove("alice", live)

    ws = await _connect(mgr)
    [replayed] = _cursor_frames(ws)

    # 재생 표시는 재생 프레임에만 — 받는 앱의 방 화면은 이 표시가 있으면 받지 않는다.
    assert replayed[PEER_READ_CURSOR_REPLAY_FIELD] is True
    assert PEER_READ_CURSOR_REPLAY_FIELD not in live_frame

    expected = {k: v for k, v in live_frame.items() if k not in ("req", "ts")}
    assert {
        k: v for k, v in replayed.items() if k not in ("ts", PEER_READ_CURSOR_REPLAY_FIELD)
    } == expected
    # 키 순서까지 같다(라이브는 payload 를 top-level 로 편다) · 표시는 맨 뒤 · 정수는 정수로.
    assert [k for k in replayed] == [k for k in live_frame if k != "req"] + [
        PEER_READ_CURSOR_REPLAY_FIELD
    ]
    assert isinstance(replayed["up_to_ts"], int)
    assert replayed["peer_user_id"] == replayed["sender"] == "bob"
    assert isinstance(replayed["ts"], str)


@pytest.mark.parametrize(
    "extra",
    [
        {},
        {"req": 1},
        {"lmid": _SD_MINE, "room_id": _SD_MINE},
        {"lmid": _SD_THEIRS},
    ],
)
async def test_live_frames_never_carry_the_replay_marker(harness, extra):
    """라이브는 예전 그대로다 — 일반 · 비밀 · req · 옛 빌드 모양 모두 표시 없이 간다."""
    mgr = harness.manager
    live = FakeWebSocket()
    await mgr.accept("alice", live)

    assert await _send_cursor(mgr, 1_000, **extra) is True

    [frame] = _cursor_frames(live)
    assert PEER_READ_CURSOR_REPLAY_FIELD not in frame
    # 같은 커서의 재생에는 붙는다.
    [replayed] = _cursor_frames(await _connect(mgr))
    assert replayed[PEER_READ_CURSOR_REPLAY_FIELD] is True


async def test_replay_goes_only_to_the_socket_that_just_connected(harness):
    mgr = harness.manager
    await _send_cursor(mgr, 1_000)
    old = FakeWebSocket()
    await mgr.accept("alice", old)
    old.sent.clear()

    new = await _connect(mgr)

    assert len(_cursor_frames(new)) == 1
    assert _cursor_frames(old) == []


# ---------------------------------------------------------------------------
# 수명 · 상한
# ---------------------------------------------------------------------------


async def test_cursors_older_than_seven_days_are_dropped(harness, monkeypatch):
    mgr = harness.manager
    _at(monkeypatch, _T0)
    await _send_cursor(mgr, 1_000)
    await _send_cursor(mgr, 2_000, sender="carol")
    # carol 은 하루 뒤 같은 값을 다시 보낸다(재접속 재동기화) — 수명이 다시 시작된다.
    _at(monkeypatch, _T0 + timedelta(days=1))
    await _send_cursor(mgr, 2_000, sender="carol")

    _at(monkeypatch, _T0 + PEER_READ_CURSOR_TTL)
    ws = await _connect(mgr)
    assert [f["sender"] for f in _cursor_frames(ws)] == ["bob", "carol"]

    _at(monkeypatch, _T0 + PEER_READ_CURSOR_TTL + timedelta(seconds=1))
    ws = await _connect(mgr)
    assert [f["sender"] for f in _cursor_frames(ws)] == ["carol"]
    assert _remembered(mgr) == {("carol", ""): 2_000}

    _at(monkeypatch, _T0 + timedelta(days=1) + PEER_READ_CURSOR_TTL + timedelta(seconds=1))
    ws = await _connect(mgr)
    assert _cursor_frames(ws) == []
    assert "alice" not in mgr.peer_read_cursors


def test_expired_cursors_are_also_dropped_when_a_new_one_arrives():
    cache: dict = {}
    remember_peer_read_cursor(cache, "alice", "bob", "alice", {"up_to_ts": 1}, _T0)
    later = _T0 + PEER_READ_CURSOR_TTL + timedelta(seconds=1)
    remember_peer_read_cursor(cache, "alice", "carol", "alice", {"up_to_ts": 2}, later)

    assert list(cache["alice"]) == [("carol", "")]


def test_each_recipient_keeps_at_most_the_cap_and_evicts_the_least_recently_updated():
    cache: dict = {}
    now = _T0
    for i in range(PEER_READ_CURSOR_CAP + 5):
        now += timedelta(seconds=1)
        remember_peer_read_cursor(cache, "alice", f"u{i}", "alice", {"up_to_ts": 1_000}, now)
        if i == 10:
            # u0 은 다시 올라 맨 뒤로 간다 — 가장 오래 안 바뀐 것부터 버린다.
            now += timedelta(seconds=1)
            remember_peer_read_cursor(cache, "alice", "u0", "alice", {"up_to_ts": 2_000}, now)
    # 다른 받는 사람의 몫은 따로 센다.
    remember_peer_read_cursor(cache, "bob", "alice", "bob", {"up_to_ts": 1}, now)

    bucket = cache["alice"]
    assert isinstance(bucket, OrderedDict)
    assert len(bucket) == PEER_READ_CURSOR_CAP
    senders = {sender for sender, _scope in bucket}
    assert "u0" in senders
    assert not senders & {"u1", "u2", "u3", "u4", "u5"}
    assert {"u6", f"u{PEER_READ_CURSOR_CAP + 4}"} <= senders
    assert list(cache["bob"]) == [("alice", "")]


def test_equal_value_refreshes_but_a_lower_value_does_not():
    cache: dict = {}
    remember_peer_read_cursor(cache, "alice", "bob", "alice", {"up_to_ts": 1_000}, _T0)
    later = _T0 + timedelta(days=3)
    assert (
        remember_peer_read_cursor(cache, "alice", "bob", "alice", {"up_to_ts": 999}, later) is False
    )
    assert cache["alice"][("bob", "")].stored_at == _T0
    assert remember_peer_read_cursor(cache, "alice", "bob", "alice", {"up_to_ts": 1_000}, later)
    assert cache["alice"][("bob", "")].stored_at == later


# ---------------------------------------------------------------------------
# 관계 게이트 · 실패
# ---------------------------------------------------------------------------


async def _unfriend(sessionmaker) -> None:
    """alice 와 bob 이 친구를 끊었다 — 방도 안 겹친다."""
    async with sessionmaker() as s:
        await s.execute(
            delete(models.Follow).where(
                and_(
                    models.Follow.follower_username.in_(["alice", "bob"]),
                    models.Follow.followee_username.in_(["alice", "bob"]),
                )
            )
        )
        await s.commit()


@pytest.mark.parametrize("how", ["blocked", "private_and_unfriended"])
async def test_cursors_from_someone_no_longer_related_are_not_replayed(harness, how):
    mgr = harness.manager
    await _send_cursor(mgr, 1_000)
    await _send_cursor(mgr, 2_000, sender="carol")

    if how == "blocked":
        await _block(harness.sessionmaker, "alice", "bob")
    else:
        # 친구를 끊고 alice 가 비공개가 됐다 — bob 은 더는 일반 1:1 도 보낼 수 없다.
        await _unfriend(harness.sessionmaker)
        await _set_private(harness.sessionmaker, "alice")

    ws = await _connect(mgr)

    # carol(같은 그룹 멤버)은 그대로 · bob 의 커서는 주지 않고 버린다.
    assert [f["sender"] for f in _cursor_frames(ws)] == ["carol"]
    assert _remembered(mgr) == {("carol", ""): 2_000}


async def test_replay_gate_is_per_scope(harness):
    """친구를 끊으면 비밀 1:1 범위 커서는 버리지만, 공개 계정 앞 일반 1:1 범위는 그대로 준다."""
    mgr = harness.manager
    await _send_cursor(mgr, 1_000)
    await _send_cursor(mgr, 2_000, lmid=_SD_MINE, room_id=_SD_MINE)
    await _send_cursor(mgr, 3_000, lmid=_SD_THEIRS)

    await _unfriend(harness.sessionmaker)
    ws = await _connect(mgr)

    assert _summary(_cursor_frames(ws)) == [("bob", None, "alice", 1_000, False)]
    assert _remembered(mgr) == {("bob", ""): 1_000}


async def test_replay_failure_never_raises_into_the_ws_handler(harness, monkeypatch):
    mgr = harness.manager
    await _send_cursor(mgr, 1_000)

    async def gate_down(*_args, **_kw):
        raise RuntimeError("db down")

    monkeypatch.setattr(mgr, "_peer_signal_related_senders", gate_down)
    ws = FakeWebSocket()
    await mgr.accept("alice", ws)

    await mgr.replay_peer_read_cursors("alice", ws)

    assert ws.sent == []
    # 못 준 커서는 그대로 남는다 — 다음 접속에 다시 시도한다.
    assert _remembered(mgr) == {("bob", ""): 1_000}


async def test_replay_with_nothing_remembered_sends_nothing(harness):
    ws = await _connect(harness.manager, "carol")
    assert ws.sent == []


async def test_group_cursor_queue_replay_is_unchanged(harness):
    """방 축(그룹) 커서는 예전처럼 큐로 재생된다 — 1:1 기억과 섞이지 않는다."""
    mgr = harness.manager
    await mgr._queue_signal_for_room(_GROUP, "carol", "read_cursor", _GROUP, {"up_to_ts": 5})
    await _send_cursor(mgr, 7)

    ws = await _connect(mgr)

    frames = _cursor_frames(ws)
    assert [(f["sender"], f.get("room_id"), f["up_to_ts"]) for f in frames] == [
        ("carol", _GROUP, 5),
        ("bob", None, 7),
    ]
    assert "peer_user_id" not in frames[0]
    # 그룹 커서는 1:1 기억에 들어가지 않는다.
    assert _remembered(mgr) == {("bob", ""): 7}
    async with harness.sessionmaker() as s:
        rows = (await s.execute(select(models.OutboundMessage))).scalars().all()
    assert [json.loads(r.payload_json)["up_to_ts"] for r in rows] == [5]


# ---------------------------------------------------------------------------
# 방 범위 제한 — 받는 사람 몫을 채워 밀어내기
# ---------------------------------------------------------------------------


async def test_group_member_cannot_flood_the_recipient_with_made_up_rooms(harness):
    """같은 그룹의 비친구 멤버(carol)가 아무 방 필드로 보내도 bob(친구)의 커서가 남는다."""
    mgr = harness.manager
    live = FakeWebSocket()
    await mgr.accept("alice", live)
    await _send_cursor(mgr, 1_000)

    for i in range(PEER_READ_CURSOR_CAP + 10):
        room = f"junk-{i}" if i % 2 else "sd_" + f"{i:064x}"
        assert await _send_cursor(mgr, 5_000 + i, sender="carol", room_id=room) is True
    # 방 필드 없이 local_message_id 에 남의 비밀 방 id 를 넣어도 마찬가지다.
    await _send_cursor(mgr, 9_000, sender="carol", lmid=_SD_FOREIGN)
    # 다른 두 사람(alice · carol) 사이의 방 id 를 bob 이 실어도 기억하지 않는다.
    alice_carol = secret_direct_room_ids_for("alice", "carol")[0]
    await _send_cursor(mgr, 9_500, room_id=alice_carol)

    # 기억하지 않을 뿐 라이브는 예전처럼 간다.
    assert len(_cursor_frames(live)) == 1 + PEER_READ_CURSOR_CAP + 10 + 2
    assert _remembered(mgr) == {("bob", ""): 1_000}


async def test_one_sender_keeps_at_most_three_entries_per_recipient(harness):
    """일반 1:1 하나 · 두 사람 사이의 비밀 방 둘 — 보낸 사람 한 명의 몫은 그 셋이 끝이다."""
    mgr = harness.manager
    await _send_cursor(mgr, 100)
    await _send_cursor(mgr, 200, lmid=_SD_MINE, room_id=_SD_MINE)
    await _send_cursor(mgr, 300, lmid=_SD_THEIRS)
    await _send_cursor(mgr, 400, room_id=_SD_FOREIGN)
    await _send_cursor(mgr, 500, room_id="junk")

    assert _remembered(mgr) == {("bob", ""): 100, ("bob", _SD_MINE): 200, ("bob", _SD_THEIRS): 300}


# ---------------------------------------------------------------------------
# 전체 쓸어 내기
# ---------------------------------------------------------------------------


async def test_expired_buckets_of_recipients_who_never_return_are_swept(harness, monkeypatch):
    mgr = harness.manager
    _at(monkeypatch, _T0)
    # 받는 사람 둘 — alice(다시 안 들어온다) · bob(새 커서를 계속 받는다).
    await _send_cursor(mgr, 1_000)
    await _send_cursor(mgr, 2_000, sender="alice", to="bob")
    assert set(mgr.peer_read_cursors) == {"alice", "bob"}

    # 한 시간 안에는 다시 쓸지 않는다(수명이 지났어도 그 받는 사람 몫은 그대로).
    _at(monkeypatch, _T0 + PEER_READ_CURSOR_TTL + timedelta(seconds=1))
    mgr.peer_read_cursors_swept_at = _T0 + PEER_READ_CURSOR_TTL
    await _send_cursor(mgr, 3_000, sender="alice", to="bob")
    assert "alice" in mgr.peer_read_cursors

    # 한 시간이 지나면 쓸어 낸다 — alice 몫은 통째로 사라지고, bob 몫은 새 값만 남는다.
    later = _T0 + PEER_READ_CURSOR_TTL + PEER_READ_CURSOR_SWEEP_EVERY
    _at(monkeypatch, later)
    await _send_cursor(mgr, 4_000, sender="alice", to="bob")
    assert "alice" not in mgr.peer_read_cursors
    assert _remembered(mgr, "bob") == {("alice", ""): 4_000}
    assert mgr.peer_read_cursors_swept_at == later


async def test_sweep_runs_when_the_clock_went_backwards(harness, monkeypatch):
    mgr = harness.manager
    _at(monkeypatch, _T0)
    await _send_cursor(mgr, 1_000)
    mgr.peer_read_cursors_swept_at = _T0 + timedelta(days=30)

    _at(monkeypatch, _T0 + PEER_READ_CURSOR_TTL + timedelta(seconds=1))
    await _send_cursor(mgr, 2_000, sender="alice", to="bob")

    assert "alice" not in mgr.peer_read_cursors
    assert mgr.peer_read_cursors_swept_at == _T0 + PEER_READ_CURSOR_TTL + timedelta(seconds=1)


# ---------------------------------------------------------------------------
# 재생 게이트 — 라이브 게이트와 같은 판정
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("alice_private", "secret", "expected"),
    [
        # 일반 · alice 공개 — 자기 자신 · 차단(heidi)만 빼고 다 통과(없는 사람 ghost 도 — 라이브의
        # 보내는 사람은 언제나 로그인한 사람이라 실제로는 오지 않는다).
        (
            False,
            False,
            {"bob", "carol", "mallory", "dave", "erin", "frank", "grace", "ghost"},
        ),
        # 일반 · alice 비공개 — alice 가 추가한 사람(bob · dave · frank) 또는 같은 방(carol · erin).
        (True, False, {"bob", "carol", "dave", "erin", "frank"}),
        # 비밀 — 친구(bob · frank) 또는 같은 방(carol · erin). 공개 · 비공개와 상관없다.
        (False, True, {"bob", "carol", "erin", "frank"}),
        (True, True, {"bob", "carol", "erin", "frank"}),
    ],
)
async def test_replay_gate_matches_the_live_gate_for_every_kind_of_relation(
    harness, alice_private, secret, expected
):
    """한 번에 묻는 재생 게이트가 라이브 게이트(`_peer_signal_relation_ok`)와 같은 답을 낸다."""
    mgr = harness.manager
    async with harness.sessionmaker() as s:
        s.add_all(
            [
                models.User(username=u, password="x", nickname=u)
                for u in ("dave", "erin", "frank", "grace")
            ]
        )
        await s.flush()
        s.add_all(
            [
                # dave: alice 만 dave 를 따른다 · 방 없음.
                models.Follow(follower_username="alice", followee_username="dave"),
                # erin: erin 만 alice 를 따른다 · 그룹 멤버 → 방 공유로 통과.
                models.Follow(follower_username="erin", followee_username="alice"),
                models.RoomMember(room_id=_GROUP, username="erin"),
                # frank: 양방향 follow 이면서 그룹 멤버 → 통과.
                models.Follow(follower_username="alice", followee_username="frank"),
                models.Follow(follower_username="frank", followee_username="alice"),
                models.RoomMember(room_id=_GROUP, username="frank"),
                # grace: 자기만의 방에 혼자.
                models.Room(id="g_" + "d" * 64, name="solo", conversation_type="group"),
                # heidi: 양방향 follow · 그룹 멤버지만 alice 가 차단했다 → 어떤 규칙이든 막힘.
                models.User(username="heidi", password="x", nickname="heidi"),
            ]
        )
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id="g_" + "d" * 64, username="grace"),
                models.Follow(follower_username="alice", followee_username="heidi"),
                models.Follow(follower_username="heidi", followee_username="alice"),
                models.RoomMember(room_id=_GROUP, username="heidi"),
                models.UserBlock(blocker_username="alice", blocked_username="heidi"),
            ]
        )
        await s.commit()
    await _set_private(harness.sessionmaker, "alice", alice_private)

    # 라이브는 신호로 규칙을 고른다 — 비밀이면 비밀 전용 타입으로 묻는다.
    signal_type = "secret_conversation_started" if secret else None
    senders = {
        "bob",
        "carol",
        "mallory",
        "dave",
        "erin",
        "frank",
        "grace",
        "heidi",
        "alice",
        "ghost",
    }
    async with database.AsyncSessionLocal() as db:
        batch = await mgr._peer_signal_related_senders(db, senders, "alice", secret=secret)
        one_by_one = {
            s
            for s in senders
            if await mgr._peer_signal_relation_ok(db, s, "alice", signal_type=signal_type)
        }
        empty = await mgr._peer_signal_related_senders(db, set(), "alice", secret=secret)

    assert batch == one_by_one == expected
    assert empty == set()
