"""Fixed account secret: authenticated reads, atomic provisioning, no repair."""

import base64
from contextlib import asynccontextmanager

import pytest
from sqlalchemy import delete, inspect, select, text, update
from sqlalchemy.ext.asyncio import create_async_engine

from binu_server.api.deps import create_access_token, manager
from binu_server.db import account_secrets, models
from binu_server.db import session as database
from binu_server.db.account_secrets import provision_existing_account_secrets

from .test_auth_endpoints import login, register


async def _register(client, username="alice", phone="01000008001"):
    response = await register(client, username, "pw", phone)
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


async def _get(client, headers, version=1, **kwargs):
    return await client.get(f"/me/account-secret/{version}", headers=headers, **kwargs)


async def test_secret_is_fixed_private_and_bound_to_authenticated_account(client):
    alice = await _register(client)
    bob = await _register(client, "bobby", "01000008002")
    first = await _get(client, alice)
    assert first.status_code == 200
    body = first.json()
    assert set(body) == {"username", "secret_version", "account_secret_base64"}
    assert body["username"] == "alice"
    assert body["secret_version"] == 1
    secret = base64.b64decode(body["account_secret_base64"], validate=True)
    assert len(secret) == 32
    assert first.headers["cache-control"] == "no-store"
    assert first.headers["pragma"] == "no-cache"
    assert (await _get(client, alice)).json() == body
    # A query parameter cannot select someone else's account.
    other = await _get(client, bob, params={"username": "alice"})
    assert other.json()["username"] == "bobby"
    assert other.json()["account_secret_base64"] != body["account_secret_base64"]
    profile = await client.get("/me", headers=alice)
    assert "account_secret_base64" not in profile.json()
    assert body["account_secret_base64"] not in profile.text
    async with client.session_factory() as db:
        stored = await db.get(models.AccountSecret, ("alice", 1))
        user = await db.get(models.User, "alice")
        assert stored.secret == secret
        assert "secret=" not in repr(stored)
        assert "secret" not in stored.model_dump()
        assert "secret" not in user.model_dump()


async def test_login_password_reset_and_session_changes_preserve_secret(client):
    original_headers = await _register(client)
    original = (await _get(client, original_headers)).json()
    token = await login(client, "alice")
    stale = await _get(client, original_headers)
    assert stale.status_code == 401
    assert stale.json()["detail"] == "session superseded"
    headers = {"Authorization": f"Bearer {token}"}
    assert (await _get(client, headers)).json() == original
    assert await manager.set_password("alice", "new-password")
    token = await login(client, "alice", "new-password")
    assert (await _get(client, {"Authorization": f"Bearer {token}"})).json() == original


@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer invalid"}])
async def test_secret_requires_authentication(client, headers):
    response = await _get(client, headers)
    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"


async def test_unknown_account_and_versions_do_not_provision(client):
    headers = await _register(client)
    version = await _get(client, headers, 2)
    assert version.status_code == 404
    assert version.json() == {"detail": "account_secret_version_not_found"}
    unknown = await _get(client, {"Authorization": f"Bearer {create_access_token('missing')}"})
    assert unknown.status_code == 409
    assert unknown.json() == {"detail": "account_secret_unavailable"}
    async with client.session_factory() as db:
        assert len((await db.execute(select(models.AccountSecret))).scalars().all()) == 1


@pytest.mark.parametrize("version", [0, -1, 4294967296, "bad"])
async def test_rejects_invalid_version(client, version):
    headers = await _register(client)
    assert (await _get(client, headers, version)).status_code == 422


@pytest.mark.parametrize("damage", [None, b"", b"short", bytes(33)])
async def test_missing_or_malformed_secret_is_never_replaced(client, damage):
    headers = await _register(client)
    async with client.session_factory() as db:
        if damage is None:
            await db.execute(delete(models.AccountSecret))
        else:
            await db.execute(update(models.AccountSecret).values(secret=damage))
        await db.commit()
    for _ in range(2):
        response = await _get(client, headers)
        assert response.status_code == 409
        assert response.json() == {"detail": "account_secret_unavailable"}
        assert response.headers["cache-control"] == "no-store"
    async with client.session_factory() as db:
        row = await db.get(models.AccountSecret, ("alice", 1))
        assert row is None if damage is None else row.secret == damage


async def test_registration_secret_failure_rolls_back_user(client, monkeypatch):
    def failed_rng(_size):
        raise OSError("test entropy unavailable")

    monkeypatch.setattr(account_secrets.secrets, "token_bytes", failed_rng)
    with pytest.raises(OSError, match="test entropy unavailable"):
        await manager.register_user("alice", "pw", phone="01000008001")
    async with client.session_factory() as db:
        assert await db.get(models.User, "alice") is None
        assert await db.get(models.AccountSecret, ("alice", 1)) is None


async def _migrate(session_factory, *, first_install=False):
    async with session_factory.kw["bind"].begin() as conn:
        await conn.run_sync(provision_existing_account_secrets, first_install=first_install)


async def test_initial_migration_is_once_only_preserves_existing_keys(client):
    headers = await _register(client)
    original = (await _get(client, headers)).json()
    async with client.session_factory() as db:
        db.add(models.User(username="legacy", password="existing-hash"))
        db.add(models.User(username="damaged", password="existing-hash"))
        await db.flush()
        db.add(models.AccountSecret(username="damaged", secret_version=1, secret=b"short"))
        await db.commit()
    await _migrate(client.session_factory, first_install=True)
    assert (await _get(client, headers)).json() == original
    async with client.session_factory() as db:
        legacy = await db.get(models.AccountSecret, ("legacy", 1))
        assert len(legacy.secret) == 32
        assert (await db.get(models.AccountSecret, ("damaged", 1))).secret == b"short"
        await db.execute(
            delete(models.AccountSecret).where(models.AccountSecret.username == "legacy")
        )
        db.add(models.User(username="after-migration", password="existing-hash"))
        await db.commit()
    await _migrate(client.session_factory)
    async with client.session_factory() as db:
        assert await db.get(models.AccountSecret, ("legacy", 1)) is None
        assert await db.get(models.AccountSecret, ("after-migration", 1)) is None
        assert (await db.get(models.AccountSecret, ("damaged", 1))).secret == b"short"
        assert len((await db.execute(select(models.AccountSecretMigration))).scalars().all()) == 1


async def test_failed_migration_rolls_back_all_keys_and_completion_marker(client, monkeypatch):
    async with client.session_factory() as db:
        db.add(models.User(username="legacy-a", password="existing-hash"))
        db.add(models.User(username="legacy-b", password="existing-hash"))
        await db.commit()
    original_rng = account_secrets.secrets.token_bytes
    calls = 0

    def failing_second_rng(size):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise OSError("test entropy unavailable")
        return original_rng(size)

    monkeypatch.setattr(account_secrets.secrets, "token_bytes", failing_second_rng)
    with pytest.raises(OSError, match="test entropy unavailable"):
        await _migrate(client.session_factory, first_install=True)
    async with client.session_factory() as db:
        assert not (await db.execute(select(models.AccountSecret))).scalars().all()
        assert not (await db.execute(select(models.AccountSecretMigration))).scalars().all()
    monkeypatch.setattr(account_secrets.secrets, "token_bytes", original_rng)
    await _migrate(client.session_factory, first_install=True)
    async with client.session_factory() as db:
        rows = (await db.execute(select(models.AccountSecret))).scalars().all()
        assert len(rows) == 2
        assert rows[0].secret != rows[1].secret


async def test_lost_completion_marker_cannot_reprovision_missing_key(client):
    headers = await _register(client)
    await _migrate(client.session_factory, first_install=True)
    async with client.session_factory() as db:
        await db.execute(delete(models.AccountSecretMigration))
        await db.execute(delete(models.AccountSecret))
        await db.commit()
    with pytest.raises(RuntimeError, match="marker missing"):
        await _migrate(client.session_factory)
    assert (await _get(client, headers)).status_code == 409


async def test_account_deletion_cascades_secret_with_fk_enforced(client):
    await _register(client)
    async with client.session_factory() as db:
        await db.execute(text("PRAGMA foreign_keys = ON"))
        await db.execute(delete(models.User).where(models.User.username == "alice"))
        await db.commit()
        assert await db.get(models.AccountSecret, ("alice", 1)) is None


async def test_real_startup_provisions_legacy_once_and_fails_on_partial_restore(monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    monkeypatch.setattr(database, "engine", engine)
    monkeypatch.setattr(database, "IS_SQLITE", True)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(models.User.__table__.create)
            await conn.execute(
                models.User.__table__.insert().values(username="legacy", password="hash")
            )
        await database.init_db()
        async with engine.begin() as conn:
            original = (await conn.execute(select(models.AccountSecret.secret))).scalar_one()
        await database.init_db()
        async with engine.begin() as conn:
            assert (
                await conn.execute(select(models.AccountSecret.secret))
            ).scalar_one() == original
            await conn.execute(delete(models.AccountSecretMigration))
            await conn.execute(delete(models.AccountSecret))
        with pytest.raises(RuntimeError, match="marker missing"):
            await database.init_db()
        async with engine.begin() as conn:
            assert not (await conn.execute(select(models.AccountSecret))).all()
            await conn.run_sync(models.AccountSecretMigration.__table__.drop)
        with pytest.raises(RuntimeError, match="schema requires recovery"):
            await database.init_db()
    finally:
        await engine.dispose()


async def test_initial_startup_failure_rolls_back_new_schema_and_can_retry(monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    monkeypatch.setattr(database, "engine", engine)
    monkeypatch.setattr(database, "IS_SQLITE", True)
    original_rng = account_secrets.secrets.token_bytes

    def failed_rng(_size):
        raise OSError("test entropy unavailable")

    try:
        async with engine.begin() as conn:
            await conn.run_sync(models.User.__table__.create)
            await conn.execute(
                models.User.__table__.insert().values(username="legacy", password="hash")
            )
        monkeypatch.setattr(account_secrets.secrets, "token_bytes", failed_rng)
        with pytest.raises(OSError, match="test entropy unavailable"):
            await database.init_db()
        async with engine.begin() as conn:
            assert not await conn.run_sync(lambda sync: inspect(sync).has_table("account_secrets"))
            assert not await conn.run_sync(
                lambda sync: inspect(sync).has_table("account_secret_migrations")
            )
            assert (await conn.execute(select(models.User.username))).scalar_one() == "legacy"
        monkeypatch.setattr(account_secrets.secrets, "token_bytes", original_rng)
        await database.init_db()
        async with engine.begin() as conn:
            assert len((await conn.execute(select(models.AccountSecret.secret))).scalar_one()) == 32
    finally:
        await engine.dispose()


async def test_postgres_startup_locks_before_inspection_and_schema_creation(monkeypatch):
    events = []

    class Connection:
        async def execute(self, statement):
            events.append(str(statement))

        async def run_sync(self, function, **kwargs):
            events.append(function.__name__)
            return True

    class Engine:
        @asynccontextmanager
        async def begin(self):
            yield Connection()

    monkeypatch.setattr(database, "engine", Engine())
    monkeypatch.setattr(database, "IS_SQLITE", False)
    await database.init_db()
    assert events[0] == "SELECT pg_advisory_xact_lock(1112100437, 1)"
    assert events.index("is_account_secret_first_install") < events.index("create_all")
    assert events.index("create_all") < events.index("provision_existing_account_secrets")
