"""특성화 테스트: ConnectionManager 의 conversation-policy / room-member 메서드 (add-only 안전망).

왜: 이후 이 메서드들을 모놀리스에서 PolicyMixin 으로 추출할 때 동작이 바뀌지 않았음
을 보장하는 안전망. 현재 동작을 "있는 그대로" 박제한다.

대상:
  - _assert_room_member          — 비멤버 403, 멤버 통과
  - get_conversation_policy      — 멤버십 검사, 기본값 자동 생성, round-trip
  - save_conversation_policy     — 멤버십 검사, 저장·갱신, disappearing 연동

핀한 "놀라운" 동작 (특성화, 수정 아님):
  * get_conversation_policy 는 policy 행이 없으면 자동으로 기본값 행을 생성·커밋한다
    (ensure_room_policy). 비어 있는 방도 최초 GET 만으로 policy 행이 생긴다.
  * save_conversation_policy 는 disappearing_enabled=False 일 때
    default_disappear_after_sec 를 강제로 None 으로 덮는다(normalize_policy_payload).

P2-CD Step 2 (2026-08-03) · SecretConversationKey 관련 테스트는 폐기됐다 —
`get_secret_conversation_key` / `save_secret_conversation_key` 메서드 자체가 없다.

격리: in-memory sqlite + 세션메이커 몽키패치. 파일 self-contained.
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
from binu_server.schemas import ConversationPolicyPayload

# ---------------------------------------------------------------------------
# harness fixture
# ---------------------------------------------------------------------------


@pytest_asyncio.fixture
async def harness(monkeypatch):
    """in-memory sqlite + 세션메이커 몽키패치 + 기본 시드.

    시드: 사용자 alice/bob/carol. alice·bob 은 r_normal (그룹) 방 멤버.
    carol 은 어느 방에도 속하지 않은 비멤버.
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
            ]
        )
        s.add(models.Room(id="r_normal", name="normal-room", conversation_type="group"))
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id="r_normal", username="alice"),
                models.RoomMember(room_id="r_normal", username="bob"),
            ]
        )
        await s.commit()

    manager = ConnectionManager()
    try:
        yield SimpleNamespace(manager=manager, sessionmaker=sessionmaker)
    finally:
        await engine.dispose()


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


async def _count_policy(sessionmaker, room_id):
    async with sessionmaker() as s:
        rows = (
            (
                await s.execute(
                    select(models.ConversationPolicy).where(
                        models.ConversationPolicy.room_id == room_id
                    )
                )
            )
            .scalars()
            .all()
        )
    return len(rows)


def _policy_payload(**kwargs) -> ConversationPolicyPayload:
    """Build a ConversationPolicyPayload with sensible defaults."""
    kwargs.setdefault("disappearing_enabled", False)
    kwargs.setdefault("read_receipt_enabled", True)
    return ConversationPolicyPayload(**kwargs)


# ===========================================================================
# _assert_room_member
# ===========================================================================


async def test_assert_room_member_raises_403_for_non_member(harness):
    """비멤버에 대해 HTTPException(403) 을 올린다."""
    with pytest.raises(HTTPException) as exc:
        await harness.manager.get_conversation_policy("r_normal", "carol")
    assert exc.value.status_code == 403
    assert "denied" in exc.value.detail.lower()


async def test_assert_room_member_passes_for_member(harness):
    """멤버에 대해서는 예외 없이 통과한다."""
    policy = await harness.manager.get_conversation_policy("r_normal", "alice")
    assert policy is not None


async def test_assert_room_member_raises_403_for_missing_room(harness):
    """존재하지 않는 방이면 멤버십 행이 없으므로 403 을 올린다(404 가 아님, PIN)."""
    with pytest.raises(HTTPException) as exc:
        await harness.manager.get_conversation_policy("r_ghost", "alice")
    assert exc.value.status_code == 403


# ===========================================================================
# get_conversation_policy
# ===========================================================================


async def test_get_conversation_policy_auto_creates_default_when_missing(harness):
    """policy 행이 없으면 기본값 행을 자동으로 생성·커밋한다(SURPRISING, PIN)."""
    assert await _count_policy(harness.sessionmaker, "r_normal") == 0

    policy = await harness.manager.get_conversation_policy("r_normal", "alice")

    assert await _count_policy(harness.sessionmaker, "r_normal") == 1
    assert policy.disappearing_enabled is False
    assert policy.read_receipt_enabled is True
    assert policy.tap_to_reveal_enabled is False
    assert policy.screen_lock_required is False
    assert policy.block_capture is False
    assert policy.block_download is False
    assert policy.default_disappear_after_sec is None


async def test_get_conversation_policy_idempotent(harness):
    """두 번 호출해도 policy 행이 하나만 존재한다."""
    await harness.manager.get_conversation_policy("r_normal", "alice")
    await harness.manager.get_conversation_policy("r_normal", "alice")
    assert await _count_policy(harness.sessionmaker, "r_normal") == 1


async def test_get_conversation_policy_non_member_403(harness):
    with pytest.raises(HTTPException) as exc:
        await harness.manager.get_conversation_policy("r_normal", "carol")
    assert exc.value.status_code == 403


async def test_get_conversation_policy_returns_room_id(harness):
    policy = await harness.manager.get_conversation_policy("r_normal", "alice")
    assert policy.room_id == "r_normal"


# ===========================================================================
# save_conversation_policy
# ===========================================================================


async def test_save_conversation_policy_round_trip(harness):
    """save 후 get 은 저장한 값을 돌려준다."""
    payload = _policy_payload(
        disappearing_enabled=True,
        default_disappear_after_sec=3600,
        read_receipt_enabled=False,
        tap_to_reveal_enabled=True,
        screen_lock_required=True,
        block_capture=True,
        block_download=True,
    )
    await harness.manager.save_conversation_policy("r_normal", "alice", payload)

    fetched = await harness.manager.get_conversation_policy("r_normal", "bob")
    assert fetched.disappearing_enabled is True
    assert fetched.default_disappear_after_sec == 3600
    assert fetched.read_receipt_enabled is False
    assert fetched.tap_to_reveal_enabled is True
    assert fetched.screen_lock_required is True
    assert fetched.block_capture is True
    assert fetched.block_download is True


async def test_save_conversation_policy_normalizes_disappear_sec_when_disabled(harness):
    """disappearing_enabled=False 이면 default_disappear_after_sec 가 None 으로 강제된다(PIN)."""
    payload = _policy_payload(
        disappearing_enabled=False,
        default_disappear_after_sec=300,
    )
    policy = await harness.manager.save_conversation_policy("r_normal", "alice", payload)
    assert policy.default_disappear_after_sec is None


async def test_save_conversation_policy_sets_updated_at(harness):
    payload = _policy_payload()
    policy = await harness.manager.save_conversation_policy("r_normal", "alice", payload)
    assert policy.updated_at is not None


async def test_save_conversation_policy_non_member_403(harness):
    with pytest.raises(HTTPException) as exc:
        await harness.manager.save_conversation_policy("r_normal", "carol", _policy_payload())
    assert exc.value.status_code == 403


async def test_save_conversation_policy_upserts_existing(harness):
    """이미 policy 행이 있어도 upsert(갱신)한다."""
    await harness.manager.save_conversation_policy(
        "r_normal", "alice", _policy_payload(read_receipt_enabled=True)
    )
    await harness.manager.save_conversation_policy(
        "r_normal", "alice", _policy_payload(read_receipt_enabled=False)
    )
    assert await _count_policy(harness.sessionmaker, "r_normal") == 1
    policy = await harness.manager.get_conversation_policy("r_normal", "alice")
    assert policy.read_receipt_enabled is False


async def test_save_conversation_policy_returns_policy_object(harness):
    result = await harness.manager.save_conversation_policy("r_normal", "alice", _policy_payload())
    assert isinstance(result, models.ConversationPolicy)
    assert result.room_id == "r_normal"
