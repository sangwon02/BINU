"""Option B · 하드웨어 모듈 · identity_pub 등록/조회 (`/module_identity/*`) — Phase 2.

## 배경 (2026-07-26)

K_author 원거리 릴레이 (KAUTHOR_ACCEPT) 서명 검증은 저자 폰의 identity_pub 이 아닌
저자 **모듈** 의 Ed25519 identity_pub 을 요구한다. 폰 identity 는 X3DH 세션 개설용
이고 · 모듈 identity 는 K_author 신뢰 사슬용 · 두 키는 분리된다.

## 엔드포인트

- POST /module_identity/register body `{module_identity_pub_base64}` — Bearer JWT
  · 자기 user_id 기준 upsert · idempotent. pub 이 바뀌면 덮어씀 (모듈 교체 · 초기화 후
  재발급 상황).
- GET  /module_identity/{user_id} — Bearer JWT · 상대 모듈의 pub 조회 · 404 · 없음.

## 등록 흐름 (앱)

1. Option B 모듈 · `ready` 이후 · BLE op 0x33 · `getModuleIdentityPub()` 로 32B 획득.
2. base64 인코딩 · POST /module_identity/register.
3. 로컬 캐시 · 같은 pub 이면 재업로드 스킵 (`module-identity-registration.ts`).

## 검증 흐름 (앱)

- 상대 방 접근 · K_author 획득 필요 시 · GET /module_identity/{peer_id} · 응답 pub
  · KAUTHOR_ACCEPT `authorIkPub` 로 전달. 404 · "peer 모듈 미등록" 상태 노출.
"""

from datetime import datetime, timezone

from fastapi import APIRouter, Header, HTTPException
from sqlalchemy import select

from binu_server.api.deps import get_current_username
from binu_server.db import session as _db_session
from binu_server.db.normal_e2ee import NormalModuleIdentity
from binu_server.schemas.normal_e2ee import ModuleIdentityRegisterReq

router = APIRouter()


@router.post("/module_identity/register", status_code=201)
async def register_module_identity(
    body: ModuleIdentityRegisterReq,
    authorization: str | None = Header(default=None),
):
    """자기 모듈 · Ed25519 identity_pub 등록. Bearer JWT · user_id 결정. idempotent."""
    username = await get_current_username(authorization)
    async with _db_session.AsyncSessionLocal() as session:
        existing = (
            await session.execute(
                select(NormalModuleIdentity).where(NormalModuleIdentity.user_id == username)
            )
        ).scalar_one_or_none()
        now = datetime.now(timezone.utc)
        if existing is None:
            session.add(
                NormalModuleIdentity(
                    user_id=username,
                    module_identity_pub_base64=body.module_identity_pub_base64,
                    uploaded_at=now,
                )
            )
        else:
            existing.module_identity_pub_base64 = body.module_identity_pub_base64
            existing.uploaded_at = now
        await session.commit()
    return {"status": "ok", "user_id": username}


@router.get("/module_identity/{user_id}")
async def get_module_identity(
    user_id: str, authorization: str | None = Header(default=None)
):
    """상대 모듈의 Ed25519 identity_pub 조회. 없으면 404."""
    await get_current_username(authorization)
    async with _db_session.AsyncSessionLocal() as session:
        row = (
            await session.execute(
                select(NormalModuleIdentity).where(NormalModuleIdentity.user_id == user_id)
            )
        ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="module identity not registered")
    return {
        "user_id": row.user_id,
        "module_identity_pub_base64": row.module_identity_pub_base64,
    }
