"""Unit tests for the token-service abstraction (SECURITY.md C-2)."""

import jwt
import pytest

from binu_server.security.tokens import (
    FakeTokenService,
    JwtTokenService,
    TokenExpiredError,
    TokenInvalidError,
    TokenService,
)

SERVICES = [
    JwtTokenService(secret="unit-test-secret-that-is-long-enough-for-hs256"),
    FakeTokenService(),
]


@pytest.fixture(params=SERVICES, ids=["jwt", "fake"])
def service(request) -> TokenService:
    return request.param


class TestContract:
    def test_satisfies_protocol(self, service):
        assert isinstance(service, TokenService)

    def test_roundtrip_sub(self, service):
        token = service.create_access_token("alice")
        assert service.verify_token(token)["sub"] == "alice"

    def test_rejects_garbage_token(self, service):
        with pytest.raises(TokenInvalidError):
            service.verify_token("not-a-real-token")


class TestJwtFailFast:
    def test_empty_secret_raises_on_construction(self):
        with pytest.raises(RuntimeError, match="JWT secret"):
            JwtTokenService(secret="")

    def test_includes_exp_and_iat_claims(self):
        svc = JwtTokenService(secret="s")
        payload = svc.verify_token(svc.create_access_token("bob"))
        assert "exp" in payload and "iat" in payload

    def test_default_lifetime_is_thirty_days(self):
        # api/deps.py 의 JWT_EXPIRE_MIN 기본값(30일)과 같아야 한다 — 둘이 갈리면 조립 경로에
        # 따라 로그인 유지 기간이 달라진다.
        svc = JwtTokenService(secret="s")
        payload = svc.verify_token(svc.create_access_token("bob"))
        assert payload["exp"] - payload["iat"] == 60 * 60 * 24 * 30

    def test_wrong_secret_is_invalid(self):
        a = JwtTokenService(secret="secret-a")
        b = JwtTokenService(secret="secret-b")
        with pytest.raises(TokenInvalidError):
            b.verify_token(a.create_access_token("bob"))

    def test_expired_token_raises_expired(self):
        svc = JwtTokenService(secret="s", expire_minutes=-1)  # 이미 만료
        with pytest.raises(TokenExpiredError):
            svc.verify_token(svc.create_access_token("bob"))

    def test_token_is_decodable_with_same_secret_externally(self):
        # 모놀리스 호환: HS256 표준 JWT 여야 한다
        svc = JwtTokenService(secret="compat")
        decoded = jwt.decode(svc.create_access_token("carol"), "compat", algorithms=["HS256"])
        assert decoded["sub"] == "carol"


class TestFakeSpecifics:
    def test_expired_helper(self):
        with pytest.raises(TokenExpiredError):
            FakeTokenService().verify_token("expired")
