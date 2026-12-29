"""Read-only access to the authenticated account's fixed secret."""

from sqlalchemy import select

from binu_server.db.account_secrets import ACCOUNT_SECRET_BYTES
from binu_server.db.models import AccountSecret, User
from binu_server.db.session import get_db


async def read_account_secret(username: str, secret_version: int) -> bytes | None:
    async with get_db() as db:
        secret = (
            await db.execute(
                select(AccountSecret.secret)
                .join(User, User.username == AccountSecret.username)
                .where(
                    AccountSecret.username == username,
                    AccountSecret.secret_version == secret_version,
                )
            )
        ).scalar_one_or_none()
    if not isinstance(secret, bytes) or len(secret) != ACCOUNT_SECRET_BYTES:
        return None
    return secret
