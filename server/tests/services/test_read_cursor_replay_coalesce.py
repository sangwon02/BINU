"""재접속 재생에서 **이미 대신된 읽음 커서**를 다시 보내지 않는지 (2026-10-23).

왜: 단톡 읽음 커서(`read_cursor`)는 방 축 신호라 받는 사람마다 OutboundMessage 행이
생기고, WS push 는 `delivered_at` 을 찍지 않으며, 단톡 스레드는 확정 배달(`GET /pending`)을
쓰지 않는다. 그래서 30일 동안 쌓인 커서가 `/ws` 재접속마다 전부 다시 재생됐다 — 10/22
실측 1~2만 건, 같은 행이 네 번의 재접속에 똑같이 다시 왔다.

받는 앱은 사람별 커서를 큰 값으로만 올리므로, 같은 방 · 같은 보낸 사람의 커서는 뒤에 온
값이 같거나 크면 앞의 것을 대신한다(앞의 것이 `req` 를 달았으면 뒤의 것도 달았을 때만).
여기서는 (1) 그 판정이 정확한지, (2) 재생이 대신된 행을 보내지 않고 큐에서도 걷어
내는지, (3) 커서가 아닌 신호 · 본문 메시지는 그대로인지를 고정한다.
"""

import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager
from binu_server.services import messaging as messaging_module
from binu_server.services.messaging import superseded_read_cursor_ids

_GROUP = "g_cursor01"
_OTHER_GROUP = "g_cursor02"


# ---------------------------------------------------------------------------
# 판정 (DB 없음)
# ---------------------------------------------------------------------------


class _Row:
    """`superseded_read_cursor_ids` 가 보는 최소 필드만 가진 가짜 큐 행."""

    def __init__(
        self,
        id_,
        payload,
        *,
        sender="bob",
        room_id=_GROUP,
        signal_type="read_cursor",
        kind="signal",
        recipient="alice",
    ):
        self.id = id_
        self.kind = kind
        self.signal_type = signal_type
        self.room_id = room_id
        self.sender = sender
        self.recipient = recipient
        self.payload_json = payload if isinstance(payload, str) else json.dumps(payload)


def _cursor(id_, up_to, **kw):
    req = kw.pop("req", None)
    payload = {"local_message_id": kw.get("room_id", _GROUP), "up_to_ts": up_to}
    if req is not None:
        payload["req"] = req
    return _Row(id_, payload, **kw)


def test_only_the_latest_cursor_per_sender_survives():
    rows = [_cursor(i, 1000 + i) for i in range(1, 51)]
    assert superseded_read_cursor_ids(rows) == set(range(1, 50))


def test_equal_value_is_superseded_too():
    # 재접속마다 같은 값을 다시 쏜다(ws_open 재동기화) — 앞의 것은 남길 이유가 없다.
    rows = [_cursor(1, 500), _cursor(2, 500)]
    assert superseded_read_cursor_ids(rows) == {1}


def test_a_later_lower_value_does_not_replace_a_higher_one():
    # 받는 앱은 큰 값으로만 올린다 — 큰 값을 지우면 안읽음 숫자가 되살아난다.
    rows = [_cursor(1, 900), _cursor(2, 300)]
    assert superseded_read_cursor_ids(rows) == set()


def test_request_flag_is_kept_until_a_later_request_covers_it():
    # req:1 은 "네 커서도 알려 줘" — 받는 앱이 자기 커서를 되쏘게 하는 별도 효과다.
    rows = [_cursor(1, 100, req=1), _cursor(2, 200), _cursor(3, 300)]
    assert superseded_read_cursor_ids(rows) == {2}

    rows = [_cursor(1, 100, req=1), _cursor(2, 200), _cursor(3, 300, req=1)]
    assert superseded_read_cursor_ids(rows) == {1, 2}


def test_unknown_request_values_are_treated_as_requests():
    rows = [_cursor(1, 100, req="1"), _cursor(2, 200)]
    assert superseded_read_cursor_ids(rows) == set()
    rows = [_cursor(1, 100, req=0), _cursor(2, 200)]
    assert superseded_read_cursor_ids(rows) == {1}


def test_senders_rooms_and_recipients_are_independent():
    rows = [
        _cursor(1, 100, sender="bob"),
        _cursor(2, 100, sender="carol"),
        _cursor(3, 100, sender="bob", room_id=_OTHER_GROUP),
        _cursor(4, 100, sender="bob", recipient="dave"),
    ]
    assert superseded_read_cursor_ids(rows) == set()


def test_other_signals_and_messages_are_never_touched():
    rows = [
        _Row(1, {"local_message_id": "m1", "event_id": "e1"}, signal_type="room_leave"),
        _Row(2, {"local_message_id": "m1", "event_id": "e1"}, signal_type="room_leave"),
        _Row(3, {"ciphertext_body": "CT", "up_to_ts": 1}, kind="message", signal_type=None),
        _Row(4, {"ciphertext_body": "CT", "up_to_ts": 2}, kind="message", signal_type=None),
        _Row(5, {"local_message_id": "x", "up_to_ts": 1}, signal_type="group_kauthor_request"),
        _Row(6, {"local_message_id": "x", "up_to_ts": 2}, signal_type="group_kauthor_request"),
    ]
    assert superseded_read_cursor_ids(rows) == set()


def test_unreadable_cursor_rows_are_left_alone():
    rows = [
        _Row(1, "not json"),
        _Row(2, {"local_message_id": _GROUP}),
        _Row(3, {"local_message_id": _GROUP, "up_to_ts": "1000"}),
        _Row(4, {"local_message_id": _GROUP, "up_to_ts": True}),
        _Row(5, "[1, 2]"),
        _cursor(6, 5000),
    ]
    assert superseded_read_cursor_ids(rows) == set()


def test_huge_integer_cursor_is_unreadable_not_a_crash():
    # 309자리 이상의 정수는 float 로 바꿀 때 OverflowError — 방 멤버 누구나 넣을 수 있는 값이라
    # 여기서 새면 받는 사람의 /ws 접속이 매번 죽는다. 못 읽는 행으로 치고 다른 행은 그대로 판정한다.
    rows = [
        _Row(1, f'{{"local_message_id": "{_GROUP}", "up_to_ts": {"9" * 400}}}'),
        _cursor(2, 1000),
        _cursor(3, 2000),
    ]
    assert superseded_read_cursor_ids(rows) == {2}


# ---------------------------------------------------------------------------
# 재접속 재생 (sqlite)
# ---------------------------------------------------------------------------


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
                models.User(username="alice", password="x", nickname="Alice"),
                models.User(username="bob", password="x", nickname="Bob"),
                models.User(username="carol", password="x", nickname="Carol"),
            ]
        )
        s.add(models.Room(id=_GROUP, name="group", conversation_type="group"))
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id=_GROUP, username="alice"),
                models.RoomMember(room_id=_GROUP, username="bob"),
                models.RoomMember(room_id=_GROUP, username="carol"),
            ]
        )
        await s.commit()

    try:
        yield SimpleNamespace(manager=ConnectionManager(), sessionmaker=sessionmaker)
    finally:
        await engine.dispose()


_T0 = datetime(2026, 10, 22, 23, 0, tzinfo=timezone.utc)
_FAR = datetime(2099, 1, 1, tzinfo=timezone.utc)


def _queued(i, *, sender, kind="signal", signal_type="read_cursor", payload):
    return models.OutboundMessage(
        room_id=_GROUP,
        local_id=f"lid-{i}",
        sender=sender,
        recipient="alice",
        kind=kind,
        signal_type=signal_type if kind == "signal" else None,
        payload_json=json.dumps(payload),
        created_at=_T0 + timedelta(seconds=i),
        expires_at=_FAR,
    )


async def _remaining_local_ids(sessionmaker) -> list[str]:
    async with sessionmaker() as s:
        rows = (
            (await s.execute(select(models.OutboundMessage).order_by(models.OutboundMessage.id)))
            .scalars()
            .all()
        )
        return [r.local_id for r in rows]


def _cursor_events(ws):
    return [
        e for e in ws.sent if e.get("type") == "signal" and e.get("signal_type") == "read_cursor"
    ]


async def test_reconnect_replays_only_the_latest_cursor_and_drops_the_rest(harness):
    async with harness.sessionmaker() as s:
        rows = []
        i = 0
        # bob 의 커서 40장 — 첫 장만 "네 것도 알려 줘" 를 달았다(방 진입 · 재접속 재동기화).
        for n in range(40):
            i += 1
            payload = {"local_message_id": _GROUP, "up_to_ts": 1000 + n}
            if n == 0:
                payload["req"] = 1
            rows.append(_queued(i, sender="bob", payload=payload))
        # carol 의 커서 5장.
        for n in range(5):
            i += 1
            rows.append(
                _queued(
                    i, sender="carol", payload={"local_message_id": _GROUP, "up_to_ts": 2000 + n}
                )
            )
        # 커서가 아닌 신호와 본문 메시지 — 그대로 재생돼야 한다.
        i += 1
        rows.append(
            _queued(
                i,
                sender="carol",
                signal_type="room_leave",
                payload={"local_message_id": _GROUP, "event_id": "leave-1"},
            )
        )
        i += 1
        rows.append(
            _queued(
                i,
                sender="bob",
                kind="message",
                payload={"ciphertext_body": "CT", "body_nonce": "N"},
            )
        )
        s.add_all(rows)
        await s.commit()

    ws = FakeWebSocket()
    await harness.manager.accept("alice", ws)
    await harness.manager.flush_offline("alice")

    cursors = _cursor_events(ws)
    # bob: req 를 단 첫 장 + 마지막 값 · carol: 마지막 값 — 45장이 아니라 3장.
    assert [(c["sender"], c["up_to_ts"], c.get("req")) for c in cursors] == [
        ("bob", 1000, 1),
        ("bob", 1039, None),
        ("carol", 2004, None),
    ]
    assert [e["signal_type"] for e in ws.sent if e.get("type") == "signal"].count("room_leave") == 1
    assert [e["local_id"] for e in ws.sent if e.get("type") == "message"] == ["lid-47"]

    # 대신된 행은 큐에서도 사라진다 — 남는 것은 재생한 것과 같다.
    assert await _remaining_local_ids(harness.sessionmaker) == [
        "lid-1",
        "lid-40",
        "lid-45",
        "lid-46",
        "lid-47",
    ]

    # 다음 재접속도 같은 것만 — 아무것도 더 잃지 않는다.
    ws2 = FakeWebSocket()
    await harness.manager.accept("alice", ws2)
    await harness.manager.flush_offline("alice")
    assert [(c["sender"], c["up_to_ts"]) for c in _cursor_events(ws2)] == [
        ("bob", 1000),
        ("bob", 1039),
        ("carol", 2004),
    ]
    assert len(await _remaining_local_ids(harness.sessionmaker)) == 5


async def test_cursors_queued_while_offline_collapse_to_one_on_reconnect(harness):
    """실제 발신 경로(`_queue_signal_for_room`)로 쌓인 커서도 같다."""
    mgr = harness.manager
    for up_to in (100, 200, 300):
        await mgr._queue_signal_for_room(_GROUP, "bob", "read_cursor", _GROUP, {"up_to_ts": up_to})

    ws = FakeWebSocket()
    await mgr.accept("alice", ws)
    await mgr.flush_offline("alice")

    assert [(c["sender"], c["up_to_ts"]) for c in _cursor_events(ws)] == [("bob", 300)]
    async with harness.sessionmaker() as s:
        alice_rows = (
            (
                await s.execute(
                    select(models.OutboundMessage).where(
                        models.OutboundMessage.recipient == "alice"
                    )
                )
            )
            .scalars()
            .all()
        )
    assert [json.loads(r.payload_json)["up_to_ts"] for r in alice_rows] == [300]
    # 다른 수신자(carol)의 몫은 alice 의 재접속과 무관하다.
    assert len(await _remaining_local_ids(harness.sessionmaker)) == 1 + 3


async def test_merge_failure_falls_back_to_full_replay(harness, monkeypatch):
    """걸러 내기는 덤이다 — 뜻밖의 오류가 나도 /ws 접속은 살아 있고 예전처럼 전부 재생한다."""
    async with harness.sessionmaker() as s:
        s.add_all(
            [
                _queued(i, sender="bob", payload={"local_message_id": _GROUP, "up_to_ts": 100 * i})
                for i in range(1, 4)
            ]
        )
        await s.commit()

    def boom(_rows):
        raise RuntimeError("unexpected")

    monkeypatch.setattr(messaging_module, "superseded_read_cursor_ids", boom)
    ws = FakeWebSocket()
    await harness.manager.accept("alice", ws)
    await harness.manager.flush_offline("alice")

    assert [c["up_to_ts"] for c in _cursor_events(ws)] == [100, 200, 300]
    assert len(await _remaining_local_ids(harness.sessionmaker)) == 3
