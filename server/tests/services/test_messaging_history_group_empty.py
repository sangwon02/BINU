"""P2-A · normal group 히스토리는 항상 빈 배열.

group 방은 SKDM 릴레이로 전환됐으므로 서버는 텍스트를 저장하지 않는다.
과거 남아 있는 옛 ChatLog 레코드가 있어도 히스토리 API 는 group 방에 대해
빈 배열을 반환한다 — 옛 평문 잔재가 UI 에 노출되는 걸 원천 차단.

대상:
  * get_history          (내부 서비스 · WS 히스토리 이벤트 소스)
  * get_conversation_messages (라우터 `GET /conversations/{id}/messages`)
"""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager

_NORMAL = "r_normal_p2a_hist"
_GROUP = "r_group_p2a_hist"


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

    now = datetime(2026, 8, 2, 12, 0, 0, tzinfo=timezone.utc)
    async with sessionmaker() as s:
        s.add_all(
            [
                models.User(username="alice", password="x", nickname="Alice"),
                models.User(username="bob", password="x", nickname="Bob"),
            ]
        )
        s.add_all(
            [
                models.Room(id=_NORMAL, name="n", conversation_type="normal"),
                models.Room(id=_GROUP, name="g", conversation_type="group"),
            ]
        )
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id=_NORMAL, username="alice"),
                models.RoomMember(room_id=_NORMAL, username="bob"),
                models.RoomMember(room_id=_GROUP, username="alice"),
                models.RoomMember(room_id=_GROUP, username="bob"),
            ]
        )
        # 옛 잔재: P2-A 이전에 남은 group ChatLog. 서버가 강제로 숨겨야 한다.
        s.add_all(
            [
                models.ChatLog(
                    room_id=_GROUP,
                    from_user="alice",
                    from_nickname="Alice",
                    text="legacy plaintext #1",
                    kind="msg",
                    ts=now - timedelta(minutes=2),
                ),
                models.ChatLog(
                    room_id=_GROUP,
                    from_user="bob",
                    from_nickname="Bob",
                    text="legacy plaintext #2",
                    kind="msg",
                    ts=now - timedelta(minutes=1),
                ),
                # 회귀 방지: normal 1:1 은 있어도 되지만 group 만 강제 빈 배열.
                models.ChatLog(
                    room_id=_NORMAL,
                    from_user="alice",
                    from_nickname="Alice",
                    text="normal legacy",
                    kind="msg",
                    ts=now,
                ),
            ]
        )
        await s.commit()

    manager = ConnectionManager()
    try:
        yield SimpleNamespace(manager=manager, sessionmaker=sessionmaker)
    finally:
        await engine.dispose()


async def test_get_history_group_hides_text_even_with_legacy_rows(harness):
    # get_history 는 group 방의 옛 텍스트 ChatLog 를 걸러 낸다 (P2-A · SKDM 릴레이).
    # 여기 seed 는 텍스트뿐이라 결과는 빈 배열 — 미디어 row 는 별도 계약으로 유지.
    result = await harness.manager.get_history(_GROUP, limit=100)
    assert result == []


async def test_get_conversation_messages_group_hides_text(harness):
    # GET /conversations/{id}/messages 도 group 텍스트를 걸러 낸다.
    result = await harness.manager.get_conversation_messages(_GROUP, "alice", limit=100)
    assert result == []


async def test_get_history_normal_also_hides_text_after_p2cd(harness):
    # P2-CD Step 1 이후 · normal 1:1 도 옛 텍스트 ChatLog 를 노출하지 않는다.
    # get_history 는 group / normal / secret 텍스트를 걸러 내는 fail-safe.
    result = await harness.manager.get_history(_NORMAL, limit=100)
    assert result == []
