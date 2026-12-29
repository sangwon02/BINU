"""messaging 라우터: /conversations/{id}/messages, /messages*, /signals, /typing,
/conversations/{id}/pending."""

import logging
import os

from fastapi import APIRouter, Header, HTTPException

from binu_server.api.deps import get_current_username, manager
from binu_server.api.routers.normal_devices import me_or_pc, require_pc_device
from binu_server.db.normal_devices import PHONE_DEVICE_ID
from binu_server.schemas import (
    EditMessagePayload,
    PostSignalPayload,
    ReadReceiptPayload,
    SendMessagePayload,
    TypingPayload,
)
from binu_server.security.pc_tokens import is_pc_token
from binu_server.serialization import serialize_receipt
from binu_server.services import normal_read_cursors, pc_signals

logger = logging.getLogger(__name__)

router = APIRouter()


@router.get("/conversations/{room_id}/messages")
async def get_conversation_messages(
    room_id: str,
    authorization: str | None = Header(default=None),
    limit: int = 100,
    before: str | None = None,
):
    return await manager.get_conversation_messages(
        room_id, await get_current_username(authorization), limit, before
    )


@router.post("/messages/{message_id}/read")
async def post_read_receipt(
    message_id: int, body: ReadReceiptPayload, authorization: str | None = Header(default=None)
):
    receipt, message = await manager.upsert_read_receipt(
        message_id, await get_current_username(authorization), body
    )
    return serialize_receipt(receipt, message.room_id)


@router.post("/messages")
async def post_message(body: SendMessagePayload, authorization: str | None = Header(default=None)):
    return await manager.send_rest_message(await get_current_username(authorization), body)


@router.patch("/messages/{message_id}")
async def patch_message(
    message_id: int, body: EditMessagePayload, authorization: str | None = Header(default=None)
):
    return await manager.edit_rest_message(
        message_id, await get_current_username(authorization), body.text
    )


@router.delete("/messages/{message_id}")
async def delete_message(message_id: str, authorization: str | None = Header(default=None)):
    return await manager.delete_rest_message(message_id, await get_current_username(authorization))


def _pc_signal_allowed(body: PostSignalPayload) -> bool:
    """PC 비누 토큰은 일반 1:1 · 일반 단톡의 읽음 · 반응 · 삭제만 — 휴대폰이 보내는 모양 그대로."""
    keys = set(body.payload or {})
    if body.type == "read_cursor":
        if normal_read_cursors.normal_cursor_value(body) is not None:
            target = body.peer_user_id
        elif normal_read_cursors.group_cursor_value(body) is not None:
            target = body.room_id
        else:
            return False
        return body.local_message_id == target and keys <= {"up_to_ts", "req"}
    return pc_signals.normal_action(body) is not None and keys <= {"emoji"}


@router.post("/signals")
async def post_signal(body: PostSignalPayload, authorization: str | None = Header(default=None)):
    pc_on = os.getenv("BINU_PC_ENABLED") == "1"
    from_pc = pc_on and is_pc_token((authorization or "")[7:].strip())
    device_id = PHONE_DEVICE_ID
    if from_pc:
        pc = await require_pc_device(authorization)
        username, device_id = pc.user_id, pc.device_id
        if not _pc_signal_allowed(body):
            raise HTTPException(status_code=403, detail="pc signal not allowed")
    else:
        username = await get_current_username(authorization)
    result = await manager.post_signal(username, body)
    if not pc_on:
        return result
    try:
        if (up_to := normal_read_cursors.normal_cursor_value(body)) is not None:
            await normal_read_cursors.record(username, body.peer_user_id, up_to)
        elif (up_to := normal_read_cursors.group_cursor_value(body)) is not None:
            await normal_read_cursors.record_group(username, body.room_id, up_to)
        elif (action := pc_signals.normal_action(body)) is not None:
            await pc_signals.deliver(username, device_id, action)
    except Exception:
        # 상대 휴대폰에는 예전처럼 이미 갔다 — 기기 쪽에만 못 남겼다. PC 는 다시 보내게 알린다.
        logger.warning("pc signal sync failed user=%s", username, exc_info=True)
        if from_pc:
            raise HTTPException(status_code=503, detail="signal not stored") from None
    return result


@router.post("/typing")
async def post_typing(body: TypingPayload, authorization: str | None = Header(default=None)):
    """'작성 중' 표시 (2026-10-30) — 지금 접속한 상대에게만, 저장 없이 릴레이한다."""
    username = await me_or_pc(authorization)
    if body.secret and is_pc_token((authorization or "")[7:].strip()):
        raise HTTPException(status_code=403, detail="pc signal not allowed")
    return await manager.relay_typing(username, body)


@router.get("/conversations/{room_id}/pending")
async def get_pending(room_id: str, authorization: str | None = Header(default=None)):
    username = await get_current_username(authorization)
    return await manager.get_pending_messages(room_id, username)
