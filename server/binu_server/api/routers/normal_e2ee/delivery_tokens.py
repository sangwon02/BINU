"""Delivery Token (`/delivery_tokens/*`) — 스팸 방어 opaque bearer.

Bob 이 발급하고 화이트리스트 발신자(친구·QR·초대)가 사용한다. 서버는
32B random → 64 hex 자로 발급하고 revoked=True 이면 messages/send 거부.
"""

import secrets

from fastapi import APIRouter, Header, HTTPException
from sqlalchemy import select

from binu_server.api.deps import get_current_username
from binu_server.db import session as _db_session
from binu_server.db.normal_e2ee import DeliveryToken
from binu_server.schemas.normal_e2ee import (
    DeliveryTokenIssueReq,
    DeliveryTokenRevokeReq,
)

router = APIRouter()


@router.post("/delivery_tokens/issue")
async def issue_token(
    body: DeliveryTokenIssueReq, authorization: str | None = Header(default=None)
):
    caller = await get_current_username(authorization)
    # 자기 자신을 for_user 로 두는 흐름이 정석. 다른 사용자를 위해 발급하는
    # 경우는 없음(Bob 이 Alice 에게 발급 = for_user=Alice? 아니. spec 은 Bob 이
    # 발급 → Alice 가 소비, for_user 는 "누가 이 토큰을 자기 큐 삽입에 사용할지"
    # 관점에서 recipient(=발급자) 로 해석. 여기선 발급자 == for_user 만 허용.
    if body.for_user != caller:
        raise HTTPException(status_code=403, detail="can only issue for self")
    token_hex = secrets.token_hex(32)
    async with _db_session.AsyncSessionLocal() as session:
        session.add(DeliveryToken(token_hex=token_hex, for_user_id=body.for_user))
        await session.commit()
    return {"token": token_hex, "for_user": body.for_user}


@router.post("/delivery_tokens/revoke")
async def revoke_token(
    body: DeliveryTokenRevokeReq, authorization: str | None = Header(default=None)
):
    caller = await get_current_username(authorization)
    async with _db_session.AsyncSessionLocal() as session:
        row = (
            await session.execute(
                select(DeliveryToken).where(DeliveryToken.token_hex == body.token)
            )
        ).scalar_one_or_none()
        if row is None:
            raise HTTPException(status_code=404, detail="token not found")
        if row.for_user_id != caller:
            raise HTTPException(status_code=403, detail="not your token")
        row.revoked = True
        await session.commit()
    return {"status": "ok"}
