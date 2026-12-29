"""프로필 식별자 검증/생성 헬퍼.

왜: handle(@username)·nickname 의 유효성 규칙은 서버·앱 양쪽에서 동일해야 하고,
회원가입·핸들 변경·핸들 추천 등 여러 경로에서 호출된다. 한 파일에 모아두면 규칙
변경 시 한 군데만 고치면 된다. 규칙은 스펙 §2.1, §2.2, §2.3 그대로.
"""

import random
import re
import string

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from binu_server.db.models import User
from binu_server.services import relationships

HANDLE_PATTERN = re.compile(r"^[a-z0-9._]{1,30}$")
NICKNAME_MAX_LEN = 30
BIO_MAX_LEN = 200
# 로그인 ID. handle 과 문자 집합은 같지만 최소 4자이고, 마침표 위치 규칙은 없다.
USERNAME_PATTERN = re.compile(r"^[a-z0-9._]{4,30}$")


def validate_handle(value: str) -> str:
    """정규화된 handle 을 돌려준다. 위반 시 ValueError.

    규칙(스펙 §2.1): 영문 소문자/숫자/마침표/언더스코어 1~30자.
    마침표는 시작·끝·연속 사용 불가. 대문자는 거부(자동 변환하지 않음).
    """
    if not value:
        raise ValueError("username 은 필수입니다.")
    value = value.strip()
    if any(c.isupper() for c in value):
        raise ValueError("대문자는 사용할 수 없습니다. 영문 소문자만 허용됩니다.")
    if not HANDLE_PATTERN.fullmatch(value):
        raise ValueError("username 은 1~30자, 영문 소문자/숫자/마침표/언더스코어만 허용됩니다.")
    if value.startswith(".") or value.endswith("."):
        raise ValueError("username 은 마침표로 시작하거나 끝날 수 없습니다.")
    if ".." in value:
        raise ValueError("username 은 마침표를 연속으로 사용할 수 없습니다.")
    return value


def validate_username(value: str) -> str:
    """정규화된 username(로그인 ID) 을 돌려준다. 위반 시 ValueError(사용자 노출 문구).

    규칙: 영문 소문자/숫자/마침표/언더스코어 4~30자. handle 과 달리 마침표 위치
    규칙(시작/끝/연속)은 **적용하지 않는다** — 정책이 handle 에만 명시했기 때문이다.

    에러 문구는 앱이 그대로 노출하므로 한 글자도 바꾸지 않는다(계약).
    검사 순서는 사용자가 가장 먼저 고쳐야 할 것부터: 빈값 → 대문자 → 길이 → 문자집합.
    """
    value = (value or "").strip()
    if not value:
        raise ValueError("아이디는 필수입니다.")
    if any(c.isupper() for c in value):
        raise ValueError("아이디에 대문자는 사용할 수 없습니다. 영문 소문자만 허용됩니다.")
    if len(value) < 4:
        raise ValueError("아이디는 4자 이상이어야 합니다.")
    if len(value) > 30:
        raise ValueError("아이디는 최대 30자입니다.")
    if not USERNAME_PATTERN.fullmatch(value):
        raise ValueError("아이디는 영문 소문자/숫자/마침표/언더스코어만 사용할 수 있습니다.")
    return value


def validate_nickname(value: str) -> str:
    """정규화된 nickname 을 돌려준다. 위반 시 ValueError.

    규칙(스펙 §2.2): 공백 trim 후 1자 이상, 30자 이하. 한글/이모지 허용.
    """
    if value is None:
        raise ValueError("닉네임은 필수입니다.")
    value = value.strip()
    if not value:
        raise ValueError("닉네임은 필수입니다.")
    if len(value) > NICKNAME_MAX_LEN:
        raise ValueError(f"닉네임은 최대 {NICKNAME_MAX_LEN}자입니다.")
    return value


def validate_bio(value: str | None) -> str:
    """정규화된 bio 를 돌려준다. 빈 문자열 허용(= 삭제). 위반 시 ValueError.

    규칙: 공백 trim 후 길이 0~200. 한글/이모지 자유.
    """
    if value is None:
        return ""
    value = value.strip()
    if len(value) > BIO_MAX_LEN:
        raise ValueError(f"상태메시지는 최대 {BIO_MAX_LEN}자입니다.")
    return value


async def generate_unique_handle(db: AsyncSession) -> str:
    """users.handle 과 충돌하지 않는 랜덤 handle 을 만든다.

    형식: 'user_' + 6자 영숫자 소문자 (예: user_a7b3k9). HANDLE_PATTERN 통과 보장.
    """
    while True:
        suffix = "".join(random.choices(string.ascii_lowercase + string.digits, k=6))
        candidate = f"user_{suffix}"
        existing = (
            await db.execute(select(User).where(User.handle == candidate))
        ).scalar_one_or_none()
        if not existing:
            return candidate
async def generate_unique_username(db: AsyncSession) -> str:
    """users.username 과 충돌하지 않는 내부용 아이디를 만든다.

    2026-08 전환 이후 아이디는 **화면에 안 보이는 내부 식별자**다 — 로그인은 전화번호로
    하고, 남에게 알려주는 값은 @핸들이다. 그런데 아이디를 없앨 수는 없다: 비밀 1:1 방 id
    (`H(방장, 상대)`)와 모듈 NVS 슬롯 키가 이 값 위에 서 있어서, 축을 바꾸면 기존 방과
    키가 전부 깨진다. 그래서 사용자에게 묻지 않고 서버가 만든다.

    형식: 'u' + 12자 소문자·숫자. handle('user_' + 6자)과 겹치지 않게 접두를 나눈다.
    """
    while True:
        candidate = "u" + "".join(random.choices(string.ascii_lowercase + string.digits, k=12))
        existing = (
            await db.execute(select(User).where(func.lower(User.username) == candidate))
        ).scalar_one_or_none()
        if not existing and not await relationships.is_retired(db, candidate):
            return candidate
