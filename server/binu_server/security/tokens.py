"""액세스 토큰 발급·검증 추상화 (SECURITY.md C-2: JWT_SECRET fail-fast).

모놀리스의 `create_access_token`/`verify_token` 동작을 그대로 보존하되, 약한
기본 시크릿(`dev-secret-change-me`)을 제거하고 시크릿 미설정 시 생성 시점에
즉시 실패하게 한다. HTTP 변환(HTTPException)은 라우터 책임이므로 여기서는
도메인 예외(`TokenError` 계열)만 던진다.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Protocol, runtime_checkable

import jwt
from jwt import ExpiredSignatureError, InvalidTokenError

# 30일 — api/deps.py 의 JWT_EXPIRE_MIN 기본값과 같다(2026-10-27 · 7일에서 늘림).
_DEFAULT_EXPIRE_MIN = 60 * 24 * 30

# HS 계열만 허용한다. 비대칭(RS/ES)·"none" 은 키 모델이 다르므로 사람이 결정할
# 별도 설계 사안(CLAUDE.md §7). 운영자가 JWT_ALGORITHM=none 으로 서명을 무력화하는
# 사고를 생성 시점에 차단한다.
_ALLOWED_ALGORITHMS = frozenset({"HS256", "HS384", "HS512"})

# 단일 세션 정책(2026-09-08)의 로그인 세대를 담는 클레임 이름.
#
# 발급 시점의 `users.session_epoch` 를 그대로 싣고, 인증이 필요한 요청마다 DB 값과
# 대조한다(api/deps.py). 다른 기기에서 로그인하면 DB 값이 +1 되므로 이전 기기의
# 토큰은 대조에서 떨어져 401 이 된다.
#
# 이 클레임이 **없는** 토큰(정책 도입 전에 발급된 것)은 0 으로 읽는다 — 신설 컬럼의
# 기본값도 0 이라 배포만으로는 아무도 끊기지 않는다.
SESSION_EPOCH_CLAIM = "ses"


class TokenError(Exception):
    """토큰 검증 실패의 기반 예외."""


class TokenExpiredError(TokenError):
    """만료된 토큰."""


class TokenInvalidError(TokenError):
    """서명 불일치·구조 오류 등 그 밖의 무효 토큰."""


@runtime_checkable
class TokenService(Protocol):
    def create_access_token(self, sub: str, session_epoch: int = 0) -> str: ...

    def verify_token(self, token: str) -> dict[str, Any]:
        """유효하면 payload(dict), 아니면 TokenError 계열을 던진다."""
        ...


class JwtTokenService:
    """운영용 JWT 서비스. 시크릿 없이는 생성되지 않는다(C-2 fail-fast)."""

    def __init__(
        self,
        secret: str,
        algorithm: str = "HS256",
        expire_minutes: int = _DEFAULT_EXPIRE_MIN,
    ) -> None:
        if not secret:
            raise RuntimeError("JWT secret must be set (SECURITY.md C-2: no default secret)")
        if algorithm not in _ALLOWED_ALGORITHMS:
            raise ValueError(
                f"unsupported JWT algorithm {algorithm!r}; allowed: {sorted(_ALLOWED_ALGORITHMS)}"
            )
        self._secret = secret
        self._algorithm = algorithm
        self._expire_minutes = expire_minutes

    def create_access_token(self, sub: str, session_epoch: int = 0) -> str:
        now = datetime.now(timezone.utc)
        return jwt.encode(
            {
                "sub": sub,
                "exp": now + timedelta(minutes=self._expire_minutes),
                "iat": now,
                SESSION_EPOCH_CLAIM: int(session_epoch),
            },
            self._secret,
            algorithm=self._algorithm,
        )

    def verify_token(self, token: str) -> dict[str, Any]:
        try:
            return jwt.decode(token, self._secret, algorithms=[self._algorithm])
        except ExpiredSignatureError as exc:
            raise TokenExpiredError("token expired") from exc
        except InvalidTokenError as exc:
            raise TokenInvalidError("invalid token") from exc


class FakeTokenService:
    """테스트용 토큰 서비스. 서명 없이 ``sub`` 와 세션 세대만 왕복시킨다.

    형식: ``fake-token:<sub>#<session_epoch>``. 만료/무효 시나리오는 헬퍼로 모사한다.
    구분자는 ``#`` 인데, username 정책(services/profile_validation.py)이 허용하지 않는
    글자라 sub 와 절대 섞이지 않는다.
    """

    _PREFIX = "fake-token:"
    _EPOCH_SEP = "#"

    def create_access_token(self, sub: str, session_epoch: int = 0) -> str:
        return f"{self._PREFIX}{sub}{self._EPOCH_SEP}{int(session_epoch)}"

    def verify_token(self, token: str) -> dict[str, Any]:
        if token == "expired":
            raise TokenExpiredError("token expired")
        if not token.startswith(self._PREFIX):
            raise TokenInvalidError("invalid token")
        body = token[len(self._PREFIX) :]
        # 구분자가 없는 토큰은 이 정책 이전 형식 — JWT 쪽과 같은 규칙으로 0 으로 읽는다.
        sub, sep, epoch_text = body.rpartition(self._EPOCH_SEP)
        if not sep:
            return {"sub": body, SESSION_EPOCH_CLAIM: 0}
        try:
            epoch = int(epoch_text)
        except ValueError:
            raise TokenInvalidError("invalid session epoch") from None
        return {"sub": sub, SESSION_EPOCH_CLAIM: epoch}
