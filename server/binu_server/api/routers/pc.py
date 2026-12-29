"""PC 비누 · QR 연결과 연결 관리 (`/pc/*`). 2026-11-24 신설.

    PC      POST /pc/pairings                → pairing_id · claim_secret (QR 에는 claim_secret 을 안 넣는다)
    휴대폰  GET  /pc/pairings/{id}           → QR 내용과 서버 기록 대조
    휴대폰  POST /pc/pairings/{id}/approve   → 사용자 승인 · 인증서 · 잠긴 상자(capsule)
    PC      POST /pc/pairings/{id}/claim     → 승인 전 202, 승인 후 PC 토큰 한 번

연결은 휴대폰 로그인 세대에 묶인다 — 다른 휴대폰에서 로그인하면 모든 PC 가 끊긴다.
연결하면서 휴대폰 세대를 올리지 않는다(휴대폰이 로그아웃되면 안 된다).
"""

from __future__ import annotations

import time
import uuid
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import select, update

from binu_server.api.deps import get_current_session, manager
from binu_server.api.routers.normal_devices import require_pc_device, require_pc_enabled
from binu_server.db import session as _db_session
from binu_server.db.models import User
from binu_server.db.normal_devices import NormalDevice, PcPairing
from binu_server.helpers import now_utc
from binu_server.schemas.normal_devices import (
    PcPairingApproveReq,
    PcPairingClaimReq,
    PcPairingStartReq,
)
from binu_server.security.pc_tokens import (
    certificate_bytes,
    decodes_to_32_bytes,
    hash_secret,
    new_pc_token,
    new_secret,
    same_secret,
    verify_device_certificate,
)
from binu_server.services.normal_devices import (
    MAX_PCS_PER_ACCOUNT,
    active_pcs,
    phone_md2_identity,
)
from binu_server.services.sms_daily_quota import client_ip

router = APIRouter(prefix="/pc", dependencies=[Depends(require_pc_enabled)])

PAIRING_TTL = timedelta(minutes=2)
LINK_TTL = timedelta(days=30)
_STARTS_PER_MINUTE = 5
# shortcut: 프로세스 메모리 카운터 — 서버를 여러 대로 늘리면 IP 한도가 대수만큼 느슨해진다.
_starts: dict[str, deque] = defaultdict(deque)


def _allow_start(ip: str) -> bool:
    now = time.monotonic()
    hits = _starts[ip]
    while hits and now - hits[0] > 60:
        hits.popleft()
    if len(hits) >= _STARTS_PER_MINUTE:
        return False
    hits.append(now)
    return True


def _aware(value: datetime) -> datetime:
    # SQLite 는 시간대를 떼고 돌려준다 — 저장은 늘 UTC 다.
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _expired(pairing: PcPairing) -> bool:
    return _aware(pairing.expires_at) <= now_utc()


async def _current_phone(authorization: str | None) -> tuple[str, int]:
    username, epoch = await get_current_session(authorization)
    if epoch is None:
        raise HTTPException(status_code=404, detail="User not found")
    return username, epoch


@router.post("/pairings", status_code=201)
async def start_pc_pairing(body: PcPairingStartReq, request: Request):
    if not (
        decodes_to_32_bytes(body.pc_identity_pub_base64)
        and decodes_to_32_bytes(body.pc_pairing_pub_base64)
    ):
        raise HTTPException(status_code=400, detail="invalid public key")
    ip = client_ip(request.headers, request.client.host if request.client else None) or "-"
    if not _allow_start(ip):
        raise HTTPException(status_code=429, detail="too many pairing requests")
    claim_secret = new_secret()
    now = now_utc()
    pairing = PcPairing(
        id=str(uuid.uuid4()),
        pc_identity_pub_base64=body.pc_identity_pub_base64,
        pc_pairing_pub_base64=body.pc_pairing_pub_base64,
        label=body.label.strip(),
        claim_secret_hash=hash_secret(claim_secret),
        link_expires_ms=int((now + LINK_TTL).timestamp() * 1000),
        created_at=now,
        expires_at=now + PAIRING_TTL,
    )
    async with _db_session.AsyncSessionLocal() as db:
        db.add(pairing)
        await db.commit()
    return {
        "pairing_id": pairing.id,
        "claim_secret": claim_secret,
        "expires_at": pairing.expires_at.isoformat(),
        "link_expires_ms": pairing.link_expires_ms,
    }


@router.get("/pairings/{pairing_id}")
async def get_pc_pairing(pairing_id: str, authorization: str | None = Header(default=None)):
    await _current_phone(authorization)
    async with _db_session.AsyncSessionLocal() as db:
        pairing = await db.get(PcPairing, pairing_id)
    if pairing is None or pairing.approved_username is not None:
        raise HTTPException(status_code=404, detail="pairing not found")
    if _expired(pairing):
        raise HTTPException(status_code=410, detail="pairing expired")
    return {
        "pairing_id": pairing.id,
        "pc_identity_pub_base64": pairing.pc_identity_pub_base64,
        "pc_pairing_pub_base64": pairing.pc_pairing_pub_base64,
        "label": pairing.label,
        "expires_at": _aware(pairing.expires_at).isoformat(),
        "link_expires_ms": pairing.link_expires_ms,
    }


@router.post("/pairings/{pairing_id}/approve")
async def approve_pc_pairing(
    pairing_id: str, body: PcPairingApproveReq, authorization: str | None = Header(default=None)
):
    username, epoch = await _current_phone(authorization)
    if not decodes_to_32_bytes(body.phone_pairing_pub_base64):
        raise HTTPException(status_code=400, detail="invalid public key")
    async with _db_session.AsyncSessionLocal() as db:
        pairing = (
            await db.execute(select(PcPairing).where(PcPairing.id == pairing_id).with_for_update())
        ).scalar_one_or_none()
        if pairing is None:
            raise HTTPException(status_code=404, detail="pairing not found")
        if pairing.approved_username is not None:
            raise HTTPException(status_code=409, detail="pairing already approved")
        if _expired(pairing):
            raise HTTPException(status_code=410, detail="pairing expired")
        user = (
            await db.execute(select(User).where(User.username == username).with_for_update())
        ).scalar_one()
        phone_identity = await phone_md2_identity(db, user)
        if phone_identity is None:
            raise HTTPException(status_code=409, detail="phone not registered for pc")
        message = certificate_bytes(
            username, pairing.id, pairing.pc_identity_pub_base64, pairing.link_expires_ms
        )
        if not verify_device_certificate(
            phone_identity_b64=phone_identity,
            signature_b64=body.device_certificate,
            message=message,
        ):
            raise HTTPException(status_code=400, detail="device certificate invalid")
        if len(await active_pcs(db, user, phone_identity)) >= MAX_PCS_PER_ACCOUNT:
            raise HTTPException(status_code=409, detail="too many pcs")
        pairing.approved_username = username
        pairing.bound_session_epoch = epoch
        pairing.phone_identity_pub_base64 = phone_identity
        pairing.phone_pairing_pub_base64 = body.phone_pairing_pub_base64
        pairing.approval_capsule = body.approval_capsule
        pairing.device_certificate = body.device_certificate
        pairing.approved_at = now_utc()
        await db.commit()
    return {"status": "approved", "device_id": pairing_id}


@router.post("/pairings/{pairing_id}/claim")
async def claim_pc_pairing(pairing_id: str, body: PcPairingClaimReq):
    async with _db_session.AsyncSessionLocal() as db:
        pairing = (
            await db.execute(select(PcPairing).where(PcPairing.id == pairing_id).with_for_update())
        ).scalar_one_or_none()
        if pairing is None or not same_secret(body.claim_secret, pairing.claim_secret_hash):
            raise HTTPException(status_code=404, detail="pairing not found")
        if pairing.claimed_at is not None:
            raise HTTPException(status_code=409, detail="pairing already claimed")
        if _expired(pairing):
            raise HTTPException(status_code=410, detail="pairing expired")
        if pairing.approved_username is None:
            return JSONResponse(status_code=202, content={"status": "pending"})
        user = (
            await db.execute(
                select(User).where(User.username == pairing.approved_username).with_for_update()
            )
        ).scalar_one_or_none()
        phone_identity = None if user is None else await phone_md2_identity(db, user)
        if (
            user is None
            or user.session_epoch != pairing.bound_session_epoch
            or phone_identity != pairing.phone_identity_pub_base64
        ):
            raise HTTPException(status_code=410, detail="approval superseded")
        if len(await active_pcs(db, user, phone_identity)) >= MAX_PCS_PER_ACCOUNT:
            raise HTTPException(status_code=409, detail="too many pcs")
        token = new_pc_token()
        expires_at = datetime.fromtimestamp(pairing.link_expires_ms / 1000, tz=timezone.utc)
        db.add(
            NormalDevice(
                user_id=user.username,
                device_id=pairing.id,
                kind="pc",
                identity_pub_base64=pairing.pc_identity_pub_base64,
                approved_by_identity_base64=phone_identity,
                device_certificate=pairing.device_certificate,
                certificate_expires_ms=pairing.link_expires_ms,
                label=pairing.label,
                bound_session_epoch=user.session_epoch,
                token_hash=hash_secret(token),
                expires_at=expires_at,
            )
        )
        result = {
            "status": "approved",
            "user_id": user.username,
            "device_id": pairing.id,
            "pc_token": token,
            "expires_at": expires_at.isoformat(),
            "phone_pairing_pub_base64": pairing.phone_pairing_pub_base64,
            "approval_capsule": pairing.approval_capsule,
        }
        pairing.claimed_at = now_utc()
        pairing.approval_capsule = None  # 한 번 건넸으면 서버에 남길 이유가 없다
        await db.commit()
    return result


@router.get("/links")
async def list_pc_links(authorization: str | None = Header(default=None)):
    username, _ = await _current_phone(authorization)
    async with _db_session.AsyncSessionLocal() as db:
        user = await db.get(User, username)
        phone_identity = await phone_md2_identity(db, user)
        pcs = [] if phone_identity is None else await active_pcs(db, user, phone_identity)
    return {
        "links": [
            {
                "device_id": pc.device_id,
                "label": pc.label,
                "created_at": _aware(pc.created_at).isoformat(),
                "last_seen_at": pc.last_seen_at and _aware(pc.last_seen_at).isoformat(),
                "expires_at": _aware(pc.expires_at).isoformat(),
            }
            for pc in pcs
        ]
    }


async def _revoke(username: str, device_id: str | None = None) -> int:
    where = [
        NormalDevice.user_id == username,
        NormalDevice.kind == "pc",
        NormalDevice.revoked_at.is_(None),
    ]
    if device_id is not None:
        where.append(NormalDevice.device_id == device_id)
    async with _db_session.AsyncSessionLocal() as db:
        result = await db.execute(update(NormalDevice).where(*where).values(revoked_at=now_utc()))
        await db.commit()
    return result.rowcount or 0


@router.delete("/links/{device_id}")
async def revoke_pc_link(device_id: str, authorization: str | None = Header(default=None)):
    username, _ = await _current_phone(authorization)
    return {"revoked": await _revoke(username, device_id)}


@router.post("/links/revoke-all")
async def revoke_all_pc_links(authorization: str | None = Header(default=None)):
    """휴대폰 로그아웃 직전에 부른다."""
    username, _ = await _current_phone(authorization)
    return {"revoked": await _revoke(username)}


@router.delete("/self")
async def unlink_current_pc(authorization: str | None = Header(default=None)):
    pc = await require_pc_device(authorization)
    return {"revoked": await _revoke(pc.user_id, pc.device_id)}


@router.get("/profile")
async def my_profile(authorization: str | None = Header(default=None)):
    """PC 에 보일 내 이름 · 사진(2026-12-10). 전화번호까지 주는 GET /me 는 PC 에 열지 않는다."""
    pc = await require_pc_device(authorization)
    me = await manager.get_me(pc.user_id)
    return {"nickname": me["nickname"], "profile_image_url": me["profile_image_url"]}
