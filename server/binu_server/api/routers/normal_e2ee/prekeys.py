"""Prekey 번들 관리 (`/prekeys/*`) — Phase 1 M8.

- POST /prekeys/upload: signed prekey 1개 + one_time_prekey N개 등록.
  같은 key_id 재사용은 거부(unique constraint) → 409.
- GET  /prekeys/{user_id}: PreKeyBundle 반환 — one_time_prekey 를 **atomic**
  하게 pop(DELETE) 하고 signed prekey 최신본을 함께 돌려준다. 동시 요청은
  DELETE ... WHERE id = (SELECT ... LIMIT 1) 패턴으로 서로 다른 prekey 를 받는다.
- POST /prekeys/replenish: one_time 재보충.
- GET  /prekeys/inventory: 발신자 자신의 재고 상태 진단.

atomic pop 전략: sqlite/postgres 공용을 위해 SELECT → DELETE(row-lock) 대신
"오래된 것부터 하나 뽑아 DELETE, 남은 row 수를 rowcount 로 판단" 방식을 쓴다.
sqlite 엔진은 `serializable` 모드로 동작(단일 커넥션) → 안전, postgres 에선
`FOR UPDATE SKIP LOCKED` 힌트가 이상적이나 create_all 스키마에서 충분히
성능이 나오는 단순 트랜잭션으로 시작한다.
"""

from fastapi import APIRouter, Header, HTTPException
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from binu_server.api.deps import get_current_username
from binu_server.db import session as _db_session
from binu_server.db.normal_e2ee import (
    NormalIdentity,
    OneTimePrekey,
    SignedPrekey,
)
from binu_server.helpers import now_utc
from binu_server.schemas.normal_e2ee import PrekeyReplenishReq, PrekeyUploadReq
from binu_server.security.prekey_signature import verify_signed_prekey

router = APIRouter()


async def _ensure_identity(session, user_id: str) -> NormalIdentity:
    """identity 가 등록돼 있어야 prekey upload 를 받는다. 그 행을 돌려준다."""
    row = (
        await session.execute(select(NormalIdentity).where(NormalIdentity.user_id == user_id))
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="identity not registered")
    return row


@router.post("/prekeys/upload", status_code=201)
async def upload_prekeys(
    body: PrekeyUploadReq, authorization: str | None = Header(default=None)
):
    """SPK/OPK 업로드 · idempotent upsert.

    · SPK · 기존 (user_id, key_id) · 있으면 · 새 값으로 · 덮어씀 (identity 회전 ·
      · fresh 재설치 후 · 같은 · key_id 를 · 다시 · 사용해도 · fresh · fingerprint 로
      · 대체). identity 자체가 · 실제 · 회전 · 된 · 경우 · identity/register 에서 ·
      · 이미 · cascade wipe 되므로 · 여기 · 도착 시점엔 · 새 · SPK 만 · 남음.
    · OPK · 기존 · key_id · 는 · skip · 새 · key_id · 만 · 인서트. (client 가 · 이미
      · 같은 · key_id 를 · 로컬 · 보유 · 서버 · 재보충 시나리오는 · replenish 로 ·
      · 분리)
    · 이전 · is_current · SPK · 는 · false 로 · 내림 (감사 · 진단용 · 유지).
    """
    user_id = await get_current_username(authorization)
    async with _db_session.AsyncSessionLocal() as session:
        identity = await _ensure_identity(session, user_id)

        # 서명이 **이 계정의 현재 identity** 로 검증되는지 먼저 본다 (fail-closed).
        #
        # 안 하면 세대가 어긋난 짝(identity_B + SPK_A)이 조용히 저장되고, 그 뒤로 이
        # 사용자에게 **먼저 말 거는 사람은 전부** X3dhSignatureInvalid 로 실패한다.
        # 받는 쪽은 번들을 안 보므로 "상대가 먼저 보내야만 내가 보낼 수 있는" 상태가
        # 되고, 원인이 서버 데이터라 앱만 봐서는 절대 못 찾는다(2026-09-08 실기기).
        #
        # 여기서 막으면 잘못된 업로드가 그 자리에서 400 으로 드러난다. 클라이언트의
        # 복구 경로는 `POST /identity/register` 로 현재 identity 를 먼저 맞추는 것이다
        # (identity 가 실제로 바뀌면 그쪽이 옛 prekey 를 지운다).
        if not verify_signed_prekey(
            identity_pub_base64=identity.identity_pub_base64,
            signed_prekey_pub_base64=body.signed_prekey_pub_base64,
            signature_base64=body.signed_prekey_signature_base64,
        ):
            raise HTTPException(
                status_code=400,
                detail="signed prekey signature does not verify against the registered identity",
            )

        # 1. 기존 current SPK · is_current = false · (감사 · 유지).
        current_rows = (
            (
                await session.execute(
                    select(SignedPrekey).where(
                        SignedPrekey.user_id == user_id,
                        SignedPrekey.is_current.is_(True),
                    )
                )
            )
            .scalars()
            .all()
        )
        for row in current_rows:
            row.is_current = False

        # 2. SPK · upsert · 기존 (user_id, key_id) · row · 있으면 · 필드 · 대체 ·
        #    없으면 · 신규 · insert.
        existing_spk = (
            await session.execute(
                select(SignedPrekey).where(
                    SignedPrekey.user_id == user_id,
                    SignedPrekey.key_id == body.signed_prekey_key_id,
                )
            )
        ).scalar_one_or_none()
        if existing_spk is None:
            session.add(
                SignedPrekey(
                    user_id=user_id,
                    key_id=body.signed_prekey_key_id,
                    public_key_base64=body.signed_prekey_pub_base64,
                    signature_base64=body.signed_prekey_signature_base64,
                    timestamp_ms=body.signed_prekey_timestamp_ms,
                    is_current=True,
                    uploaded_at=now_utc(),
                )
            )
        else:
            existing_spk.public_key_base64 = body.signed_prekey_pub_base64
            existing_spk.signature_base64 = body.signed_prekey_signature_base64
            existing_spk.timestamp_ms = body.signed_prekey_timestamp_ms
            existing_spk.is_current = True
            existing_spk.uploaded_at = now_utc()

        # 3. OPK · upsert · 기존 · key_id · 는 · 필드 · 대체 · 없으면 · insert.
        for otp in body.one_time_prekeys:
            existing_otp = (
                await session.execute(
                    select(OneTimePrekey).where(
                        OneTimePrekey.user_id == user_id,
                        OneTimePrekey.key_id == otp.key_id,
                    )
                )
            ).scalar_one_or_none()
            if existing_otp is None:
                session.add(
                    OneTimePrekey(
                        user_id=user_id,
                        key_id=otp.key_id,
                        public_key_base64=otp.public_key_base64,
                        uploaded_at=now_utc(),
                    )
                )
            else:
                existing_otp.public_key_base64 = otp.public_key_base64
                existing_otp.uploaded_at = now_utc()

        try:
            await session.commit()
        except IntegrityError as exc:
            # unique · (user_id, key_id) · 는 · upsert · 로직으로 · 방어 · 실제 · 여기
            # · 도달하면 · 예기치 못한 · 스키마 · 위반. 진단용 · 500 · 이 · 더 · 정직 ·
            # 이지만 · 계약 · 유지 · 위해 · 409 · 그대로 · 반환.
            await session.rollback()
            raise HTTPException(
                status_code=409, detail="duplicate key_id in upload"
            ) from exc

        remaining = (
            (
                await session.execute(
                    select(OneTimePrekey).where(OneTimePrekey.user_id == user_id)
                )
            )
            .scalars()
            .all()
        )
        return {"status": "ok", "one_time_prekey_count": len(remaining)}


@router.get("/prekeys/inventory")
async def get_inventory(authorization: str | None = Header(default=None)):
    """caller 자신의 prekey 재고 진단. `{user_id}` 경로보다 먼저 등록해야 한다
    — FastAPI 라우팅이 순서대로 매칭하므로."""
    user_id = await get_current_username(authorization)
    async with _db_session.AsyncSessionLocal() as session:
        one_time_count = len(
            (
                await session.execute(
                    select(OneTimePrekey).where(OneTimePrekey.user_id == user_id)
                )
            )
            .scalars()
            .all()
        )
        signed = (
            await session.execute(
                select(SignedPrekey)
                .where(
                    SignedPrekey.user_id == user_id,
                    SignedPrekey.is_current.is_(True),
                )
                .order_by(SignedPrekey.uploaded_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
    if signed is None:
        signed_prekey_age_days: int | None = None
    else:
        # timestamp_ms → 나이(days).
        from time import time

        signed_prekey_age_days = int(
            max(0, (time() * 1000 - signed.timestamp_ms) // (24 * 60 * 60 * 1000))
        )
    return {
        "user_id": user_id,
        "one_time_count": one_time_count,
        "signed_prekey_age_days": signed_prekey_age_days,
    }


@router.get("/prekeys/{user_id}")
async def get_prekey_bundle(
    user_id: str, authorization: str | None = Header(default=None)
):
    await get_current_username(authorization)
    return await load_legacy_bundle(user_id)


async def load_legacy_bundle(user_id: str) -> dict:
    """휴대폰 번들(기존 테이블)을 OPK 하나 꺼내 돌려준다. PC 비누 기기 경로도 휴대폰 몫은 이걸 쓴다."""
    async with _db_session.AsyncSessionLocal() as session:
        identity = (
            await session.execute(
                select(NormalIdentity).where(NormalIdentity.user_id == user_id)
            )
        ).scalar_one_or_none()
        if identity is None:
            raise HTTPException(status_code=404, detail="identity not found")

        signed = (
            await session.execute(
                select(SignedPrekey)
                .where(
                    SignedPrekey.user_id == user_id,
                    SignedPrekey.is_current.is_(True),
                )
                .order_by(SignedPrekey.uploaded_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if signed is None:
            raise HTTPException(status_code=404, detail="signed prekey not uploaded")

        # atomic pop: 가장 오래된 1개를 뽑아 즉시 DELETE. postgres FOR UPDATE
        # 대신 "SELECT id → DELETE WHERE id=?" 를 같은 트랜잭션에서 실행.
        # 동시 GET 이 도착해도 서로 다른 id 를 잡거나 한쪽이 rollback → 재시도
        # (본 구현은 재시도 없이 그냥 반환 — 남은 것 0 이면 null 로).
        popped_key_id: int | None = None
        popped_pub: str | None = None
        one_time = (
            await session.execute(
                select(OneTimePrekey)
                .where(OneTimePrekey.user_id == user_id)
                .order_by(OneTimePrekey.uploaded_at.asc(), OneTimePrekey.id.asc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if one_time is not None:
            result = await session.execute(
                delete(OneTimePrekey).where(OneTimePrekey.id == one_time.id)
            )
            # rowcount 1 이 아니면 다른 요청이 먼저 뽑아간 것 — 재시도 없이 null.
            if getattr(result, "rowcount", 1) == 1:
                popped_key_id = one_time.key_id
                popped_pub = one_time.public_key_base64
            await session.commit()

    return {
        "user_id": user_id,
        "identity_pub_base64": identity.identity_pub_base64,
        "signed_prekey": {
            "key_id": signed.key_id,
            "public_key_base64": signed.public_key_base64,
            "signature_base64": signed.signature_base64,
            "timestamp_ms": signed.timestamp_ms,
        },
        "one_time_prekey": (
            None
            if popped_key_id is None
            else {"key_id": popped_key_id, "public_key_base64": popped_pub}
        ),
    }


@router.post("/prekeys/replenish", status_code=201)
async def replenish_prekeys(
    body: PrekeyReplenishReq, authorization: str | None = Header(default=None)
):
    user_id = await get_current_username(authorization)
    async with _db_session.AsyncSessionLocal() as session:
        await _ensure_identity(session, user_id)
        try:
            for otp in body.one_time_prekeys:
                session.add(
                    OneTimePrekey(
                        user_id=user_id,
                        key_id=otp.key_id,
                        public_key_base64=otp.public_key_base64,
                        uploaded_at=now_utc(),
                    )
                )
            await session.commit()
        except IntegrityError as exc:
            await session.rollback()
            raise HTTPException(
                status_code=409, detail="duplicate one_time_prekey key_id"
            ) from exc

        remaining = (
            (
                await session.execute(
                    select(OneTimePrekey).where(OneTimePrekey.user_id == user_id)
                )
            )
            .scalars()
            .all()
        )
        return {"status": "ok", "one_time_prekey_count": len(remaining)}
