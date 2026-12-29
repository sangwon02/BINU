"""특성화 테스트: ConnectionManager 의 rooms(방) DB 메서드 (add-only 안전망).

왜: 이후 이 메서드들을 모놀리스에서 RoomsMixin/서비스 계층으로 추출할 때 동작이
바뀌지 않았음을 보장하는 안전망. 현재 동작을 "있는 그대로" 박제한다 — 버그처럼
보여도 고치지 않고 핀한다(특성화 테스트의 원칙).

격리: 모놀리스는 import 시 database.py 가 Postgres 엔진을 만들고, 대상 메서드는
`get_db()`(→ database.AsyncSessionLocal) 와 serverPostgres.AsyncSessionLocal 을
통해 세션을 연다. 따라서 자체 in-memory sqlite 엔진을 만들고 ORM 메타데이터로
create_all 한 뒤, 두 세션메이커를 모두 몽키패치한다.

FK CASCADE: leave_room_by_id 는 ORM 이 아닌 Core `delete(Room)` 을 쓰므로 ON
DELETE CASCADE 가 DB 레벨에서 실행돼야 한다. sqlite 는 기본적으로 FK 를 강제하지
않으므로 `PRAGMA foreign_keys=ON` 을 연결마다 켠다 — 이렇게 해야 Postgres 프로덕션의
cascade 의미와 충실히 일치한다.

P2-CD Step 2 (2026-08-03) · blast_secret_room 관련 테스트는 폐기됐다 —
SecretConversationKey 테이블 · blast_secret_room 메서드 자체가 서버에서 제거됐다.

이 파일은 self-contained: 픽스처를 conftest 가 아닌 여기 안에 둔다(같은 디렉터리에
다른 작업자가 conftest 를 둘 수 있어 충돌을 피한다).
"""

from types import SimpleNamespace

import pytest_asyncio
from sqlalchemy import event, func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager


@pytest_asyncio.fixture
async def harness(monkeypatch):
    """in-memory sqlite(FK on) + 세션메이커 몽키패치 + 기본 시드(users)."""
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
                models.User(username="alice", password="x", nickname="Alice"),
                models.User(username="bob", password="x", nickname="Bob"),
                models.User(username="carol", password="x", nickname="Carol"),
            ]
        )
        await s.commit()

    manager = ConnectionManager()
    try:
        yield SimpleNamespace(manager=manager, sessionmaker=sessionmaker)
    finally:
        await engine.dispose()


# --------------------------------------------------------------------------- #
# helpers
# --------------------------------------------------------------------------- #


async def _count(sessionmaker, model, **where):
    async with sessionmaker() as s:
        stmt = select(func.count()).select_from(model)
        for col, val in where.items():
            stmt = stmt.where(getattr(model, col) == val)
        return (await s.execute(stmt)).scalar()


async def _seed_room(sessionmaker, room_id, *, name=None, conversation_type="normal", members=()):
    async with sessionmaker() as s:
        s.add(models.Room(id=room_id, name=name or room_id, conversation_type=conversation_type))
        await s.flush()
        for username in members:
            s.add(models.RoomMember(room_id=room_id, username=username))
        await s.commit()


# --------------------------------------------------------------------------- #
# _gen_room_id
# --------------------------------------------------------------------------- #


def test_gen_room_id_shape_and_uniqueness():
    mgr = ConnectionManager()
    # Default prefix (WS scratch/legacy) remains "r_" for backward compat.
    rid = mgr._gen_room_id()
    assert rid.startswith("r_")
    # "r_" + 8 hex chars (token_hex(4)).
    assert len(rid) == 10
    body = rid[2:]
    assert len(body) == 8 and all(c in "0123456789abcdef" for c in body)
    # Practically unique across calls.
    assert len({mgr._gen_room_id() for _ in range(200)}) == 200


def test_gen_room_id_supports_group_and_secret_group_prefixes():
    """P2-B 봉인 GroupState 스키마 (`^(g|sg)_[0-9a-f]{8,62}$`) 정합."""
    mgr = ConnectionManager()
    g_rid = mgr._gen_room_id("g_")
    assert g_rid.startswith("g_")
    assert len(g_rid) == 10 and all(c in "0123456789abcdef" for c in g_rid[2:])
    sg_rid = mgr._gen_room_id("sg_")
    assert sg_rid.startswith("sg_")
    assert len(sg_rid) == 11 and all(c in "0123456789abcdef" for c in sg_rid[3:])


# --------------------------------------------------------------------------- #
# _ensure_room_by_id
# --------------------------------------------------------------------------- #


async def test_ensure_room_creates_when_missing(harness):
    room = await harness.manager._ensure_room_by_id("r_new")
    assert room.id == "r_new"
    # name defaults to the room_id when not supplied.
    assert room.name == "r_new"
    assert await _count(harness.sessionmaker, models.Room, id="r_new") == 1
    # A default conversation policy is created alongside it.
    assert await _count(harness.sessionmaker, models.ConversationPolicy, room_id="r_new") == 1


async def test_ensure_room_uses_supplied_name(harness):
    room = await harness.manager._ensure_room_by_id("r_named", name="My Room")
    assert room.name == "My Room"


async def test_ensure_room_is_idempotent_returns_existing(harness):
    await _seed_room(harness.sessionmaker, "r_exist", name="orig")
    room = await harness.manager._ensure_room_by_id("r_exist", name="ignored-when-existing")
    assert room.id == "r_exist"
    assert room.name == "orig"
    assert await _count(harness.sessionmaker, models.Room, id="r_exist") == 1


# --------------------------------------------------------------------------- #
# _find_room_id_by_name
# --------------------------------------------------------------------------- #


async def test_find_room_id_by_name_hit_and_miss(harness):
    await _seed_room(harness.sessionmaker, "r_find", name="findme")
    assert await harness.manager._find_room_id_by_name("findme") == "r_find"
    assert await harness.manager._find_room_id_by_name("nope") is None


# --------------------------------------------------------------------------- #
# _update_room_last
# --------------------------------------------------------------------------- #


async def test_update_room_last_skips_dm_kind(harness):
    await _seed_room(harness.sessionmaker, "r_dm")
    await harness.manager._update_room_last("r_dm", {"kind": "dm", "text": "hi", "from": "alice"})
    async with harness.sessionmaker() as s:
        room = (await s.execute(select(models.Room).where(models.Room.id == "r_dm"))).scalar_one()
    # dm entries are intentionally NOT recorded as the room's last message.
    assert room.last_message_text is None
    assert room.last_message_kind is None


async def test_update_room_last_writes_non_dm(harness):
    await _seed_room(harness.sessionmaker, "r_msg")
    await harness.manager._update_room_last(
        "r_msg",
        {"kind": "msg", "text": "hello", "from": "alice", "ts": "2026-01-02T03:04:05+00:00"},
    )
    async with harness.sessionmaker() as s:
        room = (await s.execute(select(models.Room).where(models.Room.id == "r_msg"))).scalar_one()
    assert room.last_message_text == "hello"
    assert room.last_message_from == "alice"
    assert room.last_message_kind == "msg"
    assert room.last_message_ts is not None


async def test_update_room_last_noop_when_room_missing(harness):
    # No row to update -> silently does nothing (no exception).
    await harness.manager._update_room_last(
        "r_ghost", {"kind": "msg", "text": "x", "from": "alice"}
    )
    assert await _count(harness.sessionmaker, models.Room, id="r_ghost") == 0


# --------------------------------------------------------------------------- #
# create_room
# --------------------------------------------------------------------------- #


async def test_create_room_returns_shape_and_persists(harness):
    result = await harness.manager.create_room("Team Chat", "alice")
    assert set(result) == {"id", "name", "created_at"}
    assert result["name"] == "Team Chat"
    assert result["id"].startswith("r_")

    async with harness.sessionmaker() as s:
        room = (
            await s.execute(select(models.Room).where(models.Room.id == result["id"]))
        ).scalar_one()
    # P2-CD Step 1 이후 · WS create_room 은 그룹만 만든다 (1:1 normal 은 폐기).
    assert room.conversation_type == "group"
    # policy seeded
    assert await _count(harness.sessionmaker, models.ConversationPolicy, room_id=result["id"]) == 1
    # a system chat log announcing creation is appended
    assert (
        await _count(harness.sessionmaker, models.ChatLog, room_id=result["id"], kind="system") == 1
    )


async def test_create_room_does_not_add_creator_as_member(harness):
    # PINNED: create_room creates the room but does NOT enroll the creator as a
    # RoomMember. Membership only happens via join_room_by_id.
    result = await harness.manager.create_room("Solo", "alice")
    assert await _count(harness.sessionmaker, models.RoomMember, room_id=result["id"]) == 0
    assert await harness.manager.rooms_summary("alice") == []


# --------------------------------------------------------------------------- #
# join_room_by_id
# --------------------------------------------------------------------------- #


async def test_join_room_by_id_new_member_returns_true(harness):
    await _seed_room(harness.sessionmaker, "r_join")
    assert await harness.manager.join_room_by_id("r_join", "alice") is True
    assert (
        await _count(harness.sessionmaker, models.RoomMember, room_id="r_join", username="alice")
        == 1
    )
    # joining a non-existent room id auto-creates it via _ensure_room_by_id.
    assert await harness.manager.join_room_by_id("r_auto", "bob") is True
    assert await _count(harness.sessionmaker, models.Room, id="r_auto") == 1


async def test_join_room_by_id_duplicate_returns_false(harness):
    await _seed_room(harness.sessionmaker, "r_dup", members=["alice"])
    assert await harness.manager.join_room_by_id("r_dup", "alice") is False
    # still exactly one membership row.
    assert (
        await _count(harness.sessionmaker, models.RoomMember, room_id="r_dup", username="alice")
        == 1
    )


# --------------------------------------------------------------------------- #
# join_or_create_by_name
# --------------------------------------------------------------------------- #


async def test_join_or_create_by_name_creates_then_joins(harness):
    rid = await harness.manager.join_or_create_by_name("brand-new", "alice")
    assert rid.startswith("r_")
    assert await harness.manager._find_room_id_by_name("brand-new") == rid
    assert await _count(harness.sessionmaker, models.RoomMember, room_id=rid, username="alice") == 1


async def test_join_or_create_by_name_joins_existing(harness):
    await _seed_room(harness.sessionmaker, "r_named", name="existing")
    rid = await harness.manager.join_or_create_by_name("existing", "bob")
    assert rid == "r_named"
    assert (
        await _count(harness.sessionmaker, models.RoomMember, room_id="r_named", username="bob")
        == 1
    )


# --------------------------------------------------------------------------- #
# rooms_summary  /  rooms_of
# --------------------------------------------------------------------------- #


async def test_rooms_summary_includes_members_and_last(harness):
    await _seed_room(harness.sessionmaker, "r_sum", name="Summary", members=["alice", "bob"])
    await harness.manager._update_room_last(
        "r_sum", {"kind": "msg", "text": "yo", "from": "bob", "ts": "2026-03-01T00:00:00+00:00"}
    )
    summary = await harness.manager.rooms_summary("alice")
    assert len(summary) == 1
    item = summary[0]
    assert item["id"] == "r_sum"
    assert item["name"] == "Summary"
    assert item["conversation_type"] == "normal"
    assert item["member_count"] == 2
    assert {m["username"] for m in item["members"]} == {"alice", "bob"}
    assert item["last"]["text"] == "yo"
    assert item["last"]["from"] == "bob"


async def test_rooms_summary_last_is_none_without_message(harness):
    await _seed_room(harness.sessionmaker, "r_quiet", members=["alice"])
    summary = await harness.manager.rooms_summary("alice")
    assert summary[0]["last"] is None


async def test_rooms_summary_only_member_rooms(harness):
    await _seed_room(harness.sessionmaker, "r_mine", members=["alice"])
    await _seed_room(harness.sessionmaker, "r_theirs", members=["bob"])
    summary = await harness.manager.rooms_summary("alice")
    assert [item["id"] for item in summary] == ["r_mine"]


async def test_rooms_summary_orders_by_last_message_then_created(harness):
    await _seed_room(harness.sessionmaker, "r_old", members=["alice"])
    await _seed_room(harness.sessionmaker, "r_recent", members=["alice"])
    await harness.manager._update_room_last(
        "r_old", {"kind": "msg", "text": "old", "from": "alice", "ts": "2026-01-01T00:00:00+00:00"}
    )
    await harness.manager._update_room_last(
        "r_recent",
        {"kind": "msg", "text": "new", "from": "alice", "ts": "2026-12-31T00:00:00+00:00"},
    )
    summary = await harness.manager.rooms_summary("alice")
    assert [item["id"] for item in summary] == ["r_recent", "r_old"]


async def test_rooms_of_returns_member_room_ids(harness):
    await _seed_room(harness.sessionmaker, "r_a", members=["alice"])
    await _seed_room(harness.sessionmaker, "r_b", members=["alice"])
    await _seed_room(harness.sessionmaker, "r_c", members=["bob"])
    assert sorted(await harness.manager.rooms_of("alice")) == ["r_a", "r_b"]
    assert await harness.manager.rooms_of("carol") == []


# --------------------------------------------------------------------------- #
# leave_room_by_id
# --------------------------------------------------------------------------- #


async def test_leave_normal_room_removes_membership(harness):
    await _seed_room(harness.sessionmaker, "r_leave", members=["alice", "bob"])
    await harness.manager.leave_room_by_id("r_leave", "alice")
    assert (
        await _count(harness.sessionmaker, models.RoomMember, room_id="r_leave", username="alice")
        == 0
    )
    # room and other members untouched.
    assert await _count(harness.sessionmaker, models.Room, id="r_leave") == 1
    assert (
        await _count(harness.sessionmaker, models.RoomMember, room_id="r_leave", username="bob")
        == 1
    )
    # a "left the room" system log is appended.
    assert await _count(harness.sessionmaker, models.ChatLog, room_id="r_leave", kind="system") == 1


async def test_leave_room_drops_when_last_member_leaves(harness):
    # 참여자가 모두 나가면 Room 자체가 CASCADE 로 사라진다 · 판단 기준은
    # RoomMember count == 0. 그룹 방으로 검증한다 (1:1 은 P2-CD 로 폐기됨).
    await _seed_room(harness.sessionmaker, "r_sec2", members=["alice", "bob"])
    await harness.manager.leave_room_by_id("r_sec2", "alice")
    await harness.manager.leave_room_by_id("r_sec2", "bob")
    assert await _count(harness.sessionmaker, models.Room, id="r_sec2") == 0
    assert await _count(harness.sessionmaker, models.RoomMember, room_id="r_sec2") == 0
