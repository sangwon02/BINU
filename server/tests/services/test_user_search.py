"""`search_users` — 친구 추가 화면의 아이디 검색 (GET /users/search).

여기서 고정하는 계약:
  - 정규화: 앞뒤 공백 · 맨 앞 `@` 하나 · 대소문자를 떼고 30자로 자른다. 비면 결과 없음.
  - 정확히 같음(@핸들 · 아이디 · 닉네임)은 한 글자도 된다. 접두 · 부분 일치는 두 글자부터.
  - 자동 핸들(`user_` + 6자)은 정확히 같을 때만, 아이디는 접두로 안 찾는다.
  - 닉네임이 아이디와 같은 사람은 닉네임으로 안 찾는다(그 닉네임은 내부 아이디다).
  - LIKE 의 % · _ 는 글자 그대로다 — `user_` 가 `userx…` 를 찾으면 안 된다.
  - 순서: 정확한 핸들·아이디 → 핸들 접두 → 정확한 닉네임 → 닉네임 접두 → 닉네임 부분,
    같은 순위 안에서는 친구 > 받은 요청 > 보낸 요청 > 없음.
  - 응답에는 전화번호 · 상태메시지가 없고, 접속 상태는 친구만 진짜 값이다.

격리: test_friend_requests_sent.py 와 같은 self-contained 방식 — in-memory sqlite + 세션메이커
몽키패치. FK 를 켜 두어 Postgres 의 제약 의미와 맞춘다.
"""

from collections import OrderedDict
from types import SimpleNamespace

import pytest
import pytest_asyncio
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager
from binu_server.services import friends as friends_service
from binu_server.services.friends import claim_user_search_slot, normalize_user_search_query

ME = "me0caller0x"

# (username, nickname, handle)
USERS = [
    (ME, "나야나", "me_handle"),
    # 자동 핸들 — 정확히 같을 때만 나와야 한다.
    ("uauto000001", "김민수", "user_ab12cd"),
    # 사람이 고른 `user_…` 핸들(자동 형식 아님) — 접두로 나와야 한다.
    ("uchosen0001", "Chosen", "user_kim"),
    # `user_` 의 `_` 가 LIKE 와일드카드로 새면 걸리는 핸들.
    ("ulike000001", "Liker", "userxyz"),
    # 핸들 없는 legacy 행. 아이디 접두로는 안 나와야 한다.
    ("tester1", "Legacy", None),
    # 가입 때 닉네임을 안 넣어 닉네임 = 아이디인 사람.
    ("plainuser", "plainuser", "plain_h"),
    # 한 글자 정확 일치용.
    ("uone000001", "Ace", "a"),
    ("uone000002", "솔", "sol_one"),
    ("uone000003", "솔비", "sol_two"),
    # 순위 확인용.
    ("urank00001", "Zed", "kim"),
    ("urank00002", "Yan", "kimchi"),
    ("urank00003", "kim", "xx_three"),
    ("urank00004", "Kimberly", "xx_four"),
    ("urank00005", "Super kim", "xx_five"),
    # % 이스케이프 확인용.
    ("upct000001", "100%진심", "pct_one"),
    ("upct000002", "1000원", "pct_two"),
]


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
                    username=username,
                    password="x",
                    nickname=nickname,
                    handle=handle,
                    phone="0100000" + str(i).zfill(4),
                    bio="비밀 상태메시지",
                )
                for i, (username, nickname, handle) in enumerate(USERS)
            ]
        )
        await s.commit()

    try:
        yield SimpleNamespace(manager=ConnectionManager(), sessionmaker=sessionmaker)
    finally:
        await engine.dispose()


async def _add_users(sessionmaker, rows):
    async with sessionmaker() as s:
        s.add_all(
            [
                models.User(username=username, password="x", nickname=nickname, handle=handle)
                for username, nickname, handle in rows
            ]
        )
        await s.commit()


async def _follow(sessionmaker, follower, followee):
    async with sessionmaker() as s:
        s.add(models.Follow(follower_username=follower, followee_username=followee))
        await s.commit()


async def _handles(harness, q, limit=20):
    result = await harness.manager.search_users(ME, q, limit)
    return [item["handle"] for item in result["items"]]


# ---------------------------------------------------------------------------
# 정규화
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("  @User_AB12CD  ", "user_ab12cd"),
        ("@ kim", "kim"),
        # `@` 는 하나만 뗀다.
        ("@@kim", "@kim"),
        ("KIM", "kim"),
        ("", ""),
        ("   ", ""),
        ("@", ""),
        (None, ""),
        ("a" * 40, "a" * 30),
    ],
)
def test_normalize_user_search_query(raw, expected):
    assert normalize_user_search_query(raw) == expected


@pytest.mark.asyncio
@pytest.mark.parametrize("q", ["", "   ", "@", " @ "])
async def test_empty_query_returns_nothing(harness, q):
    assert await harness.manager.search_users(ME, q, 20) == {"items": [], "truncated": False}


@pytest.mark.asyncio
async def test_at_sign_and_case_are_ignored(harness):
    assert await _handles(harness, "@USER_AB12CD") == ["user_ab12cd"]
    assert await _handles(harness, "  @Kim  ") == await _handles(harness, "kim")


# ---------------------------------------------------------------------------
# 일치 규칙
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_like_underscore_is_literal(harness):
    """`user_` 는 `user_kim` 을 찾지만 `userxyz` 는 못 찾는다 — `_` 가 와일드카드로 새면 걸린다."""
    handles = await _handles(harness, "user_")
    assert "user_kim" in handles
    assert "userxyz" not in handles


@pytest.mark.asyncio
async def test_like_percent_is_literal(harness):
    """`0%` 는 `100%진심` 만 — `%` 가 새면 `1000원` 까지 걸린다."""
    assert await _handles(harness, "0%") == ["pct_one"]


@pytest.mark.asyncio
async def test_auto_handle_only_on_exact_match(harness):
    # 접두로는 안 나온다 — "user_" 한 번이면 자동 핸들 가입자가 전부 나오던 자리.
    for q in ["us", "user", "user_", "user_a", "user_ab12c"]:
        assert "user_ab12cd" not in await _handles(harness, q), q
    assert await _handles(harness, "user_ab12cd") == ["user_ab12cd"]


@pytest.mark.asyncio
async def test_user_prefixed_handles_outside_the_auto_shape_stay_prefix_searchable(harness):
    # 같은 11자라도 뒤 6자에 `.` · `_` 가 있으면 사람이 고른 핸들이다 — 접두로 나온다.
    await _add_users(
        harness.sessionmaker,
        [("ushape0001", "Shape A", "user_ab.c1d"), ("ushape0002", "Shape B", "user_ab_c2d")],
    )
    assert await _handles(harness, "user_ab") == ["user_ab.c1d", "user_ab_c2d"]


@pytest.mark.asyncio
async def test_username_is_never_prefix_matched(harness):
    assert await _handles(harness, "test") == []
    assert await _handles(harness, "uauto") == []
    # 정확히 같으면 찾는다 — 기존 친구 추가(정확 일치)와 같은 축이다.
    result = await harness.manager.search_users(ME, "tester1", 20)
    assert [item["username"] for item in result["items"]] == ["tester1"]


@pytest.mark.asyncio
async def test_nickname_equal_to_username_is_not_searchable_by_nickname(harness):
    assert await _handles(harness, "plainu") == []
    assert await _handles(harness, "inuse") == []


@pytest.mark.asyncio
async def test_korean_nickname_contains(harness):
    # 자동 핸들은 접두로 안 열리지만 닉네임은 그 사람이 직접 고른 이름이라 찾는다.
    assert await _handles(harness, "민수") == ["user_ab12cd"]
    assert await _handles(harness, "김민") == ["user_ab12cd"]


@pytest.mark.asyncio
async def test_single_character_matches_exactly_only(harness):
    # 핸들 "a" 는 정확히 같아서 나오고, 'a' 가 들어간 다른 핸들 · 닉네임(Ace 등)은 안 나온다.
    assert await _handles(harness, "a") == ["a"]
    # 한 글자 닉네임도 정확히 같으면 나온다 — "솔비" 는 접두라 안 나온다.
    assert await _handles(harness, "솔") == ["sol_one"]
    # 두 글자부터는 접두 · 부분 일치가 열린다.
    assert await _handles(harness, "솔비") == ["sol_two"]


@pytest.mark.asyncio
async def test_caller_is_excluded(harness):
    assert await _handles(harness, "me_handle") == []
    assert await _handles(harness, "나야나") == []


@pytest.mark.asyncio
async def test_rank_order_exact_first(harness):
    """정확한 핸들 → 핸들 접두 → 정확한 닉네임 → 닉네임 접두 → 닉네임 부분."""
    assert await _handles(harness, "kim") == [
        "kim",  # 핸들 정확
        "kimchi",  # 핸들 접두
        "xx_three",  # 닉네임 "kim" 정확
        "xx_four",  # 닉네임 "Kimberly" 접두
        "xx_five",  # 닉네임 "Super kim" 부분
    ]


@pytest.mark.asyncio
async def test_shorter_handle_first_within_same_rank(harness):
    await _add_users(
        harness.sessionmaker,
        [("ulen000001", "L1", "lenaaaa"), ("ulen000002", "L2", "lena"), ("ulen000003", "L3", None)],
    )
    # 핸들 없는 행은 닉네임으로도 안 걸리는 검색어라 빠진다 — 길이 순서만 본다.
    assert await _handles(harness, "len") == ["lena", "lenaaaa"]


@pytest.mark.asyncio
async def test_handleless_rows_sort_last_within_same_rank(harness):
    await _add_users(
        harness.sessionmaker,
        [("unul000001", "nulltest", None), ("unul000002", "nulltest", "zz_nul")],
    )
    result = await harness.manager.search_users(ME, "nulltest", 20)
    assert [item["username"] for item in result["items"]] == ["unul000002", "unul000001"]


# ---------------------------------------------------------------------------
# limit · truncated
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_limit_and_truncated(harness):
    await _add_users(
        harness.sessionmaker,
        [(f"ubulk00000{i}", f"Bulk {i}", f"bulk_{i}") for i in range(5)],
    )
    cut = await harness.manager.search_users(ME, "bulk", 3)
    assert [item["handle"] for item in cut["items"]] == ["bulk_0", "bulk_1", "bulk_2"]
    assert cut["truncated"] is True

    whole = await harness.manager.search_users(ME, "bulk", 5)
    assert len(whole["items"]) == 5
    assert whole["truncated"] is False


@pytest.mark.asyncio
async def test_limit_is_clamped(harness):
    await _add_users(
        harness.sessionmaker,
        [(f"uclamp{i:05d}", f"Clamp {i}", f"clamp_{i:02d}") for i in range(35)],
    )
    result = await harness.manager.search_users(ME, "clamp", 999)
    assert len(result["items"]) == 30
    assert result["truncated"] is True
    assert len((await harness.manager.search_users(ME, "clamp", 0))["items"]) == 1


# ---------------------------------------------------------------------------
# 관계 · 응답 모양
# ---------------------------------------------------------------------------


async def _relation_users(harness):
    await _add_users(
        harness.sessionmaker,
        [
            ("urel00000a", "Rel A", "rel_a"),
            ("urel00000b", "Rel B", "rel_b"),
            ("urel00000c", "Rel C", "rel_c"),
            ("urel00000d", "Rel D", "rel_d"),
        ],
    )
    # a: 관계 없음 · b: 내가 요청 · c: 상대가 요청 · d: 친구(서로 팔로우)
    await _follow(harness.sessionmaker, ME, "urel00000b")
    await _follow(harness.sessionmaker, "urel00000c", ME)
    await _follow(harness.sessionmaker, ME, "urel00000d")
    await _follow(harness.sessionmaker, "urel00000d", ME)


@pytest.mark.asyncio
async def test_relation_kinds_and_order_within_rank(harness):
    await _relation_users(harness)
    result = await harness.manager.search_users(ME, "rel_", 20)
    # 넷 다 핸들 접두 · 같은 길이라 SQL 순서는 a b c d — 관계로 다시 줄 선다.
    assert [(item["handle"], item["relation"]) for item in result["items"]] == [
        ("rel_d", "friend"),
        ("rel_c", "incoming"),
        ("rel_b", "requested"),
        ("rel_a", "none"),
    ]


@pytest.mark.asyncio
async def test_friend_beyond_limit_is_pulled_in_before_cutting(harness):
    """limit×2 를 받아 관계로 다시 줄 세운 **뒤에** 자른다.

    SQL 순서로는 친구(lim_d)가 4번째라, limit 만큼만 받거나(또는 limit+1) 자른 뒤 줄 세우면
    친구가 빠진다. limit=2 → 4개를 받아 친구를 맨 앞으로 올리고 2개로 자른다.
    """
    await _add_users(
        harness.sessionmaker,
        [
            ("ulim00000a", "Lim A", "lim_a"),
            ("ulim00000b", "Lim B", "lim_b"),
            ("ulim00000c", "Lim C", "lim_c"),
            ("ulim00000d", "Lim D", "lim_d"),
        ],
    )
    await _follow(harness.sessionmaker, ME, "ulim00000d")
    await _follow(harness.sessionmaker, "ulim00000d", ME)

    result = await harness.manager.search_users(ME, "lim_", 2)
    assert [(item["handle"], item["relation"]) for item in result["items"]] == [
        ("lim_d", "friend"),
        ("lim_a", "none"),
    ]
    assert result["truncated"] is True


@pytest.mark.asyncio
async def test_relation_does_not_beat_match_rank(harness):
    await _relation_users(harness)
    # rel_a(관계 없음)가 정확히 같고 rel_d(친구)는 접두가 아니다 — 친구라도 순위를 못 넘는다.
    await _add_users(harness.sessionmaker, [("urel00000e", "Rel E", "rel_a_more")])
    await _follow(harness.sessionmaker, ME, "urel00000e")
    await _follow(harness.sessionmaker, "urel00000e", ME)
    result = await harness.manager.search_users(ME, "rel_a", 20)
    assert [(item["handle"], item["relation"]) for item in result["items"]] == [
        ("rel_a", "none"),
        ("rel_a_more", "friend"),
    ]


@pytest.mark.asyncio
async def test_result_keys_never_include_phone_or_bio(harness):
    result = await harness.manager.search_users(ME, "kimchi", 20)
    assert result["truncated"] is False
    (item,) = result["items"]
    assert set(item) == {
        "user_id",
        "username",
        "handle",
        "nickname",
        "profile_image_url",
        "relation",
        "is_online",
        # 2026-10-27 — 한 방향 추가 · 비공개 (일부러 넓힌 키 집합). 전화번호 · 상태메시지는 여전히 없다.
        "follow_relation",
        "is_private",
    }
    assert item["user_id"] == item["username"] == "urank00002"
    assert item["nickname"] == "Yan"


@pytest.mark.asyncio
async def test_nickname_falls_back_to_username(harness):
    await _add_users(harness.sessionmaker, [("unick00001", None, "nonick")])
    (item,) = (await harness.manager.search_users(ME, "nonick", 20))["items"]
    assert item["nickname"] == "unick00001"


@pytest.mark.asyncio
async def test_online_only_for_friends(harness):
    await _relation_users(harness)
    # 넷 다 접속 중이다 — 친구(d)만 그렇게 보여야 한다.
    for username in ["urel00000a", "urel00000b", "urel00000c", "urel00000d"]:
        harness.manager.user_conns[username].add(object())
    result = await harness.manager.search_users(ME, "rel_", 20)
    assert {item["handle"]: item["is_online"] for item in result["items"]} == {
        "rel_a": False,
        "rel_b": False,
        "rel_c": False,
        "rel_d": True,
    }


@pytest.mark.asyncio
async def test_block_either_way_hides_the_row(harness):
    """차단 (2026-10-27) — 내가 막았든 상대가 나를 막았든 검색에 안 나온다."""
    await _relation_users(harness)
    async with harness.sessionmaker() as s:
        s.add(models.UserBlock(blocker_username=ME, blocked_username="urel00000a"))
        s.add(models.UserBlock(blocker_username="urel00000c", blocked_username=ME))
        await s.commit()

    assert await _handles(harness, "rel_") == ["rel_d", "rel_b"]


@pytest.mark.asyncio
async def test_follow_relation_and_privacy_ride_along(harness):
    await _relation_users(harness)
    async with harness.sessionmaker() as s:
        b = await s.get(models.User, "urel00000b")
        b.is_private = True
        await s.commit()

    result = await harness.manager.search_users(ME, "rel_", 20)
    assert [
        (item["handle"], item["relation"], item["follow_relation"], item["is_private"])
        for item in result["items"]
    ] == [
        ("rel_d", "friend", "friend", False),
        # 나는 공개라 나를 추가한 c 는 한 방향 팔로워 — 옛 relation 은 그대로 "incoming".
        ("rel_c", "incoming", "follower", False),
        ("rel_b", "requested", "requested", True),
        ("rel_a", "none", "none", False),
    ]


# ---------------------------------------------------------------------------
# 속도 제한
# ---------------------------------------------------------------------------


@pytest.fixture
def clock(monkeypatch):
    now = SimpleNamespace(value=1000.0)
    monkeypatch.setattr(friends_service.time, "monotonic", lambda: now.value)
    monkeypatch.setattr(friends_service, "_user_search_hits", OrderedDict())
    return now


def test_rate_limit_sliding_window(clock):
    for _ in range(20):
        assert claim_user_search_slot("alice") == 0
    # 21번째는 막히고, 첫 검색이 창을 벗어날 때까지 남은 초를 알려 준다.
    retry_after = claim_user_search_slot("alice")
    assert 1 <= retry_after <= 10
    # 다른 사람은 따로 센다.
    assert claim_user_search_slot("bob") == 0
    clock.value += 10.0
    assert claim_user_search_slot("alice") == 0


def test_rate_limit_rejected_attempts_do_not_extend_the_window(clock):
    for _ in range(20):
        assert claim_user_search_slot("alice") == 0
    clock.value += 5.0
    for _ in range(10):
        assert claim_user_search_slot("alice") == 5
    clock.value += 5.0
    assert claim_user_search_slot("alice") == 0


def test_rate_limit_key_map_is_bounded(clock, monkeypatch):
    monkeypatch.setattr(friends_service, "_USER_SEARCH_RATE_MAX_KEYS", 3)
    for name in ["u1", "u2", "u3", "u4", "u5"]:
        claim_user_search_slot(name)
    assert list(friends_service._user_search_hits) == ["u3", "u4", "u5"]
