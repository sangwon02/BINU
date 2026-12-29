"""비밀번호 해시 추상화 (SECURITY.md C-1: 평문 비밀번호 저장 해소).

`AuthMixin` 이 이 모듈을 통해 저장·검증한다 — `users.password` 에는 bcrypt 해시만
들어간다(알고리즘은 사람이 승인한 표준). 테스트는 결정론적 Fake 또는 낮은 cost 로
같은 계약을 빠르게 돈다(CLAUDE.md §5).

설계 원칙:
- 해시 알고리즘 *교체*(평문→bcrypt)는 승인된 보안 조치이므로 구현한다.
- cost 상향 시 로그인 성공 순간에 재해시하도록 `needs_rehash` 로 시점을 알린다.
- 평문 비교 자체를 절대 노출하지 않는다. 따라서 **레거시 평문 row 는 이 해셔로
  검증되지 않는다**(`verify` 가 False). 전환은 일회성 마이그레이션 책임이다 —
  `scripts/migrate_plaintext_passwords.py`.
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from typing import Protocol, runtime_checkable

import bcrypt

# bcrypt 는 비밀번호 바이트가 72B 를 넘으면 조용히 절단한다. 사전 해시 없이
# 입력 길이를 제한해 "긴 비밀번호 뒷부분 무시" 취약점을 차단한다.
# 공개 상수 — 라우터의 요청 검증과 마이그레이션 스크립트가 같은 한계를 공유한다.
BCRYPT_MAX_BYTES = 72


@runtime_checkable
class PasswordHasher(Protocol):
    """비밀번호 해시·검증 계약. 평문은 이 경계를 넘어 저장되지 않는다."""

    def hash(self, password: str) -> str:
        """평문 비밀번호 → 저장 가능한 해시 문자열."""
        ...

    def verify(self, password: str, stored_hash: str) -> bool:
        """평문이 저장된 해시와 일치하는지. 예외 없이 bool 만 반환한다."""
        ...

    def needs_rehash(self, stored_hash: str) -> bool:
        """저장된 값이 이 해셔가 만든 최신 형식이 아니면 True(재해시 필요)."""
        ...


def _encode(password: str) -> bytes:
    raw = password.encode("utf-8")
    if len(raw) > BCRYPT_MAX_BYTES:
        raise ValueError(
            f"password exceeds {BCRYPT_MAX_BYTES} bytes; bcrypt would silently truncate it"
        )
    return raw


class BcryptPasswordHasher:
    """운영용 bcrypt 해셔. cost(rounds)는 생성 시 고정한다."""

    def __init__(self, rounds: int = 12) -> None:
        if not 4 <= rounds <= 31:
            raise ValueError("bcrypt rounds must be in [4, 31]")
        self._rounds = rounds

    def hash(self, password: str) -> str:
        salt = bcrypt.gensalt(rounds=self._rounds)
        return bcrypt.hashpw(_encode(password), salt).decode("ascii")

    def verify(self, password: str, stored_hash: str) -> bool:
        if not stored_hash:
            return False
        try:
            return bcrypt.checkpw(_encode(password), stored_hash.encode("ascii"))
        except (ValueError, TypeError):
            # 저장값이 bcrypt 형식이 아님(예: 레거시 평문). 평문 비교로 폴백하지
            # 않는다 — 마이그레이션 책임이 별도로 처리한다.
            return False

    def needs_rehash(self, stored_hash: str) -> bool:
        if not stored_hash or not stored_hash.startswith(("$2a$", "$2b$", "$2y$")):
            return True
        try:
            cost = int(stored_hash.split("$")[2])
        except (IndexError, ValueError):
            return True
        return cost != self._rounds


class FakePasswordHasher:
    """테스트용 결정론적 해셔. bcrypt 비용 없이 검증 로직을 빠르게 돌린다.

    형식: ``fake$<password>``. 절대 운영에 쓰지 않는다(저장값이 곧 평문).
    """

    _PREFIX = "fake$"

    def hash(self, password: str) -> str:
        return f"{self._PREFIX}{password}"

    def verify(self, password: str, stored_hash: str) -> bool:
        return stored_hash == f"{self._PREFIX}{password}"

    def needs_rehash(self, stored_hash: str) -> bool:
        if not stored_hash:
            return True
        return not stored_hash.startswith(self._PREFIX)


# bcrypt cost 기본값. 12 는 2026 년 기준 서버 로그인 지연(수백 ms)과 오프라인
# 공격 비용의 타협점이다. 테스트는 BCRYPT_ROUNDS=4 로 낮춰 같은 코드 경로를 돈다.
_DEFAULT_BCRYPT_ROUNDS = 12


def bcrypt_rounds_from_env(env: Mapping[str, str] | None = None) -> int:
    """`BCRYPT_ROUNDS` 를 읽는다. 미설정이면 기본값, 잘못된 값이면 즉시 실패.

    보안 강도를 정하는 값이라 조용한 폴백을 두지 않는다 — 오타 난 env 로 cost 4
    운영 배포가 나가는 것보다 부팅이 실패하는 편이 낫다(C-2 와 같은 태도).
    """
    env = os.environ if env is None else env
    raw = env.get("BCRYPT_ROUNDS")
    if raw is None or raw == "":
        return _DEFAULT_BCRYPT_ROUNDS
    try:
        return int(raw)
    except ValueError as exc:
        raise ValueError(f"BCRYPT_ROUNDS must be an integer, got {raw!r}") from exc


def default_password_hasher(env: Mapping[str, str] | None = None) -> PasswordHasher:
    """운영 기본 해셔. cost 범위 검증은 BcryptPasswordHasher 가 한다."""
    return BcryptPasswordHasher(rounds=bcrypt_rounds_from_env(env))
