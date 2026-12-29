"""Characterization tests · ConnectionManager 실시간 emit + 읽음 영수증 + pending 큐.

Phase 6 (2026-08-03) · 이 파일은 · 옛 `test_realtime_media_chars.py` 에서 ·
create_media_access_request · resolve_media_access_request 관련 테스트를 · 통째로
· 제거하고 · 남은 · _emit_room_event · upsert_read_receipt · get_pending_messages
· 부분만 · 그대로 유지한 · 후속본이다. 서버 사이드 보호 미디어 승인 워크플로우가 ·
· Phase 6 · 커밋에서 · 폐기됐다 · 관련 라우터 · 서비스 · MediaAccessRequest 모델 ·
정상채팅 미디어 필드 (ChatLog.media_url 등) 도 · 함께 삭제.
"""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager
from binu_server.schemas import ReadReceiptPayload

_NORMAL = "r_emit01"
_SECRET = "r_esec01"
_BASE_TS = datetime(2026, 1, 1, 12, 0, 0, tzinfo=timezone.utc)


class FakeWebSocket:
    """Minimal async WebSocket test double."""

    def __init__(self, raise_on_send: bool = False):
        self.accept_calls = 0
        self.sent: list = []
        self.raise_on_send = raise_on_send

    async def accept(self):
        self.accept_calls += 1

    async def send_json(self, data):
        if self.raise_on_send:
            raise RuntimeError("socket is dead")
        self.sent.append(data)

    async def send_text(self, s):
        pass


@pytest_asyncio.fixture
async def harness(monkeypatch):
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    sessionmaker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async with engine.begin() as conn:
        await conn.run_sync(models.Base.metadata.create_all)

    monkeypatch.setattr(database, "AsyncSessionLocal", sessionmaker)

    async with sessionmaker() as s:
        s.add_all(
            [
                models.User(username="alice", password="x", nickname="Alice"),
                models.User(username="bob", password="x", nickname="Bob"),
                models.User(username="carol", password="x", nickname="Carol"),
            ]
        )
        s.add_all(
            [
                models.Room(id=_NORMAL, name="emit-room", conversation_type="normal"),
                models.Room(id=_SECRET, name="secret-emit-room", conversation_type="secret"),
            ]
        )
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id=_NORMAL, username="alice"),
                models.RoomMember(room_id=_NORMAL, username="bob"),
                models.RoomMember(room_id=_SECRET, username="alice"),
                models.RoomMember(room_id=_SECRET, username="bob"),
            ]
        )
        await s.commit()

    manager = ConnectionManager()
    try:
        yield SimpleNamespace(manager=manager, sessionmaker=sessionmaker)
    finally:
        await engine.dispose()


async def _seed_log(
    sessionmaker,
    *,
    room_id=_NORMAL,
    from_user="alice",
    text="hi",
    ts_offset_sec=0,
    kind="msg",
    **extra,
):
    async with sessionmaker() as s:
        log = models.ChatLog(
            room_id=room_id,
            from_user=from_user,
            from_nickname=from_user.capitalize(),
            text=text,
            kind=kind,
            ts=_BASE_TS + timedelta(seconds=ts_offset_sec),
            **extra,
        )
        s.add(log)
        await s.commit()
        return log.id


async def _seed_outbound(
    sessionmaker,
    *,
    local_id,
    sender="alice",
    recipient="bob",
    room_id=_NORMAL,
    kind="message",
    signal_type=None,
    expires_at=None,
    payload_json="{}",
):
    if expires_at is None:
        expires_at = datetime.now(timezone.utc) + timedelta(days=30)

    async with sessionmaker() as s:
        s.add(
            models.OutboundMessage(
                room_id=room_id,
                local_id=local_id,
                sender=sender,
                recipient=recipient,
                kind=kind,
                signal_type=signal_type,
                payload_json=payload_json,
                expires_at=expires_at,
            )
        )
        await s.commit()


async def _get_log(sessionmaker, log_id):
    async with sessionmaker() as s:
        return (
            await s.execute(select(models.ChatLog).where(models.ChatLog.id == log_id))
        ).scalar_one_or_none()


async def _count_outbound(sessionmaker):
    async with sessionmaker() as s:
        return (await s.execute(select(models.OutboundMessage))).scalars().all()


# ===========================================================================
# _emit_room_event
# ===========================================================================


async def test_emit_room_event_sends_flat_event_to_online_member(harness):
    ws = FakeWebSocket()
    await harness.manager.accept("alice", ws)

    await harness.manager._emit_room_event(
        _NORMAL, "message.read", {"message_id": 42, "conversation_id": _NORMAL}
    )

    assert len(ws.sent) == 1
    event = ws.sent[0]
    assert event["type"] == "message.read"
    assert event["message_id"] == 42
    assert event["conversation_id"] == _NORMAL
    assert "ts" in event
    assert "payload" not in event


async def test_emit_room_event_reaches_all_online_members(harness):
    ws_alice = FakeWebSocket()
    ws_bob = FakeWebSocket()
    await harness.manager.accept("alice", ws_alice)
    await harness.manager.accept("bob", ws_bob)

    await harness.manager._emit_room_event(_NORMAL, "ping", {"x": 1})

    assert len(ws_alice.sent) == 1
    assert len(ws_bob.sent) == 1
    assert ws_alice.sent[0]["type"] == "ping"
    assert ws_bob.sent[0]["type"] == "ping"


async def test_emit_room_event_offline_members_receive_nothing(harness):
    await harness.manager._emit_room_event(_NORMAL, "message.read", {"x": 1})


async def test_emit_room_event_partial_online_only_online_gets_event(harness):
    ws_alice = FakeWebSocket()
    await harness.manager.accept("alice", ws_alice)

    await harness.manager._emit_room_event(_NORMAL, "message.read", {"note": "partial"})

    assert len(ws_alice.sent) == 1
    assert ws_alice.sent[0]["note"] == "partial"


async def test_emit_room_event_dead_socket_swallowed_other_delivered(harness):
    dead = FakeWebSocket(raise_on_send=True)
    alive = FakeWebSocket()
    await harness.manager.accept("alice", dead)
    await harness.manager.accept("alice", alive)

    await harness.manager._emit_room_event(_NORMAL, "ping", {"y": 2})

    assert len(alive.sent) == 1
    assert dead.sent == []


# ===========================================================================
# upsert_read_receipt
# ===========================================================================


async def test_upsert_read_receipt_invalid_status_400_before_db(harness):
    log_id = await _seed_log(harness.sessionmaker)
    payload = ReadReceiptPayload(status="seen")
    with pytest.raises(HTTPException) as exc:
        await harness.manager.upsert_read_receipt(log_id, "bob", payload)
    assert exc.value.status_code == 400


async def test_upsert_read_receipt_message_not_found_404(harness):
    payload = ReadReceiptPayload(status="read")
    with pytest.raises(HTTPException) as exc:
        await harness.manager.upsert_read_receipt(999999, "bob", payload)
    assert exc.value.status_code == 404


async def test_upsert_read_receipt_non_member_403(harness):
    log_id = await _seed_log(harness.sessionmaker)
    payload = ReadReceiptPayload(status="read")
    with pytest.raises(HTTPException) as exc:
        await harness.manager.upsert_read_receipt(log_id, "carol", payload)
    assert exc.value.status_code == 403


async def test_upsert_read_receipt_creates_receipt_row(harness):
    log_id = await _seed_log(harness.sessionmaker, from_user="alice")
    payload = ReadReceiptPayload(status="delivered")
    receipt, message = await harness.manager.upsert_read_receipt(log_id, "bob", payload)
    assert receipt.message_id == log_id
    assert receipt.username == "bob"
    assert receipt.status == "delivered"
    assert message.id == log_id


async def test_upsert_read_receipt_upserts_existing_row(harness):
    log_id = await _seed_log(harness.sessionmaker, from_user="alice")
    payload1 = ReadReceiptPayload(status="delivered")
    await harness.manager.upsert_read_receipt(log_id, "bob", payload1)
    payload2 = ReadReceiptPayload(status="read")
    receipt, _ = await harness.manager.upsert_read_receipt(log_id, "bob", payload2)
    assert receipt.status == "read"
    async with harness.sessionmaker() as s:
        rows = (
            (
                await s.execute(
                    select(models.ReadReceipt).where(
                        models.ReadReceipt.message_id == log_id,
                        models.ReadReceipt.username == "bob",
                    )
                )
            )
            .scalars()
            .all()
        )
    assert len(rows) == 1


async def test_upsert_read_receipt_read_by_non_sender_starts_disappear_timer(harness):
    log_id = await _seed_log(
        harness.sessionmaker,
        from_user="alice",
        expire_after_sec=60,
    )
    log_before = await _get_log(harness.sessionmaker, log_id)
    assert log_before.expires_at is None

    payload = ReadReceiptPayload(status="read")
    _, message = await harness.manager.upsert_read_receipt(log_id, "bob", payload)

    assert message.expires_at is not None
    expires = message.expires_at
    now = datetime.now(timezone.utc)
    if expires.tzinfo is None:
        now = now.replace(tzinfo=None)
    assert expires > now


async def test_upsert_read_receipt_sender_read_does_not_start_timer(harness):
    log_id = await _seed_log(
        harness.sessionmaker,
        from_user="alice",
        expire_after_sec=60,
    )
    payload = ReadReceiptPayload(status="read")
    _, message = await harness.manager.upsert_read_receipt(log_id, "alice", payload)
    assert message.expires_at is None


async def test_upsert_read_receipt_second_read_does_not_reset_timer(harness):
    log_id = await _seed_log(
        harness.sessionmaker,
        from_user="alice",
        expire_after_sec=60,
    )
    payload = ReadReceiptPayload(status="read")
    _, msg1 = await harness.manager.upsert_read_receipt(log_id, "bob", payload)
    first_expiry = msg1.expires_at
    assert first_expiry is not None

    _, msg2 = await harness.manager.upsert_read_receipt(log_id, "bob", payload)
    assert msg2.expires_at == first_expiry


async def test_upsert_read_receipt_emits_room_event_when_policy_enabled(harness):
    log_id = await _seed_log(harness.sessionmaker, from_user="alice")
    ws_alice = FakeWebSocket()
    await harness.manager.accept("alice", ws_alice)

    payload = ReadReceiptPayload(status="read")
    await harness.manager.upsert_read_receipt(log_id, "bob", payload)

    assert len(ws_alice.sent) >= 1
    event = ws_alice.sent[-1]
    assert event["type"] == "message.read"
    assert event["message_id"] == log_id
    assert event["username"] == "bob"
    assert event["status"] == "read"


async def test_upsert_read_receipt_no_emit_when_policy_disabled(harness):
    async with harness.sessionmaker() as s:
        s.add(
            models.ConversationPolicy(
                room_id=_NORMAL,
                read_receipt_enabled=False,
            )
        )
        await s.commit()

    log_id = await _seed_log(harness.sessionmaker, from_user="alice")
    ws_alice = FakeWebSocket()
    await harness.manager.accept("alice", ws_alice)

    payload = ReadReceiptPayload(status="read")
    await harness.manager.upsert_read_receipt(log_id, "bob", payload)

    assert ws_alice.sent == []


# ===========================================================================
# get_pending_messages
# ===========================================================================


async def test_get_pending_messages_empty_returns_empty_list(harness):
    result = await harness.manager.get_pending_messages(_NORMAL, "bob")
    assert result == []


async def test_get_pending_messages_returns_message_row(harness):
    import json

    payload_data = {
        "ciphertext_body": "CT",
        "body_nonce": "N",
        "room_key_version": 2,
        "from_nickname": "Alice",
    }
    await _seed_outbound(
        harness.sessionmaker,
        local_id="lid-msg-1",
        sender="alice",
        recipient="bob",
        room_id=_NORMAL,
        kind="message",
        payload_json=json.dumps(payload_data),
    )

    result = await harness.manager.get_pending_messages(_NORMAL, "bob")

    assert len(result) == 1
    msg = result[0]
    assert msg["kind"] == "message"
    assert msg["local_id"] == "lid-msg-1"
    assert msg["room_id"] == _NORMAL
    assert msg["conversation_id"] == _NORMAL
    assert msg["from"] == "alice"
    assert msg["from_nickname"] == "Alice"
    assert msg["ciphertext_body"] == "CT"
    assert msg["body_nonce"] == "N"
    assert msg["room_key_version"] == 2


async def test_get_pending_messages_returns_signal_row(harness):
    import json

    await _seed_outbound(
        harness.sessionmaker,
        local_id="lid-sig-1",
        sender="alice",
        recipient="bob",
        room_id=_NORMAL,
        kind="signal",
        signal_type="delete",
        payload_json=json.dumps({"local_message_id": "lid-msg-0"}),
    )

    result = await harness.manager.get_pending_messages(_NORMAL, "bob")

    assert len(result) == 1
    sig = result[0]
    assert sig["kind"] == "signal"
    assert sig["signal_type"] == "delete"
    assert sig["local_message_id"] == "lid-msg-0"
    assert sig["sender"] == "alice"


async def test_get_pending_messages_hard_deletes_after_delivery(harness):
    await _seed_outbound(
        harness.sessionmaker, local_id="lid-del-1", sender="alice", recipient="bob"
    )

    first = await harness.manager.get_pending_messages(_NORMAL, "bob")
    assert len(first) == 1

    second = await harness.manager.get_pending_messages(_NORMAL, "bob")
    assert second == []

    remaining = await _count_outbound(harness.sessionmaker)
    assert remaining == []


async def test_get_pending_messages_excludes_expired_rows(harness):
    past = datetime(2020, 1, 1, tzinfo=timezone.utc)
    await _seed_outbound(
        harness.sessionmaker,
        local_id="lid-expired",
        sender="alice",
        recipient="bob",
        expires_at=past,
    )

    result = await harness.manager.get_pending_messages(_NORMAL, "bob")
    assert result == []


async def test_get_pending_messages_only_returns_own_recipient_rows(harness):
    await _seed_outbound(
        harness.sessionmaker, local_id="lid-alice", sender="alice", recipient="alice"
    )
    result = await harness.manager.get_pending_messages(_NORMAL, "bob")
    assert result == []
