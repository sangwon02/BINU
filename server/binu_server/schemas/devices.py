"""디바이스/모듈 등록 스키마 — /devices/register."""

from pydantic import Field
from sqlmodel import SQLModel


class DeviceRegisterReq(SQLModel):
    device_name: str = Field(min_length=1, max_length=255)
    device_enc_public_key: str | None = None
    # 일반채팅 E2E 전용 디바이스 공개키 — 모듈 키(device_enc)와 별개, 모듈 없이도 등록.
    # 방키 ECIES wrap 수신용. optional 기본 None → legacy 클라이언트 무영향(additive).
    chat_enc_public_key: str | None = None
    phone_binding_public_key: str | None = None
    device_id: str | None = None
    # Phase 1 module-binding skeleton. Parsed as Optional so legacy clients
    # without firmware-side binding can still register, but once a client
    # supplies module_public_key_fingerprint the server MUST enforce
    # uniqueness/mismatch per the Phase 1 contract. Legacy-client acceptance
    # is governed by BINU_ENFORCE_MODULE_BINDING.
    module_id: str | None = None
    module_public_key_fingerprint: str | None = None
