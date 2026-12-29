"""Public-only body prekeys isolated from legacy Signal prekeys.

Immutable rows preserve assigned and retired OPK IDs across upload retries.
Identity bytes namespace IDs so a registered identity rotation can restart them.
"""

from sqlalchemy import BigInteger, Index, UniqueConstraint
from sqlmodel import Field, SQLModel


class EpochSignedPrekey(SQLModel, table=True):
    __tablename__ = "epoch_body_signed_prekeys"
    id: int | None = Field(default=None, primary_key=True)
    user_id: str = Field(max_length=100)
    identity_pub_base64: str = Field(max_length=44)
    key_id: int = Field(sa_type=BigInteger)
    public_key_base64: str = Field(max_length=44)
    signature_base64: str = Field(max_length=88)
    timestamp_ms: int = Field(sa_type=BigInteger)
    __table_args__ = (
        UniqueConstraint("user_id", "identity_pub_base64", "key_id", name="uq_epoch_body_spk"),
    )


class EpochOneTimePrekey(SQLModel, table=True):
    __tablename__ = "epoch_body_one_time_prekeys"
    id: int | None = Field(default=None, primary_key=True)
    user_id: str = Field(max_length=100)
    identity_pub_base64: str = Field(max_length=44)
    key_id: int = Field(sa_type=BigInteger)
    signed_prekey_id: int = Field(sa_type=BigInteger)
    public_key_base64: str = Field(max_length=44)
    available: bool = Field(default=True)
    requestor_id: str | None = Field(default=None, max_length=100)
    request_id: str | None = Field(default=None, max_length=32)
    room_id: str | None = Field(default=None, max_length=96)
    __table_args__ = (
        UniqueConstraint("user_id", "identity_pub_base64", "key_id", name="uq_epoch_body_opk"),
        UniqueConstraint(
            "user_id",
            "identity_pub_base64",
            "requestor_id",
            "request_id",
            name="uq_epoch_body_claim",
        ),
        Index("idx_epoch_body_available", "user_id", "identity_pub_base64", "available"),
    )


class EpochPrekeyRecovery(SQLModel, table=True):
    """Per-account key-ID floor after a module reset; old rows remain tombstones."""

    __tablename__ = "epoch_body_prekey_recovery"
    user_id: str = Field(max_length=100, primary_key=True)
    identity_pub_base64: str = Field(max_length=44, primary_key=True)
    next_key_id: int = Field(default=1, sa_type=BigInteger)
    last_reset_id: str | None = Field(default=None, max_length=32)
