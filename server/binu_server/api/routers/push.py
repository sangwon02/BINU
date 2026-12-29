"""push 라우터: /push/register, /push/unregister (Issue #34), /push/badge, /push/live-activity.

앱이 FCM 디바이스 토큰을 등록/해제한다. 등록 주체(username)는 Bearer 에서 뽑으므로
바디에는 담지 않는다 — 남의 계정에 토큰을 심을 수 없다.
"""

from fastapi import APIRouter, Header

from binu_server.api.deps import get_current_username, manager
from binu_server.schemas import (
    LiveActivitySyncReq,
    LiveActivityTokenReq,
    PushBadgeReq,
    PushTokenRegisterReq,
    PushTokenUnregisterReq,
)

router = APIRouter()


@router.post("/push/register")
async def register_push_token(
    body: PushTokenRegisterReq, authorization: str | None = Header(default=None)
):
    current_user = await get_current_username(authorization)
    return await manager.register_push_token(
        current_user,
        token=body.token,
        platform=body.platform,
        device_id=body.device_id,
        language=body.language,
        notify_sound=body.notify_sound,
    )


@router.post("/push/unregister")
async def unregister_push_token(
    body: PushTokenUnregisterReq, authorization: str | None = Header(default=None)
):
    """로그아웃/유저 변경 시. 없는 행이어도 200 (멱등) — 로그아웃을 막지 않는다."""
    current_user = await get_current_username(authorization)
    return await manager.unregister_push_token(current_user, device_id=body.device_id)


@router.post("/push/badge")
async def report_push_badge(body: PushBadgeReq, authorization: str | None = Header(default=None)):
    """앱이 지금 아이콘에 띄운 안읽음 수 (2026-10-20).

    앱이 꺼져 있는 동안 아이폰 아이콘 숫자는 서버가 알림에 실어야 바뀐다. 서버는
    봉투를 못 열어 안읽음을 직접 셀 수 없으니, 앱이 알려 준 숫자에 그 뒤로 보낸 알림
    수를 더한다. 앱은 숫자가 바뀔 때와 백그라운드로 갈 때 보낸다.
    """
    current_user = await get_current_username(authorization)
    return await manager.report_badge(current_user, device_id=body.device_id, count=body.count)


@router.post("/push/live-activity")
async def register_live_activity_token(
    body: LiveActivityTokenReq, authorization: str | None = Header(default=None)
):
    """아이폰 Live Activity 토큰 (2026-10-23) — 편지가 오면 다이내믹 아일랜드에 띄운다.

    ``activity_id`` 가 없으면 push-to-start 토큰(앱이 꺼져 있어도 새로 띄운다), 있으면
    떠 있는 편지 Live Activity 의 update 토큰(같은 사람이 또 보내면 숫자만 올린다).
    """
    current_user = await get_current_username(authorization)
    return await manager.register_live_activity_token(
        current_user, device_id=body.device_id, token=body.token, activity_id=body.activity_id
    )


@router.post("/push/live-activity/sync")
async def sync_live_activities(
    body: LiveActivitySyncReq, authorization: str | None = Header(default=None)
):
    """이 기기에 지금 떠 있는 편지 Live Activity 목록. 없는 것은 잊는다 — 다음 편지는 새로 띄운다."""
    current_user = await get_current_username(authorization)
    return await manager.sync_live_activities(
        current_user, device_id=body.device_id, active_ids=body.active_ids
    )
