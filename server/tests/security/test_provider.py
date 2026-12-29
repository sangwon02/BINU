"""Unit tests for SecurityProvider assembly (env fail-fast + fake)."""

import pytest

from binu_server.security import (
    FakeSecurityProvider,
    JwtTokenService,
    SecurityProvider,
)
from binu_server.security.passwords import BcryptPasswordHasher


class TestFromEnv:
    def test_assembles_real_components(self):
        provider = SecurityProvider.from_env({"JWT_SECRET": "x"})
        assert isinstance(provider.passwords, BcryptPasswordHasher)
        assert isinstance(provider.tokens, JwtTokenService)

    def test_fails_fast_without_secret(self):
        # 약한 기본값 없이, 시크릿 미설정이면 즉시 실패(모놀리스 dev-secret 제거 / C-2)
        with pytest.raises(RuntimeError, match="JWT secret"):
            SecurityProvider.from_env({})  # no JWT_SECRET

    def test_rejects_unsafe_algorithm(self):
        # 운영자가 JWT_ALGORITHM=none 으로 서명을 무력화하는 사고 차단
        with pytest.raises(ValueError, match="algorithm"):
            SecurityProvider.from_env({"JWT_SECRET": "x", "JWT_ALGORITHM": "none"})


class TestFakeProvider:
    def test_end_to_end_password_and_token(self):
        provider = FakeSecurityProvider()
        stored = provider.passwords.hash("pw")
        assert provider.passwords.verify("pw", stored)
        token = provider.tokens.create_access_token("dave")
        assert provider.tokens.verify_token(token)["sub"] == "dave"
