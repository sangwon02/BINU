"""정상 채팅 Signal Protocol 라우터 테스트 harness.

integration/conftest.py 의 패턴을 재사용하되, phone_verification 자동 리셋과
독립적으로 동작한다(정상 채팅 라우터는 SMS 게이트를 거치지 않음). 각 테스트는
in-memory aiosqlite DB 위에서 실제 ASGI 앱을 구동한다.

`register_user` 헬퍼는 SMS 인증 게이트를 통과한 뒤 회원가입해 Bearer 토큰을
반환한다(가입 응답에 토큰이 실려 온다) — 정상 채팅 엔드포인트 대부분이 인증을
요구하므로 공용 헬퍼로 둔다.
"""

from __future__ import annotations

import base64
import os
from pathlib import Path

import httpx
import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

os.environ.setdefault("JWT_SECRET", "test-secret-do-not-use-in-prod")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://u:p@localhost/testdb")
os.environ.setdefault("SMS_MODE", "mock")
# 로그인 2단계를 통과하려면 인증번호를 응답(dev_code)으로 받아야 한다 — 이 노출은
# SMS_MODE 와 분리된 명시적 플래그다(tests/conftest.py 주석 참고).
os.environ.setdefault("BINU_EXPOSE_DEV_SMS_CODE", "1")
os.environ.setdefault("PUSH_MODE", "mock")

# 정상 채팅 미디어 로컬 백엔드 격리용 임시 루트.
_TMP_MEDIA_ROOT = Path(__file__).resolve().parent / "_media_root"
os.environ.setdefault("BINU_MEDIA_BACKEND", "local")
os.environ.setdefault("BINU_MEDIA_ROOT", str(_TMP_MEDIA_ROOT))

from binu_server import app  # noqa: E402
from binu_server.db import models  # noqa: E402  -- 메타데이터 등록
from binu_server.db import normal_e2ee as _  # noqa: E402,F401 -- 신규 모델 metadata 등록
from binu_server.db import session as database  # noqa: E402
from binu_server.services.phone_verification import store as phone_store  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_phone_store():
    phone_store.reset()
    yield
    phone_store.reset()


@pytest_asyncio.fixture
async def session_factory():
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    async with engine.begin() as conn:
        await conn.run_sync(models.Base.metadata.create_all)

    factory = async_sessionmaker(
        engine, class_=AsyncSession, expire_on_commit=False, autoflush=False
    )
    try:
        yield factory
    finally:
        await engine.dispose()


@pytest_asyncio.fixture
async def client(session_factory):
    original_db_local = database.AsyncSessionLocal
    database.AsyncSessionLocal = session_factory
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
        ac.session_factory = session_factory
        try:
            yield ac
        finally:
            database.AsyncSessionLocal = original_db_local


# --------------------------------------------------------------------------- #
# 공용 헬퍼 — 픽스처로 제공하면 각 테스트가 `from ... import` 없이 사용 가능.
# --------------------------------------------------------------------------- #


async def _do_register(
    client: httpx.AsyncClient, username: str, password: str, phone: str
) -> str:
    req = await client.post("/auth/sms/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    code = req.json()["dev_code"]
    ver = await client.post("/auth/sms/verify", json={"phone": phone, "code": code})
    assert ver.status_code == 200, ver.text
    reg = await client.post(
        "/register",
        json={"username": username, "password": password, "phone": phone},
    )
    assert reg.status_code == 200, reg.text
    body = reg.json()
    assert body["status"] == "CREATED", body
    # 가입 응답이 토큰을 함께 준다(방금 SMS 인증을 마쳤으므로). /login 은 이제 티켓만
    # 주는 2단계라 여기서 왕복을 세 번 더 할 이유가 없다 — 로그인 경로 자체는
    # tests/integration/test_auth_recovery.py 가 덮는다.
    return body["access_token"]


@pytest.fixture
def register_user():
    """SMS 인증 → 회원가입 → 토큰. 픽스처 형태로 노출."""

    async def _register(
        client: httpx.AsyncClient, username: str, password: str, phone: str
    ) -> str:
        return await _do_register(client, username, password, phone)

    return _register


@pytest.fixture
def auth_headers():
    def _headers(token: str) -> dict:
        return {"Authorization": f"Bearer {token}"}

    return _headers


@pytest.fixture
def b64():
    def _b64(raw: bytes) -> str:
        return base64.b64encode(raw).decode("ascii")

    return _b64
