"""PC 비누 · 기기별 메시지함 (`/v2/normal/envelopes`, `/v2/normal/subscribe`). 2026-11-24 신설.

구형 `/messages/send` · `/messages/subscribe` 는 계정 하나(휴대폰)에만 배달한다. 여기는 기기마다
따로 쌓고 따로 받는다 — PC 한 대가 받아도 다른 기기 몫은 그대로 남는다.

route:
  direct  다른 사람의 기기에게 1:1         (차단 · 비공개 판정은 구형과 같다)
  group   일반 단톡 멤버의 기기에게         (멤버십 판정은 구형과 같다, 비밀 단톡 불가)
  own     내 다른 기기에게                  (보낸 메시지 동기화 · 휴대폰 ↔ PC 전달 · 이력)
  signal  서버가 넣는 반응 · 삭제 알림       (봉투가 아니라 JSON · `services/pc_signals.py`)
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import uuid
from datetime import timedelta

from fastapi import (
    APIRouter,
    Depends,
    Header,
    HTTPException,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.responses import JSONResponse
from sqlalchemy import delete, select, update

from binu_server.api.deps import require_current_session, verify_token
from binu_server.api.routers.normal_devices import require_pc_enabled, require_principal
from binu_server.api.routers.normal_e2ee.messages import (
    PONG,
    group_key_envelope_verdict,
    is_ping,
    receive_frame,
)
from binu_server.db import session as _db_session
from binu_server.db.normal_devices import PHONE_DEVICE_ID, DeviceQueueItem
from binu_server.helpers import extract_token, now_utc
from binu_server.realtime.manager import manager as realtime_manager
from binu_server.schemas.normal_devices import DeviceEnvelopeBatchReq
from binu_server.security.pc_tokens import is_pc_token
from binu_server.services import relationships
from binu_server.services.normal_devices import load_device_list, resolve_pc_token
from binu_server.services.normal_read_cursors import NORMAL_GROUP_ID

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/v2/normal", dependencies=[Depends(require_pc_enabled)])

QUEUE_TTL_DAYS = 7
DRAIN_PAGE = 100
REVALIDATE_SEC = 5.0
PUSH_ACK_GRACE_SEC = 5.0
SIGNAL_ROUTE = "signal"

# shortcut: 프로세스 하나 안의 소켓 표 — 서버를 여러 프로세스로 늘리면 실시간 전달이 빠진다(큐는 DB 라 재접속 때 받는다).
_sockets: dict[tuple[str, str], set[WebSocket]] = {}
_lock = asyncio.Lock()


async def _attach(key: tuple[str, str], ws: WebSocket) -> None:
    async with _lock:
        _sockets.setdefault(key, set()).add(ws)


async def _detach(key: tuple[str, str], ws: WebSocket) -> None:
    async with _lock:
        conns = _sockets.get(key)
        if conns is not None:
            conns.discard(ws)
            if not conns:
                _sockets.pop(key, None)


async def _push_live(key: tuple[str, str], item: dict) -> None:
    async with _lock:
        conns = list(_sockets.get(key) or ())
    for ws in conns:
        try:
            await ws.send_json(item)
        except Exception:  # noqa: BLE001 — 끊긴 소켓
            await _detach(key, ws)


async def push_to_user_devices(users: set[str], frame: dict, *, pcs_only: bool = False) -> None:
    """그 계정들의 지금 붙어 있는 기기 소켓에 저장하지 않는 알림 하나(`type` 이 있다 — 봉투가 아니다).

    PC 기능 이전 빌드를 포함해 휴대폰 · PC 는 `type` 이 붙은 프레임 중 모르는 것은 건너뛴다.
    """
    async with _lock:
        # shortcut: 모든 소켓 키를 훑는다 — 접속자가 수만 명이 되면 user_id 색인을 따로 둔다.
        keys = [
            k for k in _sockets if k[0] in users and not (pcs_only and k[1] == PHONE_DEVICE_ID)
        ]
    for key in keys:
        await _push_live(key, frame)


async def users_with_pcs_online(users: set[str]) -> set[str]:
    """그중 지금 PC 가 붙어 있는 사람."""
    async with _lock:
        return {user for user, device in _sockets if user in users and device != PHONE_DEVICE_ID}


async def enqueue_signal(
    sender: str, sender_device: str, targets: list[tuple[str, str]], action: dict
) -> None:
    """반응 · 삭제를 그 기기들의 메시지함에 넣는다. 옛 앱 소켓은 모르는 route 라 건너뛴다."""
    body = base64.b64encode(json.dumps(action).encode()).decode()
    rows = [
        DeviceQueueItem(
            recipient_user_id=user,
            recipient_device_id=device,
            sender_user_id=sender,
            sender_device_id=sender_device,
            client_envelope_id=uuid.uuid4().hex,
            delivery_receipt_id=uuid.uuid4().hex,
            route=SIGNAL_ROUTE,
            envelope_base64=body,
        )
        for user, device in targets
    ]
    async with _db_session.AsyncSessionLocal() as db:
        db.add_all(rows)
        await db.commit()
    for row in rows:
        await _push_live((row.recipient_user_id, row.recipient_device_id), _frame(row))


def _frame(row: DeviceQueueItem) -> dict:
    return {
        "delivery_receipt_id": row.delivery_receipt_id,
        "sender_user_id": row.sender_user_id,
        "sender_device_id": row.sender_device_id,
        "route": row.route,
        "group_id": row.group_id,
        "envelope_base64": row.envelope_base64,
    }


async def _verdict(db, sender: str, env) -> str | None:
    """구형 `/messages/send` 와 같은 관계 · 멤버십 판정. None 이면 배달."""
    if env.route == "own":
        return None
    if env.route == "group":
        return await group_key_envelope_verdict(db, env.group_id, sender, env.recipient_user_id)
    if await relationships.is_blocked_either(db, sender, env.recipient_user_id):
        return "blocked"
    if not await relationships.can_send_normal(db, sender, env.recipient_user_id):
        return "recipient_private"
    return None


@router.post("/envelopes")
async def enqueue_normal_device_envelopes(
    body: DeviceEnvelopeBatchReq, authorization: str | None = Header(default=None)
):
    sender_user, sender_device = await require_principal(authorization)
    for env in body.envelopes:
        if env.route == "own" and (
            env.recipient_user_id != sender_user or env.recipient_device_id == sender_device
        ):
            raise HTTPException(status_code=400, detail="own route must target another own device")
        if env.route != "own" and env.recipient_user_id == sender_user:
            raise HTTPException(status_code=400, detail="use own route for own devices")
        if env.route == "group" and not NORMAL_GROUP_ID.fullmatch(env.group_id or ""):
            raise HTTPException(status_code=400, detail="normal group id required")
        if env.route != "group" and env.group_id is not None:
            raise HTTPException(status_code=400, detail="group_id only for group route")

    results: list[dict] = []
    queued: list[tuple[DeviceQueueItem, str | None]] = []
    async with _db_session.AsyncSessionLocal() as db:
        if sender_device == PHONE_DEVICE_ID:
            own = await load_device_list(db, sender_user)
            if own is None or not own["normal_md_v2"]:
                raise HTTPException(status_code=409, detail="phone not registered for pc")

        # 보낼 때 본 기기 목록과 지금 목록이 같아야 한다.
        recipients = dict.fromkeys(env.recipient_user_id for env in body.envelopes)
        lists: dict[str, dict] = {}
        changed: list[dict] = []
        for user_id in recipients:
            current = await load_device_list(db, user_id)
            if current is None:
                raise HTTPException(status_code=404, detail="recipient not found")
            lists[user_id] = current
            if body.device_set_etags.get(user_id) != current["device_set_etag"]:
                changed.append(current)
        if changed:
            return JSONResponse(
                status_code=409, content={"detail": "devices_changed", "lists": changed}
            )

        for env in body.envelopes:
            listed = lists[env.recipient_user_id]
            if env.recipient_device_id not in {d["device_id"] for d in listed["devices"]}:
                raise HTTPException(status_code=409, detail="device not in list")
            if env.recipient_device_id == PHONE_DEVICE_ID and not listed["normal_md_v2"]:
                # 구형 휴대폰은 이 메시지함을 읽지 않는다 — 보내는 쪽이 구형 경로를 써야 한다.
                raise HTTPException(status_code=409, detail="recipient phone is not md2")
            verdict = await _verdict(db, sender_user, env)
            if verdict in ("sender_not_member", "recipient_private"):
                raise HTTPException(status_code=403, detail=verdict)
            entry = {
                "client_envelope_id": env.client_envelope_id,
                "recipient_user_id": env.recipient_user_id,
                "recipient_device_id": env.recipient_device_id,
            }
            if verdict is not None:
                results.append({**entry, "status": "skipped", "reason": verdict})
                continue
            existing = (
                await db.execute(
                    select(DeviceQueueItem.delivery_receipt_id).where(
                        DeviceQueueItem.sender_user_id == sender_user,
                        DeviceQueueItem.sender_device_id == sender_device,
                        DeviceQueueItem.client_envelope_id == env.client_envelope_id,
                        DeviceQueueItem.recipient_user_id == env.recipient_user_id,
                        DeviceQueueItem.recipient_device_id == env.recipient_device_id,
                    )
                )
            ).scalar_one_or_none()
            if existing is not None:
                results.append({**entry, "status": "duplicate", "delivery_receipt_id": existing})
                continue
            row = DeviceQueueItem(
                recipient_user_id=env.recipient_user_id,
                recipient_device_id=env.recipient_device_id,
                sender_user_id=sender_user,
                sender_device_id=sender_device,
                client_envelope_id=env.client_envelope_id,
                delivery_receipt_id=uuid.uuid4().hex,
                route=env.route,
                group_id=None,  # 열이 64자라 66자 단톡 id 는 못 담는다 — 받는 기기는 봉투 안의 방 id 를 쓴다
                envelope_base64=env.envelope_base64,
            )
            db.add(row)
            queued.append((row, env.group_id))
            results.append(
                {**entry, "status": "queued", "delivery_receipt_id": row.delivery_receipt_id}
            )
        await db.commit()

    for row, group_id in queued:
        asyncio.create_task(
            _push_live((row.recipient_user_id, row.recipient_device_id), _frame(row))
        )
        if row.recipient_device_id == PHONE_DEVICE_ID and row.route != "own":
            asyncio.create_task(_notify_phone(row, sender_user, group_id))
    return {"results": results}


async def _notify_phone(row: DeviceQueueItem, sender: str, group_id: str | None) -> None:
    """상대 휴대폰 알림 — 구형 경로와 같이, 소켓이 받아 ack 하지 않았을 때만 보낸다."""
    try:
        async with _lock:
            alive = bool(_sockets.get((row.recipient_user_id, PHONE_DEVICE_ID)))
        if alive:
            await asyncio.sleep(PUSH_ACK_GRACE_SEC)
            async with _db_session.AsyncSessionLocal() as db:
                acked = await db.scalar(
                    select(DeviceQueueItem.acked_at).where(
                        DeviceQueueItem.delivery_receipt_id == row.delivery_receipt_id
                    )
                )
            if acked is not None:
                return
        kwargs = {"conversation_id": group_id} if group_id else {}
        await realtime_manager.push_content_free_to_recipient(
            row.recipient_user_id,
            sender=sender,
            delivery_receipt_id=row.delivery_receipt_id,
            **kwargs,
        )
    except Exception as exc:  # noqa: BLE001 — 알림은 best-effort
        logger.warning("device push failed to=%s: %s", row.recipient_user_id, exc)


async def _principal_from_token(token: str) -> tuple[str, str] | None:
    """WS 용 — 휴대폰은 신형 등록까지 돼 있어야 이 메시지함을 연다."""
    async with _db_session.AsyncSessionLocal() as db:
        if is_pc_token(token):
            row = await resolve_pc_token(db, token)
            return None if row is None else (row.user_id, row.device_id)
        try:
            payload = verify_token(token)
            username = payload.get("sub")
            if not username or await require_current_session(username, payload) is None:
                return None
        except HTTPException:
            return None
        listed = await load_device_list(db, username)
        if listed is None or not listed["normal_md_v2"]:
            return None
        return username, PHONE_DEVICE_ID


async def _drain(key: tuple[str, str], signals: bool) -> list[dict]:
    # 반응 · 삭제를 아는 앱(`?signals=1`)에만 준다 — 모르는 옛 앱은 ack 하지 않아 묶음이 거기서 멈춘다.
    known = [] if signals else [DeviceQueueItem.route != SIGNAL_ROUTE]
    async with _db_session.AsyncSessionLocal() as db:
        rows = (
            await db.execute(
                select(DeviceQueueItem)
                .where(
                    DeviceQueueItem.recipient_user_id == key[0],
                    DeviceQueueItem.recipient_device_id == key[1],
                    DeviceQueueItem.acked_at.is_(None),
                    DeviceQueueItem.queued_at > now_utc() - timedelta(days=QUEUE_TTL_DAYS),
                    *known,
                )
                .order_by(DeviceQueueItem.id)
                .limit(DRAIN_PAGE)
            )
        ).scalars()
        return [_frame(row) for row in rows]


async def _send_page(websocket: WebSocket, key: tuple[str, str], signals: bool) -> set[str] | None:
    """한 묶음을 보낸다. 꽉 찬 묶음이면 그 영수증들을 돌려준다 — 다 ack 되면 다음 묶음을 보낸다."""
    items = await _drain(key, signals)
    for item in items:
        await websocket.send_json(item)
    return {item["delivery_receipt_id"] for item in items} if len(items) >= DRAIN_PAGE else None


async def _ack(key: tuple[str, str], receipt: str) -> bool:
    async with _db_session.AsyncSessionLocal() as db:
        result = await db.execute(
            update(DeviceQueueItem)
            .where(
                DeviceQueueItem.delivery_receipt_id == receipt,
                DeviceQueueItem.recipient_user_id == key[0],
                DeviceQueueItem.recipient_device_id == key[1],
                DeviceQueueItem.acked_at.is_(None),
            )
            .values(acked_at=now_utc(), envelope_base64="")
        )
        await db.commit()
    return (result.rowcount or 0) >= 1


@router.websocket("/subscribe")
async def subscribe_normal_device_messages(websocket: WebSocket):
    # Origin 은 보지 않는다 — 안드로이드 앱(RN)은 서버 주소로 Origin 을 붙여 보낸다(2026-11-25 dev 실기기).
    # 인증은 Authorization 헤더의 토큰이라 브라우저 페이지가 남의 연결을 대신 열 수 없다(쿠키를 안 쓴다).
    token = extract_token(websocket)
    key = await _principal_from_token(token) if token else None
    if key is None:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    await websocket.accept()
    signals = websocket.query_params.get("signals") == "1"
    await _attach(key, websocket)

    async def _watchdog() -> None:
        # 해제 · 만료 · 다른 휴대폰 로그인이면 5초 안에 끊는다.
        while True:
            await asyncio.sleep(REVALIDATE_SEC)
            if await _principal_from_token(token) != key:
                await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
                return

    watchdog = asyncio.create_task(_watchdog())
    try:
        # 쌓인 것은 100통씩 — 한 묶음을 다 ack 하면 다음 묶음을 바로 보낸다({"type":"drain"} 도 된다).
        waiting = await _send_page(websocket, key, signals)
        while True:
            data = await receive_frame(websocket)
            if data is None:
                continue
            if is_ping(data):
                await websocket.send_json(PONG)
                continue
            if data.get("type") == "drain":
                waiting = await _send_page(websocket, key, signals)
                continue
            receipt = data.get("delivery_receipt_id")
            if isinstance(receipt, str):
                ok = await _ack(key, receipt)
                await websocket.send_json(
                    {"type": "ack_result", "delivery_receipt_id": receipt, "ok": ok}
                )
                if waiting is not None:
                    waiting.discard(receipt)
                    if not waiting:
                        waiting = await _send_page(websocket, key, signals)
    except WebSocketDisconnect:
        return
    except Exception:  # noqa: BLE001
        logger.warning("v2 subscribe failed key=%s", key, exc_info=True)
        try:
            await websocket.close(code=status.WS_1011_INTERNAL_ERROR)
        except Exception:  # noqa: BLE001
            pass
    finally:
        watchdog.cancel()
        await _detach(key, websocket)


async def purge_device_queue() -> int:
    """8일 지난 행(받았든 못 받았든) 삭제. 서버 정리 루프가 부른다."""
    async with _db_session.AsyncSessionLocal() as db:
        result = await db.execute(
            delete(DeviceQueueItem).where(
                DeviceQueueItem.queued_at < now_utc() - timedelta(days=QUEUE_TTL_DAYS + 1)
            )
        )
        await db.commit()
    return result.rowcount or 0
