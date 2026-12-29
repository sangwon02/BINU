"""특성화 테스트: 모놀리스 JWT 토큰 발급·검증 동작 고정 (C-2 와이어링 안전망).

왜: serverPostgres.create_access_token / verify_token 을 binu_server.security 의
JwtTokenService 로 교체(C-2 fail-fast)하기 전에, 현재 동작을 정확히 박제한다.
와이어링 후에도 이 테스트가 그대로 통과해야 한다 — 특히 실패 시 HTTPException 의
detail 문자열("Token expired"/"Invalid token")이 동일해야 한다.

⚠️ 2026-08-22: status 는 **401 로 바꿨다.** 원래 여기 박제돼 있던 `WS_1008`
(=1008)은 WebSocket close code 지 HTTP 상태가 아니다. 특성화 테스트가 그걸 계약으로
굳혀 두는 바람에, 토큰이 만료된 앱이 로그아웃되지 못하고 "네트워크에 연결되어 있지
않아요" 만 띄운 채 영구히 죽어 있었다. 자세한 경위는 `api/deps.verify_token` 참고.

토큰 서명에 쓰이는 시크릿은 conftest.py 가 환경변수(JWT_SECRET)로 세팅한다.
테스트는 모놀리스의 내부 상수(JWT_SECRET 등)에 의존하지 않고 env 에서 직접 읽어,
약한 기본값 제거(C-2) 같은 내부 변경에도 견디게 한다.
"""

import os
from datetime import datetime, timedelta, timezone

import jwt
import pytest
from fastapi import HTTPException

from binu_server.api.deps import create_access_token, verify_token

_SECRET = os.environ["JWT_SECRET"]


def _make_token(sub: str, *, exp_delta: timedelta) -> str:
    """주어진 만료 오프셋으로 HS256 토큰을 직접 만든다(만료 시나리오 모사)."""
    now = datetime.now(timezone.utc)
    return jwt.encode(
        {"sub": sub, "exp": now + exp_delta, "iat": now},
        _SECRET,
        algorithm="HS256",
    )


class TestRoundTrip:
    def test_sub_is_preserved(self):
        token = create_access_token("alice")
        assert verify_token(token)["sub"] == "alice"

    def test_token_is_standard_hs256(self):
        token = create_access_token("bob")
        # 모놀리스 호환: 표준 HS256 JWT 여야 한다.
        assert jwt.get_unverified_header(token)["alg"] == "HS256"
        decoded = jwt.decode(token, _SECRET, algorithms=["HS256"])
        assert decoded["sub"] == "bob"

    def test_includes_exp_and_iat(self):
        payload = verify_token(create_access_token("carol"))
        assert "exp" in payload and "iat" in payload
        assert payload["exp"] > payload["iat"]


class TestExpiredToken:
    def test_raises_http_401_token_expired(self):
        expired = _make_token("dave", exp_delta=timedelta(minutes=-1))
        with pytest.raises(HTTPException) as exc_info:
            verify_token(expired)
        assert exc_info.value.status_code == 401
        assert exc_info.value.detail == "Token expired"


class TestInvalidToken:
    def test_garbage_raises_invalid_token(self):
        with pytest.raises(HTTPException) as exc_info:
            verify_token("not-a-real-jwt")
        assert exc_info.value.status_code == 401
        assert exc_info.value.detail == "Invalid token"

    def test_wrong_secret_raises_invalid_token(self):
        forged = jwt.encode(
            {"sub": "eve", "exp": datetime.now(timezone.utc) + timedelta(minutes=5)},
            "a-different-secret",
            algorithm="HS256",
        )
        with pytest.raises(HTTPException) as exc_info:
            verify_token(forged)
        assert exc_info.value.status_code == 401
        assert exc_info.value.detail == "Invalid token"
