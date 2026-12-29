"""HTTP-level integration harness for the BINU monolith (serverPostgres).

The monolith builds its async SQLAlchemy engine at import time (``database.py``)
and the live ``ConnectionManager`` reaches the sessionmaker through the
module-global ``AsyncSessionLocal`` / ``get_db`` rather than via FastAPI
``Depends``. So to drive the real ASGI app against a throwaway database we:

1. Build one in-memory aiosqlite engine with a single shared connection
   (``StaticPool`` + ``check_same_thread=False``) so every session sees the
   same in-memory DB for the lifetime of a test.
2. Create the v2 schema straight from the ORM metadata
   (``models.Base.metadata.create_all``) — the Postgres-only ALTER migrations
   in ``database.init_db`` are skipped; ``create_all`` is enough for sqlite.
3. Monkeypatch the sessionmaker everywhere it is *read*:
     - ``database.AsyncSessionLocal``  — backs ``database.get_db`` (the
       ``get_db`` object imported into ``serverPostgres`` is the same function
       and resolves this module global at call time).
     - ``serverPostgres.AsyncSessionLocal`` — used directly at one call site
       (``ConnectionManager._ensure_room_by_id``).
   ``ConnectionManager.__init__`` stores no sessionmaker of its own, so no
   instance attribute needs patching.
4. Drive the app with httpx's ASGITransport. httpx does NOT fire ASGI lifespan
   events, so the ``@app.on_event("startup")`` hook (which would call the real
   ``init_db`` against Postgres) never runs — exactly what we want.

JWT_SECRET / DATABASE_URL are already set by the repo-root ``tests/conftest.py``
before any server module imports, so importing ``serverPostgres`` is safe here.
"""

import httpx
import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server import app
from binu_server.api.routers import auth as auth_router
from binu_server.db import models
from binu_server.db import session as database
from binu_server.services.auth_tickets import login_tickets, reset_tickets, signup_tickets
from binu_server.services.phone_verification import store as phone_store


@pytest.fixture(autouse=True)
def _reset_auth_stores():
    """모듈 전역 인메모리 인증 스토어를 테스트마다 초기화(상태 누수 방지).

    휴대폰 인증 코드(발송·오입력 스로틀 포함)와 로그인/재설정/가입 티켓은 프로세스
    전역이라, 리셋하지 않으면 앞 테스트가 남긴 쿨다운·티켓이 뒤 테스트의 결과를 바꾼다.
    """
    for store in (phone_store, login_tickets, reset_tickets, signup_tickets):
        store.reset()
    auth_router._unproven_phones.clear()
    yield
    for store in (phone_store, login_tickets, reset_tickets, signup_tickets):
        store.reset()
    auth_router._unproven_phones.clear()


@pytest_asyncio.fixture
async def session_factory():
    """An in-memory sqlite ``async_sessionmaker`` with the v2 schema applied.

    A single shared connection (StaticPool) keeps every session pointed at the
    same in-memory database for the duration of the test, then it is disposed.
    """
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    async with engine.begin() as conn:
        await conn.run_sync(models.Base.metadata.create_all)

    factory = async_sessionmaker(
        engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )
    try:
        yield factory
    finally:
        await engine.dispose()


@pytest_asyncio.fixture
async def client(session_factory):
    """An httpx ``AsyncClient`` bound to the real ASGI app over sqlite.

    Patches the sessionmaker everywhere the monolith reads it, restores the
    originals on teardown, and exposes the sqlite ``session_factory`` on the
    client as ``client.session_factory`` for direct DB assertions.
    """
    original_db_local = database.AsyncSessionLocal

    database.AsyncSessionLocal = session_factory

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
        ac.session_factory = session_factory
        try:
            yield ac
        finally:
            database.AsyncSessionLocal = original_db_local
