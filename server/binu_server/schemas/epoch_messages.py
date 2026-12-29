"""Transport metadata only: the body and control cryptography belong to clients."""

import base64
from typing import Literal

from pydantic import Field, field_validator

from binu_server.schemas.epoch_prekeys import StrictModel

MAX_ENVELOPE_BYTES = 128 * 1024


class EpochMessageSend(StrictModel):
    recipient_id: str = Field(min_length=1, max_length=100)
    room_id: str = Field(pattern=r"^se_[0-9a-f]{32}$", min_length=35, max_length=35)
    delivery_id: str = Field(pattern=r"^[0-9a-f]{32}$", min_length=32, max_length=32)
    envelope_base64: str = Field(min_length=4, max_length=4 * ((MAX_ENVELOPE_BYTES + 2) // 3))

    @field_validator("envelope_base64")
    @classmethod
    def envelope(cls, value: str) -> str:
        try:
            raw = base64.b64decode(value, validate=True)
        except ValueError as exc:
            raise ValueError("invalid envelope") from exc
        if not 1 <= len(raw) <= MAX_ENVELOPE_BYTES or base64.b64encode(raw).decode() != value:
            raise ValueError("invalid envelope")
        return value


class EpochControlSend(StrictModel):
    kind: Literal["control"]
    to_user_id: str = Field(min_length=1, max_length=100)
    payload: dict
