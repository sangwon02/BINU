"""api.deps — 라우터들이 공유하는 런타임 auth/token 표면.

serverPostgres.py 에 있던 토큰 서비스 인스턴스와 헬퍼들을 이리로 옮긴다.
동작은 그대로 보존한다(상태코드·디테일 동일). manager 는 realtime 에서 가져온다.
"""

import os

from fastapi import HTTPException

from binu_server.realtime.manager import manager  # noqa: F401  (re-export 편의)
from binu_server.security import (
    SESSION_EPOCH_CLAIM,
    JwtTokenService,
    TokenExpiredError,
    TokenInvalidError,
)

# 액세스 토큰 수명(분). 기본 30일 (2026-10-27 · 7일에서 늘림 — 한 번 로그인하면 한 달은
# 로그인 상태를 유지하기로 했다). 운영 · 개발 .env 는 이 env 를 두지 않으므로 .env 를
# 건드리지 않고 배포만으로 새 기본값이 적용된다.
# - 배포 전에 받은 토큰은 원래 exp(발급 + 7일) 그대로다 — exp 는 토큰 안에 서명돼 있어
#   서버가 늘려 줄 수 없다. 갱신을 아는 앱은 하루가 지나면 /auth/refresh 로 30일짜리로
#   바꿔 받고, 갱신을 모르는 구 앱은 다음 로그인부터 30일짜리를 받는다.
# - 배포 뒤 발급되는 토큰(로그인 /login/verify · 가입 /register · 갱신 /auth/refresh)은
#   전부 30일이다.
# - 수명이 길어져도 단일 세션 정책은 그대로다 — 다른 기기에서 로그인하면 세대(ses)가
#   올라가 옛 토큰은 exp 가 남아 있어도 그 즉시 401 "session superseded" 다.
# env 로 열어 둔 이유: 만료 → 갱신(/auth/refresh) 경로를 실기기에서 며칠씩 기다리지 않고
# 짧은 수명으로 확인하려면 코드를 고치지 않고 바꿀 수 있어야 한다. 숫자가 아니면 기동
# 시점에 바로 실패한다(JWT_SECRET 과 같은 fail-fast). 로그인·가입·갱신 응답의
# expires_in_minutes 도 전부 이 값을 쓴다 — 발급 수명과 안내 값이 갈리면 안 된다.
JWT_EXPIRE_MIN = int(os.getenv("JWT_EXPIRE_MIN", 60 * 24 * 30))
# C-2: 토큰 발급·검증은 binu_server.security 의 JwtTokenService 로 위임한다.
# 시크릿 기본값(dev-secret-change-me)을 제거 → JWT_SECRET 미설정 시 서비스 생성
# 시점에 즉시 실패(fail-fast)한다. 약한 기본 시크릿으로 조용히 기동하던 경로를 끊는다.
_token_service = JwtTokenService(
    secret=os.getenv("JWT_SECRET", ""),
    algorithm=os.getenv("JWT_ALGORITHM", "HS256"),
    expire_minutes=JWT_EXPIRE_MIN,
)
# Phase 1 module-binding enforcement policy.
#   "legacy" (default): allow device-register requests that omit
#     module_public_key_fingerprint, but log a warning so the path is not
#     silently bypassed. Required while the firmware-less POC app coexists.
#   "strict": reject any device-register request without fingerprint (422).
# Whenever a request DOES include fingerprint, conflict/mismatch rules apply
# regardless of this flag — there is no quiet bypass.
BINU_ENFORCE_MODULE_BINDING = os.getenv("BINU_ENFORCE_MODULE_BINDING", "legacy").lower()


# 단일 세션 정책(2026-09-08)에서 "이 토큰은 더 이상 최신 로그인이 아니다" 를 뜻하는
# 401 detail. 만료(Token expired)와 문구를 나눠 두는 이유는 앱이 사용자에게 보여 줄
# 문구가 다르기 때문이다 — 만료는 "다시 로그인해 주세요", 이쪽은 "다른 기기에서
# 로그인되어 로그아웃되었습니다". 앱(api/client.ts)이 이 문자열로 분기한다.
SESSION_SUPERSEDED_DETAIL = "session superseded"


def create_access_token(sub: str, session_epoch: int = 0) -> str:
    return _token_service.create_access_token(sub, session_epoch)


def verify_token(token: str) -> dict:
    """토큰을 검증한다. 실패는 **401** 이다.

    ⚠️ 예전엔 `status.WS_1008_POLICY_VIOLATION`(=1008)을 HTTP 상태코드로 던졌다.
    1008 은 WebSocket **close code** 지 HTTP 상태가 아니다. 그래서 토큰이 만료되면
    REST 응답이 `HTTP/1.1 1008` 로 나갔고, 두 가지가 동시에 깨졌다.

    1. 앱은 `res.status === 401` 로만 만료를 판별한다. 1008 은 거기 안 걸리니
       전역 `onUnauthorized`(=signOut)가 **영원히 안 불린다**. 사용자는 죽은
       토큰을 쥔 채 로그인 상태로 남고, 모든 요청이 조용히 실패한다. 화면에는
       "네트워크에 연결되어 있지 않아요" 가 뜬다 — 네트워크는 멀쩡한데.
       (2026-08-22 제보: "지금 휴대폰 네트워크 연결되어있어")
    2. Starlette 는 1008 의 reason phrase 를 못 찾아 `KeyError: 1008` 로 터진다.
       서버 로그가 만료 한 번마다 트레이스백으로 도배된다.

    WebSocket 라우터들은 `HTTPException` 을 코드와 무관하게 잡아 자기들이 1008 로
    닫으므로(ws.py · kauthor.py · messages.py), 여기서 401 을 던져도 그쪽 동작은
    그대로다.
    """
    try:
        return _token_service.verify_token(token)
    except TokenExpiredError as exc:
        raise HTTPException(status_code=401, detail="Token expired") from exc
    except TokenInvalidError as exc:
        raise HTTPException(status_code=401, detail="Invalid token") from exc


async def require_current_session(username: str, payload: dict) -> int | None:
    """토큰의 로그인 세대가 계정의 현재 세대와 같은지 확인한다. 아니면 **401**.

    단일 세션 정책(2026-09-08): 한 계정은 한 기기에서만 로그인 상태를 유지한다.
    `/login/verify` 가 성공할 때마다 `users.session_epoch` 를 +1 하고 그 값을 새 토큰의
    `ses` 클레임에 싣기 때문에, 앞서 로그인해 둔 기기의 토큰은 여기서 떨어진다.

    ⚠️ 계정 행을 못 찾으면 **통과시킨다.** 여기서 401 을 내면 "이 username 이 존재하는가"
    를 토큰 하나로 캐낼 수 있는 신탁이 되고, 어차피 뒤따르는 조회가 404/403 으로 막는다.

    비용은 인증 요청당 PK 조회 한 번이다. 캐시를 두지 않은 이유: 캐시는 프로세스마다
    따로 생기므로 uvicorn 을 `--workers` 로 늘리는 순간 다른 워커에서 한 로그인이
    반영되지 않아 **끊겼어야 할 기기가 살아남는다** — 정책이 조용히 새는 쪽이라
    조회 한 번을 그냥 낸다.

    통과하면 계정의 현재 세대(=토큰의 세대)를 돌려준다. 계정 행이 없어 통과시킨 경우는
    None 이다. 기존 호출부는 반환값을 안 보므로 동작이 그대로다 — 토큰 갱신
    (`/auth/refresh`)만 이 값으로 새 토큰의 세대를 정한다.
    """
    current = await manager.get_session_epoch(username)
    if current is None:
        # 탈퇴한 계정 (2026-12-10) — 토큰은 exp 까지 서명이 유효하므로 여기서 막는다. 404 인 이유: 앱은
        # `GET /me` 404 를 "계정이 없다" 로 보고 이 기기의 대화 · 키까지 지운다(옛 앱도 같다).
        if await manager.is_retired_username(username):
            raise HTTPException(status_code=404, detail="User not found")
        return None
    try:
        token_epoch = int(payload.get(SESSION_EPOCH_CLAIM, 0))
    except (TypeError, ValueError):
        raise HTTPException(status_code=401, detail=SESSION_SUPERSEDED_DETAIL) from None
    if token_epoch != current:
        raise HTTPException(status_code=401, detail=SESSION_SUPERSEDED_DETAIL)
    return current


async def get_current_session(authorization: str | None) -> tuple[str, int | None]:
    """Bearer 토큰을 검증하고 (username, 현재 로그인 세대) 를 돌려준다.

    `get_current_username` 과 검증 단계·상태코드·문구가 완전히 같다(그쪽이 이 함수를
    부른다). 세대는 `require_current_session` 의 반환값이라 계정 행이 없으면 None 이다.
    """
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Bearer token required")
    payload = verify_token(authorization[7:].strip())
    username = payload.get("sub")
    if not username:
        raise HTTPException(status_code=401, detail="Invalid token subject")
    session_epoch = await require_current_session(username, payload)
    return username, session_epoch


async def get_current_username(authorization: str | None) -> str:
    username, _ = await get_current_session(authorization)
    return username
