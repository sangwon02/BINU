"""토큰 갱신 — `POST /auth/refresh` (2026-10-27).

토큰 수명이 7일이던 때 갱신 경로가 없어서, 앱을 매일 쓰는 사람도 로그인한 지 7일이 지나면
첫 요청이 401(Token expired) → 로그아웃이었다("위젯을 누르면 로그아웃된다" 제보). 같은 날
기본 수명도 30일로 늘렸다 — 한 번 로그인하면 한 달은 로그인 상태가 이어진다.

갱신은 **같은 로그인을 이어 가는 것**이다. 그래서
- 세대(`ses`)를 그대로 싣고, 올리지 않는다 — 올리면 이 기기가 스스로를 끊는다.
- 단일 세션 정책은 그대로 산다 — 다른 기기에서 로그인하면 갱신한 토큰도 끊긴다.
- 만료된 토큰은 갱신할 수 없다 — 만료는 다시 로그인하라는 뜻이다.
401 detail 문구는 앱(api/client.ts)과의 계약이라 여기서 못박는다.
"""

import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import jwt

from binu_server.api.deps import JWT_EXPIRE_MIN, SESSION_SUPERSEDED_DETAIL

from .test_auth_endpoints import login, register

_SECRET = os.environ["JWT_SECRET"]
SERVER_ROOT = Path(__file__).resolve().parents[2]


def _claims(token: str) -> dict:
    return jwt.decode(token, _SECRET, algorithms=["HS256"])


def _bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _aged_token(sub: str, ses: int, *, age: timedelta, remaining: timedelta) -> str:
    """발급된 지 `age` 가 지났고 `remaining` 만큼 남은 토큰을 직접 만든다.

    같은 초에 발급된 두 토큰은 exp 가 같아서, "갱신하면 만료가 뒤로 밀린다" 를 보려면
    오래된 토큰이 필요하다. 테스트를 며칠씩 재울 수는 없으니 서명만 같은 키로 맞춘다.
    """
    now = datetime.now(timezone.utc)
    return jwt.encode(
        {"sub": sub, "iat": now - age, "exp": now + remaining, "ses": ses},
        _SECRET,
        algorithm="HS256",
    )


async def test_refresh_returns_a_working_token_with_the_same_session(client):
    await register(client, "alice", "pw", "01000000011")
    token = await login(client, "alice")
    ses = _claims(token)["ses"]
    # 배포 전에 받은 7일짜리 토큰(6일 묵고 1일 남음)도 갱신하면 지금 수명을 새로 받는다.
    old = _aged_token("alice", ses, age=timedelta(days=6), remaining=timedelta(days=1))

    resp = await client.post("/auth/refresh", headers=_bearer(old))

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["token_type"] == "bearer"
    assert body["expires_in_minutes"] == JWT_EXPIRE_MIN
    fresh = body["access_token"]
    claims = _claims(fresh)
    assert claims["sub"] == "alice"
    # 같은 로그인 — 세대가 그대로다.
    assert claims["ses"] == ses
    # 만료가 뒤로 밀렸다(남은 1일 → 새로 30일). 안내 값과 실제 발급 수명이 같다.
    assert claims["exp"] > _claims(old)["exp"]
    assert claims["exp"] - claims["iat"] == JWT_EXPIRE_MIN * 60
    me = await client.get("/me", headers=_bearer(fresh))
    assert me.status_code == 200, me.text


async def test_refresh_does_not_advance_the_epoch_or_drop_sockets(client, monkeypatch):
    """세대를 올리면 이 기기의 다른 토큰(소켓이 쥔 것 포함)이 스스로 끊긴다."""
    import binu_server.api.routers.auth as auth_router
    from binu_server.api.deps import manager

    await register(client, "bobby", "pw", "01000000012")
    token = await login(client, "bobby")
    ses = _claims(token)["ses"]

    dropped: list[str] = []

    async def _record_disconnect(username: str) -> None:
        dropped.append(username)

    monkeypatch.setattr(manager, "disconnect_all_sessions", _record_disconnect)
    monkeypatch.setattr(auth_router, "disconnect_normal_e2ee_sockets", _record_disconnect)

    resp = await client.post("/auth/refresh", headers=_bearer(token))

    assert resp.status_code == 200, resp.text
    assert await manager.get_session_epoch("bobby") == ses
    # 갱신 전 토큰도 계속 통한다 — 소켓은 다음 재접속 때까지 옛 토큰을 쥐고 있다.
    assert (await client.get("/friends", headers=_bearer(token))).status_code == 200
    assert dropped == []


async def test_expired_token_cannot_be_refreshed(client):
    await register(client, "carol", "pw", "01000000013")
    ses = _claims(await login(client, "carol"))["ses"]
    expired = _aged_token("carol", ses, age=timedelta(days=8), remaining=timedelta(minutes=-1))

    resp = await client.post("/auth/refresh", headers=_bearer(expired))

    assert resp.status_code == 401
    assert resp.json() == {"detail": "Token expired"}


async def test_superseded_token_cannot_be_refreshed(client):
    await register(client, "dave", "pw", "01000000014")
    first = await login(client, "dave")
    await login(client, "dave")

    resp = await client.post("/auth/refresh", headers=_bearer(first))

    assert resp.status_code == 401
    assert resp.json() == {"detail": SESSION_SUPERSEDED_DETAIL}


async def test_refresh_without_a_bearer_header_is_401(client):
    resp = await client.post("/auth/refresh")

    assert resp.status_code == 401
    assert resp.json() == {"detail": "Bearer token required"}


async def test_a_later_login_invalidates_the_refreshed_token_too(client):
    """갱신이 단일 세션 정책의 뒷문이 되면 안 된다."""
    await register(client, "erin", "pw", "01000000015")
    token = await login(client, "erin")
    refreshed = (await client.post("/auth/refresh", headers=_bearer(token))).json()["access_token"]

    second = await login(client, "erin")

    stale = await client.get("/friends", headers=_bearer(refreshed))
    assert stale.status_code == 401
    assert stale.json() == {"detail": SESSION_SUPERSEDED_DETAIL}
    again = await client.post("/auth/refresh", headers=_bearer(refreshed))
    assert again.status_code == 401
    assert again.json() == {"detail": SESSION_SUPERSEDED_DETAIL}
    assert (await client.get("/friends", headers=_bearer(second))).status_code == 200


async def test_refresh_for_a_missing_account_is_404(client):
    """계정 행이 없으면 줄 토큰도 없다. 앱은 404 를 구 서버로 보고 조용히 넘어간다."""
    ghost = _aged_token("ghost", 0, age=timedelta(days=1), remaining=timedelta(days=6))

    resp = await client.post("/auth/refresh", headers=_bearer(ghost))

    assert resp.status_code == 404
    assert resp.json() == {"detail": "not registered"}


def _lifetime_with_env(value: str | None) -> str:
    """새 프로세스에서 deps 를 import 해 토큰 수명(분)과 실제 발급 수명을 읽는다."""
    env = {k: v for k, v in os.environ.items() if k != "JWT_EXPIRE_MIN"}
    if value is not None:
        env["JWT_EXPIRE_MIN"] = value
    script = (
        "import jwt, os\n"
        "from binu_server.api.deps import JWT_EXPIRE_MIN, create_access_token\n"
        "c = jwt.decode(create_access_token('x'), os.environ['JWT_SECRET'], algorithms=['HS256'])\n"
        "print(JWT_EXPIRE_MIN, (c['exp'] - c['iat']) // 60)\n"
    )
    result = subprocess.run(
        [sys.executable, "-c", script],
        cwd=SERVER_ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def test_token_lifetime_defaults_to_thirty_days():
    # 운영 · 개발 .env 는 JWT_EXPIRE_MIN 을 두지 않는다 — 배포하면 이 기본값(30일 = 43200분)이
    # 그대로 적용된다. 기본값을 바꾸면 모든 사용자의 로그인 유지 기간이 바뀌므로 숫자로 못박는다.
    assert _lifetime_with_env(None) == "43200 43200"


def test_token_lifetime_can_be_shortened_by_env():
    # 응답의 expires_in_minutes 와 실제 발급 수명이 같은 값을 따라야 한다.
    assert _lifetime_with_env("5") == "5 5"
