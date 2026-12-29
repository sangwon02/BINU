"""PC 비누 · 연결 기기 API (`/v2/normal/*`). 2026-11-24 신설.

구형 앱이 쓰는 `/identity` · `/prekeys` · `/messages` 는 그대로 두고, 기기별 주소가 필요한
신형 앱과 PC 는 여기를 쓴다. `BINU_PC_ENABLED=1` 이 아니면 전부 404 다(운영은 아직 끔).
"""

from __future__ import annotations

import os

from fastapi import APIRouter, Depends, Header, HTTPException
from sqlalchemy import delete, select

from binu_server.api.deps import get_current_session, get_current_username
from binu_server.api.routers.normal_e2ee.prekeys import load_legacy_bundle
from binu_server.db import session as _db_session
from binu_server.db.normal_devices import (
    PHONE_DEVICE_ID,
    DeviceOneTimePrekey,
    DeviceSignedPrekey,
    NormalDevice,
)
from binu_server.db.normal_e2ee import NormalIdentity
from binu_server.helpers import now_utc
from binu_server.schemas.normal_devices import DeviceListsReq, PhoneDeviceRegisterReq
from binu_server.schemas.normal_e2ee import PrekeyUploadReq
from binu_server.security.pc_tokens import is_pc_token
from binu_server.security.prekey_signature import verify_signed_prekey
from binu_server.services.normal_devices import (
    load_device_list,
    load_former_pcs,
    resolve_pc_token,
)


def require_pc_enabled() -> None:
    if os.getenv("BINU_PC_ENABLED") != "1":
        raise HTTPException(status_code=404, detail="Not Found")


router = APIRouter(prefix="/v2/normal", dependencies=[Depends(require_pc_enabled)])


async def require_pc_device(authorization: str | None) -> NormalDevice:
    """PC 토큰만 받는다. 해제 · 만료 · 휴대폰 재로그인이면 401."""
    token = _bearer(authorization)
    async with _db_session.AsyncSessionLocal() as db:
        row = await resolve_pc_token(db, token)
    if row is None:
        raise HTTPException(status_code=401, detail="pc link invalid")
    return row


async def require_principal(authorization: str | None) -> tuple[str, str]:
    """요청한 기기 (user_id, device_id). PC 토큰이면 그 PC, 아니면 휴대폰 JWT."""
    if is_pc_token(_bearer(authorization)):
        row = await require_pc_device(authorization)
        return row.user_id, row.device_id
    username, _ = await get_current_session(authorization)
    return username, PHONE_DEVICE_ID


async def device_or_phone(authorization: str | None) -> tuple[str, str]:
    """휴대폰 토큰, 또는 PC 비누 토큰(서버 PC 기능이 켜져 있을 때만). (user_id, device_id)."""
    if os.getenv("BINU_PC_ENABLED") == "1":
        return await require_principal(authorization)
    return await get_current_username(authorization), PHONE_DEVICE_ID


async def me_or_pc(authorization: str | None) -> str:
    """`device_or_phone` 에서 사람만 — 친구 · 미디어 주소에서 쓴다."""
    return (await device_or_phone(authorization))[0]


def _bearer(authorization: str | None) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Bearer token required")
    return authorization[7:].strip()


@router.put("/devices/phone")
async def register_normal_phone_device(
    body: PhoneDeviceRegisterReq, authorization: str | None = Header(default=None)
):
    username, epoch = await get_current_session(authorization)
    if epoch is None:
        raise HTTPException(status_code=404, detail="User not found")
    async with _db_session.AsyncSessionLocal() as db:
        identity = await db.get(NormalIdentity, username)
        if identity is None or identity.identity_pub_base64 != body.identity_pub_base64:
            raise HTTPException(status_code=409, detail="identity mismatch")
        row = await db.get(NormalDevice, (username, PHONE_DEVICE_ID))
        if row is None:
            db.add(
                NormalDevice(
                    user_id=username,
                    device_id=PHONE_DEVICE_ID,
                    kind="phone",
                    bound_session_epoch=epoch,
                )
            )
        else:
            row.bound_session_epoch = epoch
            row.revoked_at = None
            row.last_seen_at = now_utc()
        await db.commit()
        return await load_device_list(db, username)


@router.get("/users/{user_id}/devices")
async def get_normal_device_list(user_id: str, authorization: str | None = Header(default=None)):
    await require_principal(authorization)
    async with _db_session.AsyncSessionLocal() as db:
        result = await load_device_list(db, user_id)
        if result is None:
            raise HTTPException(status_code=404, detail="user not found")
        return {**result, "former_devices": await load_former_pcs(db, result)}


@router.get("/read-cursors")
async def get_read_cursors(authorization: str | None = Header(default=None)):
    """일반 1:1 읽음 커서 — 내가 읽은 것(reader = 나)과 상대가 나와의 대화를 읽은 것(peer = 나).

    `groups` 는 내가 들어 있는 일반 단톡의 멤버별 읽은 곳이다(2026-12-10).
    기기 소켓의 `read_cursor` 알림을 놓친 동안(꺼짐 · 재연결)의 몫을 붙을 때 한 번 맞춘다.
    """
    from binu_server.services.normal_read_cursors import list_for, list_groups_for

    username, _ = await require_principal(authorization)
    return {"items": await list_for(username), "groups": await list_groups_for(username)}


@router.post("/device-lists")
async def get_normal_device_lists(
    body: DeviceListsReq, authorization: str | None = Header(default=None)
):
    await require_principal(authorization)
    lists = []
    async with _db_session.AsyncSessionLocal() as db:
        for user_id in dict.fromkeys(body.user_ids):  # 순서 유지 중복 제거
            result = await load_device_list(db, user_id)
            if result is not None:
                lists.append(result)
    return {"lists": lists}


@router.get("/users/{user_id}/devices/{device_id}/prekeys")
async def get_normal_device_bundle(
    user_id: str, device_id: str, authorization: str | None = Header(default=None)
):
    """그 기기와 처음 세션을 열 때 쓰는 번들. OPK 는 하나 꺼내면 사라진다."""
    await require_principal(authorization)
    if device_id == PHONE_DEVICE_ID:
        # shortcut: 휴대폰은 기존 prekey 재고를 구형 앱과 같이 쓴다 — 재고가 자주 바닥나면 기기용 재고를 따로 둔다.
        bundle = await load_legacy_bundle(user_id)
        return {**bundle, "device_id": PHONE_DEVICE_ID}
    async with _db_session.AsyncSessionLocal() as db:
        listed = await load_device_list(db, user_id)
        device = next(
            (d for d in (listed or {}).get("devices", []) if d["device_id"] == device_id), None
        )
        if device is None:
            raise HTTPException(status_code=404, detail="device not found")
        signed = (
            await db.execute(
                select(DeviceSignedPrekey)
                .where(
                    DeviceSignedPrekey.user_id == user_id,
                    DeviceSignedPrekey.device_id == device_id,
                    DeviceSignedPrekey.is_current.is_(True),
                )
                .order_by(DeviceSignedPrekey.uploaded_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if signed is None:
            raise HTTPException(status_code=404, detail="signed prekey not uploaded")
        one_time = None
        candidate = (
            await db.execute(
                select(DeviceOneTimePrekey)
                .where(
                    DeviceOneTimePrekey.user_id == user_id,
                    DeviceOneTimePrekey.device_id == device_id,
                )
                .order_by(DeviceOneTimePrekey.uploaded_at.asc(), DeviceOneTimePrekey.id.asc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if candidate is not None:
            popped = await db.execute(
                delete(DeviceOneTimePrekey).where(DeviceOneTimePrekey.id == candidate.id)
            )
            if getattr(popped, "rowcount", 1) == 1:
                one_time = {
                    "key_id": candidate.key_id,
                    "public_key_base64": candidate.public_key_base64,
                }
            await db.commit()
    return {
        "user_id": user_id,
        "device_id": device_id,
        "identity_pub_base64": device["identity_pub_base64"],
        "device_certificate": device.get("device_certificate"),
        "certificate_expires_ms": device.get("certificate_expires_ms"),
        "signed_prekey": {
            "key_id": signed.key_id,
            "public_key_base64": signed.public_key_base64,
            "signature_base64": signed.signature_base64,
            "timestamp_ms": signed.timestamp_ms,
        },
        "one_time_prekey": one_time,
    }


@router.put("/devices/self/keys")
async def upload_normal_device_keys(
    body: PrekeyUploadReq, authorization: str | None = Header(default=None)
):
    """PC 가 자기 SPK · OPK 를 올린다. 휴대폰은 기존 `/prekeys/upload` 를 그대로 쓴다."""
    pc = await require_pc_device(authorization)
    if not verify_signed_prekey(
        identity_pub_base64=pc.identity_pub_base64 or "",
        signed_prekey_pub_base64=body.signed_prekey_pub_base64,
        signature_base64=body.signed_prekey_signature_base64,
    ):
        raise HTTPException(status_code=400, detail="signed prekey signature invalid")
    async with _db_session.AsyncSessionLocal() as db:
        rows = list(
            (
                await db.execute(
                    select(DeviceSignedPrekey).where(
                        DeviceSignedPrekey.user_id == pc.user_id,
                        DeviceSignedPrekey.device_id == pc.device_id,
                    )
                )
            ).scalars()
        )
        for row in rows:
            row.is_current = False
        match = next((r for r in rows if r.key_id == body.signed_prekey_key_id), None)
        if match is None:
            match = DeviceSignedPrekey(
                user_id=pc.user_id, device_id=pc.device_id, key_id=body.signed_prekey_key_id
            )
            db.add(match)
        match.public_key_base64 = body.signed_prekey_pub_base64
        match.signature_base64 = body.signed_prekey_signature_base64
        match.timestamp_ms = body.signed_prekey_timestamp_ms
        match.is_current = True
        match.uploaded_at = now_utc()
        existing = set(
            (
                await db.execute(
                    select(DeviceOneTimePrekey.key_id).where(
                        DeviceOneTimePrekey.user_id == pc.user_id,
                        DeviceOneTimePrekey.device_id == pc.device_id,
                    )
                )
            ).scalars()
        )
        for otp in body.one_time_prekeys:
            if otp.key_id not in existing:
                existing.add(otp.key_id)
                db.add(
                    DeviceOneTimePrekey(
                        user_id=pc.user_id,
                        device_id=pc.device_id,
                        key_id=otp.key_id,
                        public_key_base64=otp.public_key_base64,
                    )
                )
        await db.commit()
    return {"status": "ok", "one_time_prekey_count": len(existing)}


@router.get("/devices/self/prekeys/inventory")
async def get_normal_device_inventory(authorization: str | None = Header(default=None)):
    pc = await require_pc_device(authorization)
    async with _db_session.AsyncSessionLocal() as db:
        count = len(
            (
                await db.execute(
                    select(DeviceOneTimePrekey.id).where(
                        DeviceOneTimePrekey.user_id == pc.user_id,
                        DeviceOneTimePrekey.device_id == pc.device_id,
                    )
                )
            ).all()
        )
    return {"user_id": pc.user_id, "device_id": pc.device_id, "one_time_count": count}
