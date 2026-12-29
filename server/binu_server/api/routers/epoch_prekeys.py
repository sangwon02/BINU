"""Dedicated body prekeys with durable, idempotent one-time assignment."""

from contextlib import asynccontextmanager

from fastapi import APIRouter, Header, HTTPException, Path
from fastapi.responses import JSONResponse
from sqlalchemy import func, select, update

from binu_server.api.deps import get_current_username
from binu_server.db import session as database
from binu_server.db.epoch_messages import EpochMessage
from binu_server.db.epoch_prekeys import (
    EpochOneTimePrekey,
    EpochPrekeyRecovery,
    EpochSignedPrekey,
)
from binu_server.db.normal_e2ee import NormalIdentity, NormalModuleIdentity
from binu_server.schemas.epoch_prekeys import (
    PROFILE,
    EpochPrekeyClaim,
    EpochPrekeyReset,
    EpochPrekeyUpload,
)
from binu_server.security.prekey_signature import verify_signed_prekey
from binu_server.services import relationships

router = APIRouter(prefix="/epoch/body/prekeys")
_HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache"}


@asynccontextmanager
async def _no_store_errors():
    try:
        yield
    except HTTPException as exc:
        exc.headers = {**(exc.headers or {}), **_HEADERS}
        raise


async def _identity(session, user_id: str, expected: str | None = None):
    # No-op UPDATE acquires PostgreSQL's row lock and SQLite's writer lock before
    # reading. Identity registration updates this same row, serializing rotation.
    await session.execute(
        update(NormalIdentity)
        .where(NormalIdentity.user_id == user_id)
        .values(identity_pub_base64=NormalIdentity.identity_pub_base64)
    )
    row = await session.get(NormalIdentity, user_id)
    if row is None:
        raise HTTPException(404, "epoch_identity_not_registered")
    if expected is not None and row.identity_pub_base64 != expected:
        raise HTTPException(409, "epoch_identity_mismatch")
    return row.identity_pub_base64


def _namespace(model, user_id, identity):
    return (model.user_id == user_id, model.identity_pub_base64 == identity)


async def _current(session, user_id, identity):
    recovery = await session.get(EpochPrekeyRecovery, (user_id, identity))
    floor = recovery.next_key_id if recovery else 1
    return (
        await session.execute(
            select(EpochSignedPrekey)
            .where(
                *_namespace(EpochSignedPrekey, user_id, identity), EpochSignedPrekey.key_id >= floor
            )
            .order_by(EpochSignedPrekey.key_id.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


async def _inventory(session, user_id, identity):
    current = await _current(session, user_id, identity)
    recovery = await session.get(EpochPrekeyRecovery, (user_id, identity))
    count = 0
    if current is not None:
        count = (
            await session.execute(
                select(func.count())
                .select_from(EpochOneTimePrekey)
                .where(
                    *_namespace(EpochOneTimePrekey, user_id, identity),
                    EpochOneTimePrekey.signed_prekey_id == current.key_id,
                    EpochOneTimePrekey.available.is_(True),
                )
            )
        ).scalar_one()
    return {
        "profile": PROFILE,
        "user_id": user_id,
        "identity_pub_base64": identity,
        "signed_prekey_id": current.key_id if current else None,
        "one_time_count": count,
        "next_key_id": recovery.next_key_id if recovery else 1,
    }


@router.post("/reset")
async def reset(body: EpochPrekeyReset, authorization: str | None = Header(default=None)):
    """Explicit key-loss recovery, bound to the caller's registered module."""
    async with _no_store_errors():
        owner = await get_current_username(authorization)
        async with database.AsyncSessionLocal() as session:
            identity = await _identity(session, owner)
            module = await session.get(NormalModuleIdentity, owner)
            if (
                module is None
                or module.module_identity_pub_base64 != body.module_identity_pub_base64
            ):
                raise HTTPException(403, "epoch_module_identity_mismatch")
            recovery = await session.get(EpochPrekeyRecovery, (owner, identity))
            if recovery is not None and recovery.last_reset_id == body.reset_id:
                return JSONResponse(
                    {
                        "profile": PROFILE,
                        "user_id": owner,
                        "identity_pub_base64": identity,
                        "signed_prekey_id": None,
                        "one_time_count": 0,
                        "next_key_id": recovery.next_key_id,
                    },
                    headers=_HEADERS,
                )
            signed_max = await session.scalar(
                select(func.max(EpochSignedPrekey.key_id)).where(
                    *_namespace(EpochSignedPrekey, owner, identity)
                )
            )
            one_time_max = await session.scalar(
                select(func.max(EpochOneTimePrekey.key_id)).where(
                    *_namespace(EpochOneTimePrekey, owner, identity)
                )
            )
            next_id = (
                max(
                    signed_max or 0,
                    one_time_max or 0,
                    (recovery.next_key_id - 1) if recovery else 0,
                )
                + 1
            )
            if next_id + 100 > 0xFFFFFFFF:
                raise HTTPException(409, "epoch_prekey_id_exhausted")
            if recovery is None:
                recovery = EpochPrekeyRecovery(
                    user_id=owner, identity_pub_base64=identity, next_key_id=next_id
                )
                session.add(recovery)
            recovery.next_key_id = next_id
            recovery.last_reset_id = body.reset_id
            await session.execute(
                update(EpochOneTimePrekey)
                .where(
                    *_namespace(EpochOneTimePrekey, owner, identity),
                    EpochOneTimePrekey.available.is_(True),
                )
                .values(available=False)
            )
            # These ciphertexts target lost private material. Keep delivery IDs as
            # retry tombstones, but never hand undecryptable payloads to the new device.
            await session.execute(
                update(EpochMessage)
                .where(
                    EpochMessage.recipient_id == owner, EpochMessage.envelope_base64.is_not(None)
                )
                .values(envelope_base64=None)
            )
            await session.flush()
            result = await _inventory(session, owner, identity)
            await session.commit()
            return JSONResponse(result, headers=_HEADERS)


@router.post("/upload", status_code=201)
async def upload(body: EpochPrekeyUpload, authorization: str | None = Header(default=None)):
    async with _no_store_errors():
        owner = await get_current_username(authorization)
        async with database.AsyncSessionLocal() as session:
            identity = await _identity(session, owner, body.identity_pub_base64)
            signed = body.signed_prekey
            if not verify_signed_prekey(
                identity_pub_base64=identity,
                signed_prekey_pub_base64=signed.public_key_base64,
                signature_base64=signed.signature_base64,
            ):
                raise HTTPException(400, "epoch_prekey_signature_invalid")
            current = await _current(session, owner, identity)
            recovery = await session.get(EpochPrekeyRecovery, (owner, identity))
            floor = recovery.next_key_id if recovery else 1
            if signed.key_id < floor or any(key.key_id < floor for key in body.one_time_prekeys):
                raise HTTPException(409, "epoch_prekey_upload_stale")
            if current is not None and signed.key_id < current.key_id:
                raise HTTPException(409, "epoch_prekey_upload_stale")
            if current is not None and signed.key_id == current.key_id:
                if any(
                    getattr(current, field) != value for field, value in signed.model_dump().items()
                ):
                    raise HTTPException(409, "epoch_prekey_id_conflict")
            else:
                session.add(
                    EpochSignedPrekey(
                        user_id=owner, identity_pub_base64=identity, **signed.model_dump()
                    )
                )
                # Old unclaimed IDs remain tombstones, never offered again.
                await session.execute(
                    update(EpochOneTimePrekey)
                    .where(
                        *_namespace(EpochOneTimePrekey, owner, identity),
                        EpochOneTimePrekey.available.is_(True),
                    )
                    .values(available=False)
                )
            for key in body.one_time_prekeys:
                existing = (
                    await session.execute(
                        select(EpochOneTimePrekey).where(
                            *_namespace(EpochOneTimePrekey, owner, identity),
                            EpochOneTimePrekey.key_id == key.key_id,
                        )
                    )
                ).scalar_one_or_none()
                if existing is not None:
                    if (
                        existing.public_key_base64 != key.public_key_base64
                        or existing.signed_prekey_id != signed.key_id
                    ):
                        raise HTTPException(409, "epoch_prekey_id_conflict")
                else:
                    session.add(
                        EpochOneTimePrekey(
                            user_id=owner,
                            identity_pub_base64=identity,
                            signed_prekey_id=signed.key_id,
                            **key.model_dump(),
                        )
                    )
            await session.flush()
            result = await _inventory(session, owner, identity)
            await session.commit()
            return JSONResponse(result, status_code=201, headers=_HEADERS)


@router.get("/inventory")
async def inventory(authorization: str | None = Header(default=None)):
    async with _no_store_errors():
        owner = await get_current_username(authorization)
        async with database.AsyncSessionLocal() as session:
            identity = await _identity(session, owner)
            return JSONResponse(await _inventory(session, owner, identity), headers=_HEADERS)


@router.post("/{user_id}/claim")
async def claim(
    body: EpochPrekeyClaim,
    user_id: str = Path(min_length=1, max_length=100),
    authorization: str | None = Header(default=None),
):
    async with _no_store_errors():
        requestor = await get_current_username(authorization)
        if requestor == user_id:
            raise HTTPException(403, "epoch_prekey_self_claim")
        async with database.AsyncSessionLocal() as session:
            identity = await _identity(session, user_id, body.identity_pub_base64)
            if not await relationships.can_use_secret(session, requestor, user_id):
                raise HTTPException(403, "epoch_prekey_peer_not_allowed")
            recovery = await session.get(EpochPrekeyRecovery, (user_id, identity))
            floor = recovery.next_key_id if recovery else 1
            assigned = (
                await session.execute(
                    select(EpochOneTimePrekey).where(
                        *_namespace(EpochOneTimePrekey, user_id, identity),
                        EpochOneTimePrekey.requestor_id == requestor,
                        EpochOneTimePrekey.request_id == body.request_id,
                    )
                )
            ).scalar_one_or_none()
            if assigned is not None:
                if assigned.key_id < floor:
                    raise HTTPException(409, "epoch_prekey_claim_revoked")
                if assigned.room_id != body.room_id:
                    raise HTTPException(409, "epoch_prekey_request_conflict")
            else:
                current = await _current(session, user_id, identity)
                if current is None:
                    raise HTTPException(409, "epoch_prekeys_exhausted")
                assigned = (
                    await session.execute(
                        select(EpochOneTimePrekey)
                        .where(
                            *_namespace(EpochOneTimePrekey, user_id, identity),
                            EpochOneTimePrekey.signed_prekey_id == current.key_id,
                            EpochOneTimePrekey.available.is_(True),
                        )
                        .order_by(EpochOneTimePrekey.key_id)
                        .limit(1)
                    )
                ).scalar_one_or_none()
                if assigned is None:
                    raise HTTPException(409, "epoch_prekeys_exhausted")
                assigned.available = False
                assigned.requestor_id = requestor
                assigned.request_id = body.request_id
                assigned.room_id = body.room_id
            signed = (
                await session.execute(
                    select(EpochSignedPrekey).where(
                        *_namespace(EpochSignedPrekey, user_id, identity),
                        EpochSignedPrekey.key_id == assigned.signed_prekey_id,
                    )
                )
            ).scalar_one()
            result = {
                "profile": PROFILE,
                "user_id": user_id,
                "identity_pub_base64": identity,
                "request_id": body.request_id,
                "room_id": body.room_id,
                "signed_prekey": {
                    field: getattr(signed, field)
                    for field in ("key_id", "public_key_base64", "signature_base64", "timestamp_ms")
                },
                "one_time_prekey": {
                    "key_id": assigned.key_id,
                    "public_key_base64": assigned.public_key_base64,
                },
            }
            await session.commit()
            return JSONResponse(result, headers=_HEADERS)
