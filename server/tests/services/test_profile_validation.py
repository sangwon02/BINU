"""profile_validation 헬퍼 단위 테스트.

스펙 §2.1, §2.2, §2.3 의 규칙을 픽스한다. handle/nickname 규칙은 서버·앱 양쪽에서
동일해야 하므로 여기서 위반 case 를 모두 잡아둔다.
"""

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db.models import User
from binu_server.services.profile_validation import (
    HANDLE_PATTERN,
    generate_unique_handle,
    validate_handle,
    validate_nickname,
)

# --------------------------------------------------------------------------- #
# validate_handle — 정상 케이스
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("alice", "alice"),
        ("a", "a"),  # 최소 길이 1
        ("a" * 30, "a" * 30),  # 최대 길이 30
        ("user_123", "user_123"),  # 언더스코어 허용
        ("u.s.e.r", "u.s.e.r"),  # 단일 점 허용
        ("  alice  ", "alice"),  # trim
    ],
)
def test_validate_handle_accepts_valid(raw, expected):
    assert validate_handle(raw) == expected


# --------------------------------------------------------------------------- #
# validate_handle — 위반 케이스
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    "raw",
    [
        "",  # 빈값
        "   ",  # 공백만
        "ALICE",  # 대문자 (자동 변환 X, 명시적 거부)
        "Alice",  # 부분 대문자
        "a" * 31,  # 31자 초과
        "alice!",  # 특수문자
        "alice space",  # 공백
        ".alice",  # 점 시작
        "alice.",  # 점 끝
        "ali..ce",  # 점 연속
        "한글",  # 한글
    ],
)
def test_validate_handle_rejects_invalid(raw):
    with pytest.raises(ValueError):
        validate_handle(raw)


def test_validate_handle_uppercase_message_is_explicit():
    # 대문자 거부 메시지는 다른 정규식 위반과 구분돼야 사용자에게 의미 있음.
    with pytest.raises(ValueError) as exc_info:
        validate_handle("Alice")
    assert "대문자" in str(exc_info.value)


# --------------------------------------------------------------------------- #
# validate_nickname
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("우석", "우석"),
        ("Alice", "Alice"),
        ("  Bob  ", "Bob"),
        ("a" * 30, "a" * 30),
        ("😀 hi", "😀 hi"),  # 이모지/공백 허용
    ],
)
def test_validate_nickname_accepts_valid(raw, expected):
    assert validate_nickname(raw) == expected


@pytest.mark.parametrize("raw", ["", "   ", "a" * 31])
def test_validate_nickname_rejects_invalid(raw):
    with pytest.raises(ValueError):
        validate_nickname(raw)


def test_validate_nickname_none_raises():
    with pytest.raises(ValueError):
        validate_nickname(None)  # type: ignore[arg-type]


# --------------------------------------------------------------------------- #
# generate_unique_handle — DB 충돌 검사
# --------------------------------------------------------------------------- #


@pytest_asyncio.fixture
async def db_session():
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    async with engine.begin() as conn:
        await conn.run_sync(models.Base.metadata.create_all)
    factory = async_sessionmaker(
        engine, class_=AsyncSession, expire_on_commit=False, autoflush=False
    )
    async with factory() as session:
        try:
            yield session
        finally:
            await session.close()
    await engine.dispose()


async def test_generate_unique_handle_returns_valid_format(db_session):
    handle = await generate_unique_handle(db_session)
    assert handle.startswith("user_")
    assert HANDLE_PATTERN.fullmatch(handle)


async def test_generate_unique_handle_avoids_collision(db_session, monkeypatch):
    # 첫 시도 후보는 이미 점유된 handle 과 일치하도록 만들고, 두 번째 시도는 비어 있어야
    # 한다. generate_unique_handle 은 충돌하면 다음 시도로 넘어가야 한다.
    db_session.add(User(username="someone", password="x", handle="user_taken1"))
    await db_session.commit()

    candidates = iter(["taken1", "free01"])

    def fake_choices(_pool, k=6):
        return list(next(candidates))

    monkeypatch.setattr("binu_server.services.profile_validation.random.choices", fake_choices)
    handle = await generate_unique_handle(db_session)
    assert handle == "user_free01"
