"""Opaque personal ciphertext inbox; acknowledged rows retain only retry metadata."""

from datetime import datetime, timezone

from sqlalchemy import DateTime, Index, Text, UniqueConstraint, text
from sqlmodel import Field, SQLModel


class EpochMessage(SQLModel, table=True):
    __tablename__ = "epoch_messages"
    id: int | None = Field(default=None, primary_key=True)
    receipt_id: str = Field(max_length=32, unique=True)
    sender_id: str = Field(max_length=100)
    recipient_id: str = Field(max_length=100)
    room_id: str = Field(max_length=35)
    delivery_id: str = Field(max_length=32)
    content_hash: str = Field(max_length=64)
    envelope_base64: str | None = Field(default=None, sa_type=Text)
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(timezone.utc), sa_type=DateTime(timezone=True)
    )
    __table_args__ = (
        UniqueConstraint("sender_id", "delivery_id", name="uq_epoch_message_delivery"),
        Index(
            "idx_epoch_message_inbox",
            "recipient_id",
            "id",
            postgresql_where=text("envelope_base64 IS NOT NULL"),
            sqlite_where=text("envelope_base64 IS NOT NULL"),
        ),
    )
