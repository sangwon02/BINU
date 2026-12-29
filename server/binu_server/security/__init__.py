"""보안 추상화 패키지 (Phase 1 안전망).

비밀번호 해시(C-1)와 토큰 발급(C-2)을 인터페이스 뒤로 분리한다.
"""

from .passwords import (
    BCRYPT_MAX_BYTES,
    BcryptPasswordHasher,
    FakePasswordHasher,
    PasswordHasher,
    bcrypt_rounds_from_env,
    default_password_hasher,
)
from .provider import FakeSecurityProvider, SecurityProvider
from .tokens import (
    SESSION_EPOCH_CLAIM,
    FakeTokenService,
    JwtTokenService,
    TokenError,
    TokenExpiredError,
    TokenInvalidError,
    TokenService,
)

__all__ = [
    "PasswordHasher",
    "BcryptPasswordHasher",
    "BCRYPT_MAX_BYTES",
    "FakePasswordHasher",
    "default_password_hasher",
    "bcrypt_rounds_from_env",
    "TokenService",
    "JwtTokenService",
    "SESSION_EPOCH_CLAIM",
    "FakeTokenService",
    "TokenError",
    "TokenExpiredError",
    "TokenInvalidError",
    "SecurityProvider",
    "FakeSecurityProvider",
]
