"""정상 채팅 identity 등록/조회 (`/identity/*`) — Phase 1 M8.

- POST /identity/register: 앱이 만든 identity_pub 을 서버에 등록. 멱등 —
  같은 user_id 로 다시 호출하면 identity_pub_base64 를 덮어쓰고 updated_at
  만 갱신한다(재설치·재키생성 시 자연스러운 경로).
- GET  /identity/{user_id}: 상대의 identity 공개키 조회.

인증: 기존 Bearer JWT 재사용 (get_current_username).
- 조회(GET)는 누구의 identity 든 가능 — X3DH 상 상대의 identity 조회는 필수 경로.
- 등록(POST)은 **자기 것만**. body 의 user_id 는 wire 호환을 위해 남겨 두지만 Bearer
  의 subject 와 같아야 한다 — 다르면 403. (아래 register_identity 도크스트링 참고)
"""

from datetime import datetime, timezone

from fastapi import APIRouter, Header, HTTPException
from sqlalchemy import delete, select

from binu_server.api.deps import get_current_username
from binu_server.db import session as _db_session
from binu_server.db.models import RetiredUsername, User
from binu_server.db.normal_e2ee import (
    NormalIdentity,
    OneTimePrekey,
    SignedPrekey,
)
from binu_server.schemas.normal_e2ee import IdentityRegisterReq

router = APIRouter()


@router.post("/identity/register", status_code=201)
async def register_identity(
    body: IdentityRegisterReq, authorization: str | None = Header(default=None)
):
    """idempotent: 같은 user_id 로 재호출 시 identity_pub 을 갱신.

    identity_pub 이 실제로 바뀌면 (재설치 · Keystore 손실 후 재생성 등) · 이 사용자
    의 signed_prekeys / one_time_prekeys 는 모두 옛 identity_priv 로 서명된 상태
    라 · 새 identity 로는 검증 불가 · 즉 stale. 자동 wipe 하지 않으면:
      1. 클라가 SPK 재업로드 시 · (user_id, key_id=1) unique 충돌 · 409
      2. 상대가 이 유저 bundle fetch 시 · signature verify FAIL · X3DH 불가
    → 서버가 identity 회전 감지 시 · SPK/OPK 를 · cascading wipe 해서 fresh 재업로
    드가 가능하도록 한다. 상대가 이미 갖고 있던 상대 session 은 · Signal 표준대로
    · Safety Number 변경으로 사용자에게 노출되어야 함 (별도 UX 이슈).

    ⚠️ user_id 는 **Bearer 의 subject 와 같아야 한다** (2026-09-16).

    예전엔 body 의 user_id 를 그대로 믿었다. 그 결과 두 가지가 동시에 일어났다:
      1. 앱이 로그인 도중 자리표시자(전화번호)를 user_id 로 보내면 전화번호 키의
         쓰레기 행이 생기고, 그 사용자의 진짜 id 로는 identity 가 없어 prekey 업로드가
         404 를 영원히 맞는다 → 상대가 "E2EE 키 미등록" 으로 막힌다.
      2. 인증만 됐으면 **남의** user_id 로 identity_pub 을 덮어쓸 수 있었고, 그러면
         위의 cascade wipe 가 그 사람의 prekey 를 전부 지운다. 상대의 신원 키를 내
         것으로 바꿔치기할 수 있다는 뜻이라 E2EE 의 전제가 무너진다.
    prekeys/module_identity 는 처음부터 subject 로 id 를 정한다 — 여기만 예외였다.
    """
    username = await get_current_username(authorization)
    if body.user_id != username:
        raise HTTPException(
            status_code=403, detail="user_id must match the authenticated user"
        )
    async with _db_session.AsyncSessionLocal() as session:
        # 계정이 없으면 받지 않는다 (2026-11-10 · 운영 DB 초기화 대비). 토큰은 살아 있어도 계정
        # 행이 지워졌으면 여기서 막아, 지워진 계정의 신원 키가 다시 생기지 않게 한다. 앱은 이어서
        # `GET /me` 404 로 기기 데이터를 지우고 로그아웃한다.
        if await session.get(User, username) is None:
            raise HTTPException(status_code=404, detail="User not found")
        existing = (
            await session.execute(
                select(NormalIdentity).where(NormalIdentity.user_id == body.user_id)
            )
        ).scalar_one_or_none()
        now = datetime.now(timezone.utc)
        if existing is None:
            session.add(
                NormalIdentity(
                    user_id=body.user_id,
                    identity_pub_base64=body.identity_pub_base64,
                    registered_at=now,
                    updated_at=now,
                )
            )
        else:
            identity_changed = (
                existing.identity_pub_base64 != body.identity_pub_base64
            )
            existing.identity_pub_base64 = body.identity_pub_base64
            existing.updated_at = now
            if identity_changed:
                # identity 회전 · 옛 identity_priv 로 서명된 SPK/OPK 는 무효 ·
                # 새 identity 로 재서명한 새 SPK/OPK 를 · 클라가 다음 호출에서
                # 업로드하도록 · 즉시 · cascade wipe.
                await session.execute(
                    delete(SignedPrekey).where(SignedPrekey.user_id == body.user_id)
                )
                await session.execute(
                    delete(OneTimePrekey).where(OneTimePrekey.user_id == body.user_id)
                )
        await session.commit()
    return {"status": "ok", "user_id": body.user_id}


@router.get("/identity/{user_id}")
async def get_identity(user_id: str, authorization: str | None = Header(default=None)):
    await get_current_username(authorization)
    async with _db_session.AsyncSessionLocal() as session:
        row = (
            await session.execute(
                select(NormalIdentity).where(NormalIdentity.user_id == user_id)
            )
        ).scalar_one_or_none()
        pub = row.identity_pub_base64 if row is not None else None
        if pub is None:
            # 탈퇴한 사람 — 나간 줄 모르는 단톡 멤버의 전송이 실패하지 않게(`RetiredUsername`).
            retired = await session.get(RetiredUsername, user_id.lower())
            pub = retired.identity_pub_base64 if retired is not None else None
    if pub is None:
        raise HTTPException(status_code=404, detail="identity not found")
    return {"user_id": user_id, "identity_pub_base64": pub}
