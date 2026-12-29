"""`list_sent_friend_requests` — 내가 보낸 미수락 친구 요청 조회.

왜 생겼나 (2026-08-18): 친구 요청을 보내고 나면 앱 어디에도 흔적이 없었다. 데이터는
처음부터 있었고(Follow 행) **받은 쪽 조회 경로만** 있었다 — 사용자 제보: "친구 추가를
보내도 내가 친구 추가를 보냈다는게 UI에서는 안뜬다".

핵심 계약은 `list_friend_requests` 의 **거울상**이라는 것이다:
  - 받은 요청 = 나를 향한 Follow 중 내가 되걸지 않은 것
  - 보낸 요청 = 내가 건 Follow 중 상대가 되걸지 않은 것
그래서 수락되면(양방향 Follow) 양쪽 목록에서 동시에 빠진다.

격리: test_rooms.py 와 같은 self-contained 방식 — in-memory sqlite + 세션메이커
몽키패치. FK 를 켜 두어 Postgres 의 제약 의미와 맞춘다.
"""

from types import SimpleNamespace

import pytest
import pytest_asyncio
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager


@pytest_asyncio.fixture
async def harness(monkeypatch):
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )

    @event.listens_for(engine.sync_engine, "connect")
    def _enable_fk(dbapi_conn, _record):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA foreign_keys=ON")
        cur.close()

    sessionmaker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async with engine.begin() as conn:
        await conn.run_sync(models.Base.metadata.create_all)

    monkeypatch.setattr(database, "AsyncSessionLocal", sessionmaker)

    async with sessionmaker() as s:
        s.add_all(
            [
                models.User(
                    username="uxe99po2s1p6x", password="x", nickname="테스트A", handle="user_ab12cd"
                ),
                models.User(username="bob", password="x", nickname="Bob", handle="user_bb22bb"),
                models.User(username="carol", password="x", nickname="Carol", handle=None),
            ]
        )
        await s.commit()

    try:
        yield SimpleNamespace(manager=ConnectionManager(), sessionmaker=sessionmaker)
    finally:
        await engine.dispose()


async def _follow(sessionmaker, follower, followee):
    async with sessionmaker() as s:
        s.add(models.Follow(follower_username=follower, followee_username=followee))
        await s.commit()


@pytest.mark.asyncio
async def test_sent_request_lists_the_target_account(harness):
    """보낸 요청은 **상대**를 싣는다 — 그래야 누구에게 보냈는지 읽힌다."""
    await _follow(harness.sessionmaker, "uxe99po2s1p6x", "bob")

    sent = await harness.manager.list_sent_friend_requests("uxe99po2s1p6x")

    assert len(sent) == 1
    assert sent[0]["username"] == "bob"
    # 난수 아이디만 오면 화면에서 사람이 못 읽는다 — 핸들과 닉네임이 함께 와야 한다.
    assert sent[0]["handle"] == "user_bb22bb"
    assert sent[0]["nickname"] == "Bob"
    assert sent[0]["status"] == "pending"
    # request_id 방향은 create_friend_request 응답과 같아야 한다(follow-{나}-{상대}).
    assert sent[0]["request_id"] == "follow-uxe99po2s1p6x-bob"


@pytest.mark.asyncio
async def test_accepted_request_leaves_the_sent_list(harness):
    """상호 Follow(=수락)면 보낸 목록에서 빠진다 — 이제 친구지 대기 중이 아니다."""
    await _follow(harness.sessionmaker, "uxe99po2s1p6x", "bob")
    await _follow(harness.sessionmaker, "bob", "uxe99po2s1p6x")

    assert await harness.manager.list_sent_friend_requests("uxe99po2s1p6x") == []


@pytest.mark.asyncio
async def test_incoming_request_is_not_reported_as_sent(harness):
    """받은 요청이 보낸 목록에 섞이면 안 된다 — 방향이 이 기능의 전부다."""
    await _follow(harness.sessionmaker, "bob", "uxe99po2s1p6x")

    assert await harness.manager.list_sent_friend_requests("uxe99po2s1p6x") == []
    # 같은 데이터가 받은 쪽에서는 보여야 한다 — 거울상임을 한 번에 확인한다.
    incoming = await harness.manager.list_friend_requests("uxe99po2s1p6x")
    assert [r["username"] for r in incoming] == ["bob"]


@pytest.mark.asyncio
async def test_sent_and_incoming_are_mirror_images(harness):
    """같은 Follow 행을 양쪽에서 보면 서로의 거울이다."""
    await _follow(harness.sessionmaker, "uxe99po2s1p6x", "bob")

    sent = await harness.manager.list_sent_friend_requests("uxe99po2s1p6x")
    incoming = await harness.manager.list_friend_requests("bob")

    assert [r["username"] for r in sent] == ["bob"]
    assert [r["username"] for r in incoming] == ["uxe99po2s1p6x"]
    # 같은 요청이므로 request_id 도 같아야 한다 — 받는 쪽이 이 id 로 수락한다.
    assert sent[0]["request_id"] == incoming[0]["request_id"]


@pytest.mark.asyncio
async def test_handle_may_be_null_on_legacy_rows(harness):
    """legacy 행은 handle 이 없다 — 앱이 아이디로 떨어질 수 있게 그대로 내려준다."""
    await _follow(harness.sessionmaker, "uxe99po2s1p6x", "carol")

    sent = await harness.manager.list_sent_friend_requests("uxe99po2s1p6x")

    assert sent[0]["username"] == "carol"
    assert sent[0]["handle"] is None


@pytest.mark.asyncio
async def test_multiple_pending_requests_are_all_listed(harness):
    await _follow(harness.sessionmaker, "uxe99po2s1p6x", "bob")
    await _follow(harness.sessionmaker, "uxe99po2s1p6x", "carol")

    sent = await harness.manager.list_sent_friend_requests("uxe99po2s1p6x")

    assert {r["username"] for r in sent} == {"bob", "carol"}


@pytest.mark.asyncio
@pytest.mark.parametrize(("bob_private", "expected"), [(False, "following"), (True, "pending")])
async def test_mirror_items_carry_the_same_follow_state(harness, bob_private, expected):
    """한 방향 추가 (2026-10-27) — 같은 행을 양쪽에서 봐도 상태가 같다.

    받는 사람(bob)이 비공개면 승인 대기("pending"), 공개면 이미 추가됨("following").
    """
    async with harness.sessionmaker() as s:
        bob = await s.get(models.User, "bob")
        bob.is_private = bob_private
        await s.commit()
    await _follow(harness.sessionmaker, "uxe99po2s1p6x", "bob")

    [sent] = await harness.manager.list_sent_friend_requests("uxe99po2s1p6x")
    [incoming] = await harness.manager.list_friend_requests("bob")

    assert sent["follow_state"] == incoming["follow_state"] == expected
    assert sent["request_id"] == incoming["request_id"]
