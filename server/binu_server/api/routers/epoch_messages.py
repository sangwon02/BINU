"""Durable opaque body queue and a separate live-only epoch control relay."""

import asyncio
import base64
import hashlib
import json
from dataclasses import dataclass, field
from uuid import uuid4

from fastapi import APIRouter, Header, HTTPException, Path, Query, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import ValidationError
from sqlalchemy import func, select, update

from binu_server.api.deps import get_current_username
from binu_server.db import session as database
from binu_server.db.epoch_messages import EpochMessage
from binu_server.db.models import User
from binu_server.schemas.epoch_messages import EpochControlSend, EpochMessageSend
from binu_server.services import relationships

_HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache"}
MAX_PENDING = 1000
MAX_CONTROL_BYTES = 64 * 1024
SEND_TIMEOUT = 3.0


class NoStoreRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def guarded(request):
            try:
                response = await handler(request)
            except RequestValidationError:
                # Do not reflect opaque ciphertext or bearer material in errors.
                return JSONResponse({"detail": "invalid epoch request"}, 422, headers=_HEADERS)
            except HTTPException as exc:
                return JSONResponse(
                    {"detail": exc.detail},
                    exc.status_code,
                    headers={**(exc.headers or {}), **_HEADERS},
                )
            response.headers.update(_HEADERS)
            return response

        return guarded


router = APIRouter(prefix="/epoch", route_class=NoStoreRoute)


@dataclass(eq=False)
class Connection:
    user_id: str
    authorization: str
    socket: WebSocket
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)


_connections: dict[str, Connection] = {}


async def _close(connection: Connection, code: int = 1008):
    try:
        await asyncio.wait_for(connection.socket.close(code=code), SEND_TIMEOUT)
    except (RuntimeError, WebSocketDisconnect, OSError, TimeoutError):
        pass


async def _send(connection: Connection, payload: dict) -> bool:
    async def send():
        async with connection.send_lock:
            if _connections.get(connection.user_id) is not connection:
                return False
            await get_current_username(connection.authorization)
            await connection.socket.send_json(payload)
            return True

    try:
        return await asyncio.wait_for(send(), SEND_TIMEOUT)
    except (HTTPException, RuntimeError, WebSocketDisconnect, OSError, TimeoutError):
        await _close(connection)
        return False


async def _relation(sender: str, recipient: str) -> bool:
    if sender == recipient:
        return False
    async with database.AsyncSessionLocal() as session:
        return await relationships.can_use_secret(session, sender, recipient)


async def _offline(user_id: str):
    # Presence is not persisted or sent through legacy socket registries.
    for peer in list(_connections.values()):
        if await _relation(user_id, peer.user_id):
            await _send(peer, {"kind": "peer_offline", "peer_id": user_id})


@router.websocket("/relay")
async def relay(socket: WebSocket):
    authorization = socket.headers.get("authorization")
    if authorization is None and socket.query_params.get("token"):
        authorization = "Bearer " + socket.query_params["token"]
    try:
        user_id = await get_current_username(authorization)
    except HTTPException:
        await socket.close(code=1008)
        return
    await socket.accept()
    connection = Connection(user_id, authorization, socket)
    previous = _connections.get(user_id)
    _connections[user_id] = connection
    try:
        if previous is not None:
            await _close(previous)
            await _offline(user_id)
        if not await _send(connection, {"kind": "ready"}):
            return
        while True:
            raw = await socket.receive_text()
            if _connections.get(user_id) is not connection:
                break
            await get_current_username(authorization)
            if len(raw.encode("utf-8")) > MAX_CONTROL_BYTES:
                await _close(connection, 1009)
                break
            try:
                frame = EpochControlSend.model_validate_json(raw)
            except ValidationError:
                await _close(connection)
                break
            if not await _relation(user_id, frame.to_user_id):
                await _send(connection, {"kind": "error", "error": "peer_not_allowed"})
                continue
            # Auth/replacement can change while relation lookup awaits the DB.
            if _connections.get(user_id) is not connection:
                break
            await get_current_username(authorization)
            peer = _connections.get(frame.to_user_id)
            delivered = peer is not None and await _send(
                peer, {"kind": "control", "sender_id": user_id, "payload": frame.payload}
            )
            if not delivered:
                await _send(connection, {"kind": "peer_offline", "peer_id": frame.to_user_id})
    except (HTTPException, WebSocketDisconnect, RuntimeError, KeyError, UnicodeError):
        await _close(connection)
    finally:
        if _connections.get(user_id) is connection:
            del _connections[user_id]
            await _offline(user_id)


async def close_connections():
    connections = list(_connections.values())
    _connections.clear()
    await asyncio.gather(*(_close(connection, 1001) for connection in connections))


@router.post("/messages")
async def send_message(body: EpochMessageSend, authorization: str | None = Header(default=None)):
    sender = await get_current_username(authorization)
    if sender == body.recipient_id:
        raise HTTPException(403, "epoch_self_send")
    fingerprint = hashlib.sha256(
        json.dumps(body.model_dump(), sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    async with database.AsyncSessionLocal() as session:
        # Lock both users in a stable order: cross-recipient delivery-ID reuse and
        # recipient queue capacity must serialize across processes, not just tasks.
        for user_id in sorted((sender, body.recipient_id)):
            result = await session.execute(
                update(User)
                .where(User.username == user_id)
                .values(session_epoch=User.session_epoch)
            )
            if result.rowcount != 1:
                raise HTTPException(403, "epoch_peer_not_allowed")
        if not await relationships.can_use_secret(session, sender, body.recipient_id):
            raise HTTPException(403, "epoch_peer_not_allowed")
        row = (
            await session.execute(
                select(EpochMessage).where(
                    EpochMessage.sender_id == sender, EpochMessage.delivery_id == body.delivery_id
                )
            )
        ).scalar_one_or_none()
        if row is not None:
            if row.content_hash != fingerprint:
                raise HTTPException(409, "epoch_delivery_conflict")
        else:
            pending = (
                await session.execute(
                    select(func.count())
                    .select_from(EpochMessage)
                    .where(
                        EpochMessage.recipient_id == body.recipient_id,
                        EpochMessage.envelope_base64.is_not(None),
                    )
                )
            ).scalar_one()
            if pending >= MAX_PENDING:
                raise HTTPException(429, "epoch_inbox_full")
            row = EpochMessage(
                receipt_id=uuid4().hex,
                sender_id=sender,
                content_hash=fingerprint,
                **body.model_dump(),
            )
            session.add(row)
        await session.commit()
        receipt_id = row.receipt_id
        has_body = row.envelope_base64 is not None
    peer = _connections.get(body.recipient_id)
    if peer is not None and has_body:
        await _send(peer, {"kind": "message_available"})
    return {"receipt_id": receipt_id}


def _encode_cursor(sequence: int) -> str:
    return base64.urlsafe_b64encode(str(sequence).encode()).decode().rstrip("=")


def _decode_cursor(cursor: str | None) -> int:
    if cursor is None:
        return 0
    try:
        value = int(
            base64.b64decode(cursor + "=" * (-len(cursor) % 4), altchars=b"-_", validate=True)
        )
        if not 0 < value <= 0x7FFFFFFFFFFFFFFF or _encode_cursor(value) != cursor:
            raise ValueError()
        return value
    except (ValueError, UnicodeError):
        raise HTTPException(422, "invalid epoch cursor") from None


@router.get("/messages")
async def pending_messages(
    limit: int = Query(default=100, ge=1, le=100),
    room_id: str | None = Query(
        default=None, pattern=r"^se_[0-9a-f]{32}$", min_length=35, max_length=35
    ),
    cursor: str | None = Query(default=None, min_length=1, max_length=32),
    authorization: str | None = Header(default=None),
):
    recipient = await get_current_username(authorization)
    after = _decode_cursor(cursor)
    filters = [
        EpochMessage.recipient_id == recipient,
        EpochMessage.envelope_base64.is_not(None),
        EpochMessage.id > after,
    ]
    if room_id is not None:
        filters.append(EpochMessage.room_id == room_id)
    async with database.AsyncSessionLocal() as session:
        rows = (
            (
                await session.execute(
                    select(EpochMessage).where(*filters).order_by(EpochMessage.id).limit(limit + 1)
                )
            )
            .scalars()
            .all()
        )
        page = rows[:limit]
        return {
            "next_cursor": _encode_cursor(page[-1].id) if len(rows) > limit else None,
            "messages": [
                {
                    key: getattr(row, key)
                    for key in (
                        "receipt_id",
                        "sender_id",
                        "room_id",
                        "delivery_id",
                        "envelope_base64",
                    )
                }
                for row in page
            ],
        }


@router.delete("/messages/{receipt_id}")
async def acknowledge(
    receipt_id: str = Path(pattern=r"^[0-9a-f]{32}$", min_length=32, max_length=32),
    authorization: str | None = Header(default=None),
):
    recipient = await get_current_username(authorization)
    async with database.AsyncSessionLocal() as session:
        result = await session.execute(
            update(EpochMessage)
            .where(EpochMessage.receipt_id == receipt_id, EpochMessage.recipient_id == recipient)
            .values(envelope_base64=None)
        )
        if result.rowcount != 1:
            raise HTTPException(404, "epoch_receipt_not_found")
        await session.commit()
    return {"ok": True}
