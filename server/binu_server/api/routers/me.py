"""me 라우터: GET /me, PATCH /me/handle|nickname|bio|privacy, profile-image 업로드/삭제, /handle/suggest.

이름 · 프로필 사진(2026-12-10) · 모듈 확인(2026-12-11)은 PC 토큰도 받는다. 나머지는 휴대폰 로그인만.

/handle/suggest 와 /username/check 는 가입 전 인증 불필요. 나머지는 Bearer JWT 필수.
"""

import base64

from fastapi import APIRouter, BackgroundTasks, File, Header, HTTPException, Path, UploadFile
from fastapi.responses import JSONResponse

from binu_server.api.deps import get_current_username, manager
from binu_server.api.routers.normal_devices import device_or_phone, me_or_pc
from binu_server.db.account_secrets import ACCOUNT_SECRET_VERSION
from binu_server.schemas import (
    ChangeBioReq,
    ChangeHandleReq,
    ChangeNicknameReq,
    ChangePrivacyReq,
    ModuleSeenReq,
)
from binu_server.services import account_deletion
from binu_server.services.account_secrets import read_account_secret

router = APIRouter()

_SECRET_RESPONSE_HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache"}


@router.get("/me/account-secret/{secret_version}")
async def get_account_secret(
    secret_version: int = Path(ge=1, le=0xFFFFFFFF),
    authorization: str | None = Header(default=None),
):
    try:
        username = await get_current_username(authorization)
        if secret_version != ACCOUNT_SECRET_VERSION:
            raise HTTPException(status_code=404, detail="account_secret_version_not_found")
        secret = await read_account_secret(username, secret_version)
        if secret is None:
            raise HTTPException(status_code=409, detail="account_secret_unavailable")
    except HTTPException as exc:
        exc.headers = {**(exc.headers or {}), **_SECRET_RESPONSE_HEADERS}
        raise
    return JSONResponse(
        {
            "username": username,
            "secret_version": secret_version,
            "account_secret_base64": base64.b64encode(secret).decode("ascii"),
        },
        headers=_SECRET_RESPONSE_HEADERS,
    )


@router.get("/me")
async def get_me(authorization: str | None = Header(default=None)):
    return await manager.get_me(await get_current_username(authorization))


@router.delete("/me", status_code=204)
async def delete_me(background: BackgroundTasks, authorization: str | None = Header(default=None)):
    """회원 탈퇴 — 바로 지우고 되돌릴 수 없다. PC 토큰으로는 못 한다(휴대폰 로그인만)."""
    username = await get_current_username(authorization)
    left = await account_deletion.delete_account(manager, username)
    background.add_task(account_deletion.clean_up, manager, username, left)


@router.patch("/me/handle")
async def change_handle(body: ChangeHandleReq, authorization: str | None = Header(default=None)):
    return await manager.change_handle(await get_current_username(authorization), body.handle)


@router.patch("/me/nickname")
async def change_nickname(
    body: ChangeNicknameReq, authorization: str | None = Header(default=None)
):
    return await manager.change_nickname(await me_or_pc(authorization), body.nickname)


@router.patch("/me/bio")
async def change_bio(body: ChangeBioReq, authorization: str | None = Header(default=None)):
    return await manager.change_bio(await get_current_username(authorization), body.bio)


@router.patch("/me/privacy")
async def change_privacy(body: ChangePrivacyReq, authorization: str | None = Header(default=None)):
    """비공개 계정 켜기 · 끄기 (2026-10-27). `{is_private}` 를 돌려준다."""
    return await manager.change_privacy(await get_current_username(authorization), body.is_private)


@router.post("/me/module-seen", status_code=204)
async def report_module_seen(body: ModuleSeenReq, authorization: str | None = Header(default=None)):
    """앱이 뒤에 있거나 꺼져 있을 때 휴대폰 · PC 가 확인한 내 모듈 상태 (2026-12-11)."""
    username, device_id = await device_or_phone(authorization)
    await manager.mark_module_seen(username, device_id, body.attached)


@router.post("/me/profile-image")
async def upload_profile_image(
    file: UploadFile = File(...),
    authorization: str | None = Header(default=None),
):
    username = await me_or_pc(authorization)
    content_type = file.content_type or ""
    image_bytes = await file.read()
    if not image_bytes:
        raise HTTPException(status_code=400, detail="empty file")
    return await manager.save_profile_image(username, image_bytes, content_type)


@router.delete("/me/profile-image")
async def delete_profile_image(authorization: str | None = Header(default=None)):
    return await manager.delete_profile_image(await me_or_pc(authorization))


@router.get("/handle/suggest")
async def suggest_handle():
    return await manager.suggest_handle()


@router.get("/username/check")
async def check_username(username: str):
    return await manager.check_username_available(username)


@router.get("/handle/check")
async def check_handle(handle: str, authorization: str | None = Header(default=None)):
    """@핸들 사전 중복확인. **Bearer 필수** — 열거 방어의 1차 방어선이다.

    `/username/check` 와 달리 인증을 요구한다. 아이디는 가입 전에 확인해야 하지만
    핸들은 이미 계정이 있는 사람만 바꾸기 때문이다.
    """
    requester = await get_current_username(authorization)
    return await manager.check_handle_available(requester, handle)
