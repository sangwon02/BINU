"""보안 서비스 집약(Provider) — 라우터·서비스 계층이 의존할 단일 진입점.

CLAUDE.md §5 / LESSION.md 의 합의: 비밀번호 해시·토큰 발급을 하나의 인터페이스
뒤로 모으고, 테스트는 `FakeSecurityProvider` 로 한다. 실제 crypto 알고리즘
설계 변경은 사람이 결정하므로, 여기서는 *조립*만 하고 정책은 주입받는다.
"""

from __future__ import annotations

import os
from dataclasses import dataclass

from .passwords import FakePasswordHasher, PasswordHasher, default_password_hasher
from .tokens import FakeTokenService, JwtTokenService, TokenService


@dataclass(frozen=True)
class SecurityProvider:
    """비밀번호 해셔 + 토큰 서비스 묶음."""

    passwords: PasswordHasher
    tokens: TokenService

    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> SecurityProvider:
        """환경변수로 운영용 provider 를 조립한다.

        JWT_SECRET 미설정이면 JwtTokenService 가 즉시 실패한다(C-2 fail-fast).
        """
        env = os.environ if env is None else env
        return cls(
            passwords=default_password_hasher(env),
            tokens=JwtTokenService(
                secret=env.get("JWT_SECRET", ""),
                algorithm=env.get("JWT_ALGORITHM", "HS256"),
            ),
        )


def FakeSecurityProvider() -> SecurityProvider:
    """테스트용 결정론적 provider. bcrypt/JWT 비용 없이 동작을 검증한다."""
    return SecurityProvider(passwords=FakePasswordHasher(), tokens=FakeTokenService())
