"""devices/keys 라우터: /devices/register, /devices/binding, /keys/*."""

from fastapi import APIRouter, Header, HTTPException
from sqlalchemy import select

from binu_server.api.deps import get_current_username, manager, verify_token
from binu_server.db.models import Device
from binu_server.db.session import AsyncSessionLocal
from binu_server.schemas import DeviceRegisterReq

router = APIRouter()


@router.post("/devices/register")
async def register_device(
    body: DeviceRegisterReq, authorization: str | None = Header(default=None)
):
    current_user = await get_current_username(authorization)
    device = await manager.register_device(current_user, body)
    return {
        "device_id": device.device_id,
        "user_id": device.username,
        "device_name": device.device_name,
        "module_id": device.module_id,
        "module_public_key_fingerprint": device.module_public_key_fingerprint,
        "bound_at": device.bound_at.isoformat() if device.bound_at else None,
    }


@router.get("/keys/{device_id}")
async def get_device_public_key(device_id: str, authorization: str | None = Header(default=None)):
    await get_current_username(authorization)
    device = await manager.get_device_public_key(device_id)
    return {
        "device_id": device.device_id,
        "user_id": device.username,
        "device_enc_public_key": device.device_enc_public_key,
        "chat_enc_public_key": device.chat_enc_public_key,
        "phone_binding_public_key": device.phone_binding_public_key,
    }


@router.get("/keys/by-user/{username}")
async def get_active_user_device_public_key(
    username: str, authorization: str | None = Header(default=None)
):
    await get_current_username(authorization)
    device = await manager.get_active_device_public_key(username)
    return {
        "device_id": device.device_id,
        "user_id": device.username,
        "device_enc_public_key": device.device_enc_public_key,
        "chat_enc_public_key": device.chat_enc_public_key,
        "phone_binding_public_key": device.phone_binding_public_key,
    }


@router.delete("/devices/binding")
async def reset_device_binding(authorization: str | None = Header(default=None)):
    """Dev-only: clear module binding fingerprint for the authenticated user's device."""
    username = verify_token(authorization)
    async with AsyncSessionLocal() as session:
        result = await session.execute(select(Device).where(Device.username == username))
        device = result.scalar_one_or_none()
        if device is None:
            raise HTTPException(status_code=404, detail="Device not found")
        device.module_public_key_fingerprint = None
        await session.commit()
    return {"status": "ok", "message": "Module binding cleared"}
