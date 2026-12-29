"""P2-A · normal group SKDM relay 전환 회귀 테스트.

P2-A 이전에는 group 방 텍스트가 `POST /messages` 를 통해 평문으로 ChatLog 에
남았다. 이제 group 텍스트는 Sender Keys(SKDM) + Sealed Sender 로 전환됐고
`POST /messages` 는 group 텍스트를 400 으로 거부한다. 실제 전송은
`/messages/send` (Signal envelope) 로 이루어지며 서버는 봉투를 열지 않는다.

이 파일은 "그 경로가 확실히 잠겼는지" 만 좁게 검증한다:
  * group 방 · text · POST /messages → 400
  * group 방 · text · POST /messages → ChatLog INSERT 발생하지 않음
  * ciphertext_body 를 실어도 group 이면 여전히 400 (relay 1:1 우회 금지)
  * secret 방 · normal 1:1 방은 여전히 정상 동작 (회귀 방지)
"""

from types import SimpleNamespace

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager
from binu_server.schemas import SendMessagePayload

_NORMAL = "r_normal_p2a"
_GROUP = "r_group_p2a"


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
        s.add_all(
            [
                models.Room(id=_NORMAL, name="normal-1v1", conversation_type="normal"),
                models.Room(id=_GROUP, name="normal-group", conversation_type="group"),
            ]
        )
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id=_NORMAL, username="alice"),
                models.RoomMember(room_id=_NORMAL, username="bob"),
                models.RoomMember(room_id=_GROUP, username="alice"),
                models.RoomMember(room_id=_GROUP, username="bob"),
                models.RoomMember(room_id=_GROUP, username="carol"),
            ]
        )
        await s.commit()

    manager = ConnectionManager()
    try:
        yield SimpleNamespace(manager=manager, sessionmaker=sessionmaker)
    finally:
        await engine.dispose()


def _payload(**kwargs) -> SendMessagePayload:
    kwargs.setdefault("conversation_id", _GROUP)
    kwargs.setdefault("kind", "text")
    return SendMessagePayload(**kwargs)


async def _count_group_chatlogs(sessionmaker) -> int:
    async with sessionmaker() as s:
        rows = (
            (await s.execute(select(models.ChatLog).where(models.ChatLog.room_id == _GROUP)))
            .scalars()
            .all()
        )
    return len(rows)


# ---------------------------------------------------------------------------
# group text 는 400 · ChatLog 도 만들지 않는다.
# ---------------------------------------------------------------------------
async def test_group_post_messages_text_rejected_400(harness):
    with pytest.raises(HTTPException) as exc:
        await harness.manager.send_rest_message("alice", _payload(text="hello group"))
    assert exc.value.status_code == 400
    assert "signal envelope" in exc.value.detail.lower()


async def test_group_post_messages_text_no_chatlog_insert(harness):
    # 요청이 거부되므로 ChatLog INSERT 도 발생하지 않는다.
    try:
        await harness.manager.send_rest_message("alice", _payload(text="hello"))
    except HTTPException:
        pass
    assert await _count_group_chatlogs(harness.sessionmaker) == 0


async def test_group_post_messages_with_ciphertext_still_400(harness):
    # relay 1:1 은 ciphertext_body 를 실으면 통과하지만, group 은 아예 다른 경로
    # (`/messages/send`) 를 써야 하므로 ciphertext 를 실어도 400.
    with pytest.raises(HTTPException) as exc:
        await harness.manager.send_rest_message(
            "alice",
            _payload(text="", ciphertext_body="CT", body_nonce="N"),
        )
    assert exc.value.status_code == 400
    assert await _count_group_chatlogs(harness.sessionmaker) == 0


async def test_group_post_messages_empty_text_also_400(harness):
    # 공백만 있어도 group 이면 relay 400 이 empty-text 400 보다 먼저 잡는다 —
    # 어떤 경우든 group 텍스트는 `/messages` 로 들어올 수 없다.
    with pytest.raises(HTTPException) as exc:
        await harness.manager.send_rest_message("alice", _payload(text="   "))
    assert exc.value.status_code == 400
    assert await _count_group_chatlogs(harness.sessionmaker) == 0


# ---------------------------------------------------------------------------
# P2-CD Step 1 · 1:1 (normal) 은 서버 REST 에서 폐기 · 410.
# ---------------------------------------------------------------------------
async def test_normal_1v1_send_rest_message_gone_410(harness):
    # P2-CD Step 1: 1:1 (normal) 은 서버에서 사라졌으므로 send_rest_message 는 410.
    with pytest.raises(HTTPException) as exc:
        await harness.manager.send_rest_message(
            "alice",
            SendMessagePayload(
                conversation_id=_NORMAL,
                kind="text",
                ciphertext_body="CT",
                body_nonce="N",
            ),
        )
    assert exc.value.status_code == 410


async def test_normal_1v1_plaintext_also_410(harness):
    # 평문이든 ciphertext 든 · 1:1 은 그냥 410.
    with pytest.raises(HTTPException) as exc:
        await harness.manager.send_rest_message(
            "alice",
            SendMessagePayload(conversation_id=_NORMAL, kind="text", text="plaintext"),
        )
    assert exc.value.status_code == 410


# ---------------------------------------------------------------------------
# is_relay_room · P2-CD 이후 group 만 True.
# ---------------------------------------------------------------------------
async def test_is_relay_room_returns_true_for_group_only(harness):
    # P2-A: group 은 릴레이 방 · WS 평문 우회 (broadcast/dm_in_room) 잠금.
    # P2-CD Step 1: normal 1:1 은 폐기됐으므로 릴레이 판정에서도 제외.
    assert await harness.manager.is_relay_room(_GROUP) is True
    assert await harness.manager.is_relay_room(_NORMAL) is False
