"""Immutable account secret provisioning; read paths never call these functions."""

import secrets

from sqlalchemy import inspect, select, text

from binu_server.db.models import AccountSecret, AccountSecretMigration, User

ACCOUNT_SECRET_VERSION = 1
ACCOUNT_SECRET_BYTES = 32
_MIGRATION_ID = "account-secret-v1-initial-provision"


def new_account_secret(username: str) -> AccountSecret:
    return AccountSecret(
        username=username,
        secret_version=ACCOUNT_SECRET_VERSION,
        secret=secrets.token_bytes(ACCOUNT_SECRET_BYTES),
    )


def is_account_secret_first_install(sync_conn) -> bool:
    """Inspect before create_all so a lost completion marker cannot look new."""
    inspector = inspect(sync_conn)
    has_keys = inspector.has_table("account_secrets")
    has_marker = inspector.has_table("account_secret_migrations")
    if has_keys != has_marker:
        raise RuntimeError("account secret schema requires recovery")
    return not has_keys


def provision_existing_account_secrets(sync_conn, *, first_install: bool = False) -> None:
    """Run once inside init_db's transaction, including the completion marker.

    A missing/corrupt key after this migration is a recovery error, never a
    reason to replace the value that old messages need. The marker must be
    backed up/restored together with users and account_secrets.
    """
    if sync_conn.dialect.name == "postgresql":
        # Serialize startup workers before they check the persistent marker.
        sync_conn.execute(text("SELECT pg_advisory_xact_lock(1112100437, 1)"))
    marker = AccountSecretMigration.__table__
    if sync_conn.execute(
        select(marker.c.migration_id).where(marker.c.migration_id == _MIGRATION_ID)
    ).first():
        return
    if not first_install:
        raise RuntimeError("account secret migration marker missing; recovery required")

    users = User.__table__
    keys = AccountSecret.__table__
    # Provision only the pre-existing accounts at initial deployment. Bounded
    # pages keep startup memory independent of account count.
    last_username = None
    while True:
        query = select(users.c.username).order_by(users.c.username).limit(1000)
        if last_username is not None:
            query = query.where(users.c.username > last_username)
        usernames = sync_conn.execute(query).scalars().all()
        if not usernames:
            break
        for username in usernames:
            exists = sync_conn.execute(
                select(keys.c.username).where(
                    keys.c.username == username,
                    keys.c.secret_version == ACCOUNT_SECRET_VERSION,
                )
            ).first()
            if exists:
                continue
            key = new_account_secret(username)
            sync_conn.execute(
                keys.insert().values(
                    username=username, secret_version=key.secret_version, secret=key.secret
                )
            )
        last_username = usernames[-1]
    sync_conn.execute(marker.insert().values(migration_id=_MIGRATION_ID))
