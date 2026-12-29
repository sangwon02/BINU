"""Strict public-key boundary for the personal epoch body Signal namespace."""

import base64
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

PROFILE = "binu-chat-epoch-v1"
KeyId = Annotated[int, Field(strict=True, ge=1, le=0xFFFFFFFF)]


def canonical_base64(value: str, length: int) -> str:
    try:
        raw = base64.b64decode(value, validate=True)
    except ValueError as exc:
        raise ValueError("invalid base64") from exc
    if len(raw) != length or base64.b64encode(raw).decode("ascii") != value:
        raise ValueError("noncanonical key or invalid length")
    return value


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class OneTimePrekey(StrictModel):
    key_id: KeyId
    public_key_base64: str = Field(min_length=44, max_length=44)

    @field_validator("public_key_base64")
    @classmethod
    def public_key(cls, value: str) -> str:
        return canonical_base64(value, 32)


class SignedPrekey(OneTimePrekey):
    signature_base64: str = Field(min_length=88, max_length=88)
    timestamp_ms: int = Field(ge=0, le=9007199254740991)

    @field_validator("signature_base64")
    @classmethod
    def signature(cls, value: str) -> str:
        return canonical_base64(value, 64)


class EpochIdentityRequest(StrictModel):
    profile: Literal["binu-chat-epoch-v1"]
    identity_pub_base64: str = Field(min_length=44, max_length=44)

    @field_validator("identity_pub_base64")
    @classmethod
    def identity(cls, value: str) -> str:
        return canonical_base64(value, 32)


class EpochPrekeyUpload(EpochIdentityRequest):
    signed_prekey: SignedPrekey
    one_time_prekeys: list[OneTimePrekey] = Field(max_length=100)

    @model_validator(mode="after")
    def unique_ids(self):
        ids = [key.key_id for key in self.one_time_prekeys]
        if len(ids) != len(set(ids)):
            raise ValueError("duplicate one-time key ID")
        return self


class EpochPrekeyClaim(EpochIdentityRequest):
    request_id: str = Field(pattern=r"^[0-9a-f]{32}$", min_length=32, max_length=32)
    room_id: str = Field(min_length=1, max_length=96)

    @field_validator("room_id")
    @classmethod
    def room(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 96 or any(ord(c) < 32 or ord(c) == 127 for c in value):
            raise ValueError("invalid room ID")
        return value


class EpochPrekeyReset(StrictModel):
    profile: Literal["binu-chat-epoch-v1"]
    module_identity_pub_base64: str = Field(min_length=44, max_length=44)
    reset_id: str = Field(pattern=r"^[0-9a-f]{32}$", min_length=32, max_length=32)

    @field_validator("module_identity_pub_base64")
    @classmethod
    def module_identity(cls, value: str) -> str:
        return canonical_base64(value, 32)
