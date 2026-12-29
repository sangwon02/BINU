"""특성화 테스트: ConnectionManager 의 messaging(메시지) DB 메서드.

P2-CD Step 1 이후 · 1:1 (normal · secret) 은 서버에서 폐기됐다. 남은 것은 그룹
(group · secret_group) 뿐이다. 이 파일의 상당수 테스트가 원래 1:1 릴레이 동작을
박제하고 있었는데, 이제는 "1:1 요청은 거부된다" · "1:1 방의 history 는 빈 배열이다"
같은 새 계약을 대신 박제한다.

대상 (P2-CD Step 1 갱신 후):
  - send_rest_message       — 1:1 (normal · secret) 은 410, secret_group 400,
                              group text 400, 미디어는 ChatLog 유지
  - edit_rest_message       — 소유자/삭제/secret_payload 가드
  - delete_rest_message     — UUID(OutboundMessage)/정수(ChatLog) 두 경로
  - get_history             — 1:1 · group 모두 빈 배열 (남는 데이터는 legacy row 뿐)
  - get_conversation_messages — 멤버십 검사 후 위와 동일
  - list_conversations      — 그룹 (group · secret_group) 만 반환
  - is_relay_room           — group 만 True (1:1 폐기)
  - _append_log             — ChatLog 생성 + room.last 갱신 (모델은 그대로)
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
from binu_server.schemas import SendMessagePayload

_NORMAL = "r_normal01"
_SECRET = "r_secret01"
# 그룹방(conversation_type="group") — Phase 8 릴레이 전환 후에도 **평문 ChatLog 경로**를
# 유지하는 유일한 텍스트 방(일반 1:1 normal 은 relay 로 전환됨). 평문 send 동작
# (ChatLog 생성·사라짐·답장·미리보기)의 회귀 커버리지는 이 방으로 옮겨 유지한다.
_GROUP = "r_group01"


@pytest_asyncio.fixture
async def harness(monkeypatch):
    """in-memory sqlite + 세션메이커 몽키패치 + 기본 시드.

    시드: 사용자 alice/bob/carol, 일반방(alice·bob), 비밀방(alice·bob).
    carol 은 어느 방에도 속하지 않은 비멤버.
    """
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
                models.Room(id=_NORMAL, name="normal-room", conversation_type="normal"),
                models.Room(id=_SECRET, name="secret-room", conversation_type="secret"),
                models.Room(id=_GROUP, name="group-room", conversation_type="group"),
            ]
        )
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id=_NORMAL, username="alice"),
                models.RoomMember(room_id=_NORMAL, username="bob"),
                models.RoomMember(room_id=_SECRET, username="alice"),
                models.RoomMember(room_id=_SECRET, username="bob"),
                models.RoomMember(room_id=_GROUP, username="alice"),
                models.RoomMember(room_id=_GROUP, username="bob"),
            ]
        )
        await s.commit()

    manager = ConnectionManager()
    try:
        yield SimpleNamespace(manager=manager, sessionmaker=sessionmaker)
    finally:
        await engine.dispose()


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
def _send_payload(**kwargs) -> SendMessagePayload:
    kwargs.setdefault("conversation_id", _NORMAL)
    kwargs.setdefault("kind", "text")
    return SendMessagePayload(**kwargs)


_BASE_TS = datetime(2026, 1, 1, 12, 0, 0, tzinfo=timezone.utc)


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
    """ChatLog row 를 명시적 ts 로 직접 삽입(정렬/필터 테스트의 결정성 확보)."""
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
    sessionmaker, *, local_id, sender="alice", recipient="bob", room_id=_SECRET, kind="message"
):
    async with sessionmaker() as s:
        s.add(
            models.OutboundMessage(
                room_id=room_id,
                local_id=local_id,
                sender=sender,
                recipient=recipient,
                kind=kind,
                payload_json="{}",
                expires_at=_BASE_TS + timedelta(days=30),
            )
        )
        await s.commit()


async def _get_log(sessionmaker, log_id):
    async with sessionmaker() as s:
        return (
            await s.execute(select(models.ChatLog).where(models.ChatLog.id == log_id))
        ).scalar_one_or_none()


async def _count_outbound(sessionmaker, **filters):
    async with sessionmaker() as s:
        rows = (await s.execute(select(models.OutboundMessage))).scalars().all()
    return [r for r in rows if all(getattr(r, k) == v for k, v in filters.items())]


# ===========================================================================
# send_rest_message
# ===========================================================================
async def test_send_non_text_kind_501_even_for_member(harness):
    # 501 검사가 멤버십 검사보다 먼저: 멤버 alice 가 image 보내도 501.
    with pytest.raises(HTTPException) as exc:
        await harness.manager.send_rest_message("alice", _send_payload(kind="image"))
    assert exc.value.status_code == 501


async def test_send_non_text_kind_501_takes_precedence_over_membership(harness):
    # 비멤버 carol + 비-text → 멤버십(403)이 아니라 501.
    with pytest.raises(HTTPException) as exc:
        await harness.manager.send_rest_message("carol", _send_payload(kind="file"))
    assert exc.value.status_code == 501


async def test_send_non_member_text_403(harness):
    with pytest.raises(HTTPException) as exc:
        await harness.manager.send_rest_message("carol", _send_payload(text="hello"))
    assert exc.value.status_code == 403


# P2-A: normal group 텍스트도 SKDM 릴레이로 전환됐다 — 서버 `POST /messages`
# 는 group 텍스트를 400 으로 거부하고 실제 전송은 `/messages/send` (Signal
# envelope) 로 이루어진다. group 텍스트가 ChatLog 로 새는 옛 경로는 폐기됐다.
async def test_send_group_text_rejected_400(harness):
    with pytest.raises(HTTPException) as exc:
        await harness.manager.send_rest_message(
            "alice", _send_payload(conversation_id=_GROUP, text="hello")
        )
    assert exc.value.status_code == 400
    assert "signal envelope" in exc.value.detail.lower()
    # ChatLog 도 만들어지지 않는다 — 400 이면 무저장.
    async with harness.sessionmaker() as s:
        logs = (
            (await s.execute(select(models.ChatLog).where(models.ChatLog.room_id == _GROUP)))
            .scalars()
            .all()
        )
    assert logs == []


# --- P2-CD Step 1: 1:1 (normal · secret) REST 폐기 ----------------------------
async def test_send_normal_text_gone_410(harness):
    # P2-CD Step 1: 1:1 (normal) 은 서버 REST 에서 완전 폐기 — 410 Gone.
    with pytest.raises(HTTPException) as exc:
        await harness.manager.send_rest_message(
            "alice",
            _send_payload(conversation_id=_NORMAL, ciphertext_body="CT", body_nonce="N"),
        )
    assert exc.value.status_code == 410
    # OutboundMessage · ChatLog 모두 남지 않는다.
    assert not await _count_outbound(harness.sessionmaker, recipient="bob")
    async with harness.sessionmaker() as s:
        logs = (
            (await s.execute(select(models.ChatLog).where(models.ChatLog.room_id == _NORMAL)))
            .scalars()
            .all()
        )
    assert logs == []


async def test_send_normal_media_kind_501(harness):
    # Phase 6 · 인라인 미디어 (`kind=media`) 는 REST 에서 폐기됐다 · 501.
    # (1:1 방 자체가 폐기라 이 방으론 · text 도 · 410 이지만 · 서버는 · kind
    # 를 · 먼저 · 검증한다.)
    with pytest.raises(HTTPException) as exc:
        await harness.manager.send_rest_message(
            "alice",
            _send_payload(conversation_id=_NORMAL, kind="media"),
        )
    assert exc.value.status_code == 501


async def test_send_secret_text_gone_410(harness):
    with pytest.raises(HTTPException) as exc:
        await harness.manager.send_rest_message(
            "alice",
            _send_payload(conversation_id=_SECRET, ciphertext_body="CT", body_nonce="N"),
        )
    assert exc.value.status_code == 410
    assert not await _count_outbound(harness.sessionmaker, recipient="bob")


# ===========================================================================
# edit_rest_message
# ===========================================================================
async def test_edit_empty_text_400(harness):
    log_id = await _seed_log(harness.sessionmaker)
    with pytest.raises(HTTPException) as exc:
        await harness.manager.edit_rest_message(log_id, "alice", "   ")
    assert exc.value.status_code == 400


async def test_edit_not_found_404(harness):
    with pytest.raises(HTTPException) as exc:
        await harness.manager.edit_rest_message(999999, "alice", "new")
    assert exc.value.status_code == 404


async def test_edit_not_owner_403(harness):
    log_id = await _seed_log(harness.sessionmaker, from_user="alice")
    with pytest.raises(HTTPException) as exc:
        await harness.manager.edit_rest_message(log_id, "bob", "hijack")
    assert exc.value.status_code == 403


async def test_edit_success_updates_text_and_edited_at(harness):
    log_id = await _seed_log(harness.sessionmaker, from_user="alice", text="old")
    result = await harness.manager.edit_rest_message(log_id, "alice", "  new text  ")
    assert result["text"] == "new text"
    assert result["edited_at"] is not None
    log = await _get_log(harness.sessionmaker, log_id)
    assert log.text == "new text" and log.edited_at is not None


async def test_edit_deleted_message_400(harness):
    log_id = await _seed_log(harness.sessionmaker, from_user="alice", deleted_at=_BASE_TS)
    with pytest.raises(HTTPException) as exc:
        await harness.manager.edit_rest_message(log_id, "alice", "new")
    assert exc.value.status_code == 400


async def test_edit_secret_payload_message_400(harness):
    log_id = await _seed_log(harness.sessionmaker, from_user="alice", secret_payload_ref='{"x":1}')
    with pytest.raises(HTTPException) as exc:
        await harness.manager.edit_rest_message(log_id, "alice", "new")
    assert exc.value.status_code == 400


# ===========================================================================
# delete_rest_message
# ===========================================================================
async def test_delete_int_not_found_404(harness):
    with pytest.raises(HTTPException) as exc:
        await harness.manager.delete_rest_message("999999", "alice")
    assert exc.value.status_code == 404


async def test_delete_int_not_owner_403(harness):
    log_id = await _seed_log(harness.sessionmaker, from_user="alice")
    with pytest.raises(HTTPException) as exc:
        await harness.manager.delete_rest_message(str(log_id), "bob")
    assert exc.value.status_code == 403


async def test_delete_int_soft_deletes(harness):
    # Phase 6 · media_url · thumbnail_url 필드 폐기 · secret_payload_ref 초기화 확인.
    log_id = await _seed_log(
        harness.sessionmaker,
        from_user="alice",
        text="secret stuff",
        secret_payload_ref='{"x":1}',
    )
    result = await harness.manager.delete_rest_message(str(log_id), "alice")
    assert result["deleted_at"] is not None
    assert result["text"] is None  # serialize blanks deleted text
    log = await _get_log(harness.sessionmaker, log_id)
    assert log.deleted_at is not None
    assert log.text == ""
    assert log.secret_payload_ref is None


async def test_delete_int_idempotent(harness):
    log_id = await _seed_log(harness.sessionmaker, from_user="alice")
    first = await harness.manager.delete_rest_message(str(log_id), "alice")
    # Second delete returns the serialized (already-deleted) message, no error,
    # and does NOT queue another delete signal.
    second = await harness.manager.delete_rest_message(str(log_id), "alice")
    assert first["deleted_at"] is not None
    assert second["deleted_at"] is not None
    assert second["message_id"] == str(log_id)
    # Only one round of signals queued (from the first delete) to bob.
    signals = await _count_outbound(harness.sessionmaker, kind="signal", recipient="bob")
    assert len(signals) == 1


async def test_delete_uuid_not_found_404(harness):
    with pytest.raises(HTTPException) as exc:
        await harness.manager.delete_rest_message("no-such-uuid", "alice")
    assert exc.value.status_code == 404


async def test_delete_uuid_not_owner_403(harness):
    await _seed_outbound(harness.sessionmaker, local_id="lid-1", sender="bob", recipient="alice")
    with pytest.raises(HTTPException) as exc:
        await harness.manager.delete_rest_message("lid-1", "alice")
    assert exc.value.status_code == 403


async def test_delete_uuid_removes_outbound_and_returns_status(harness):
    await _seed_outbound(harness.sessionmaker, local_id="lid-2", sender="alice", recipient="bob")
    result = await harness.manager.delete_rest_message("lid-2", "alice")
    assert result == {"local_id": "lid-2", "status": "deleted"}
    # Original message rows for that local_id are gone (delete signal is separate).
    msgs = await _count_outbound(harness.sessionmaker, local_id="lid-2", kind="message")
    assert msgs == []
    # A delete signal was queued for the other room member.
    signals = await _count_outbound(harness.sessionmaker, kind="signal")
    assert len(signals) == 1 and signals[0].signal_type == "delete"


# ===========================================================================
# get_history
#
# P2-CD Step 1 · P2-A 이후 · group / normal / secret 방은 텍스트 잔재를 걷어 낸다.
# 유일하게 살아 있는 저장 경로인 미디어 row (그룹 방) 는 그대로 노출된다.
# ===========================================================================
async def test_get_history_normal_room_hides_text_after_p2cd(harness):
    await _seed_log(harness.sessionmaker, text="leftover", ts_offset_sec=0)
    assert await harness.manager.get_history(_NORMAL) == []


async def test_get_history_secret_room_hides_text_after_p2cd(harness):
    await _seed_log(harness.sessionmaker, room_id=_SECRET, text="leftover", ts_offset_sec=0)
    assert await harness.manager.get_history(_SECRET) == []


async def test_get_history_group_room_hides_text_after_p2a(harness):
    await _seed_log(harness.sessionmaker, room_id=_GROUP, text="leftover", ts_offset_sec=0)
    assert await harness.manager.get_history(_GROUP) == []


async def test_get_history_group_room_media_kind_legacy_row(harness):
    # Phase 6 · ChatLog 의 media_url · thumbnail_url · mime_type · file_size ·
    # protected_media · media_access_status 필드가 · 폐기됐다. kind="media"
    # 로 · 남아 있는 · legacy row 는 · 저장 · 조회는 되지만 · media_* 필드는
    # 존재하지 않는다 (봉인 봉투가 · 실제 참조를 · 들고 있다).
    await _seed_log(
        harness.sessionmaker,
        room_id=_GROUP,
        text="",
        kind="media",
        message_kind="media",
        ts_offset_sec=0,
    )
    history = await harness.manager.get_history(_GROUP)
    assert len(history) == 1
    assert history[0]["message_kind"] == "media"


async def test_get_history_empty_room(harness):
    assert await harness.manager.get_history(_NORMAL) == []


# ===========================================================================
# get_conversation_messages
#
# 멤버십 검사(_assert_room_member)는 conversation_type 무관하게 여전히 유효하다 —
# 그 다음 반환은 위 히스토리와 같은 규칙(1:1/group 빈 배열).
# ===========================================================================
async def test_gcm_non_member_403(harness):
    with pytest.raises(HTTPException) as exc:
        await harness.manager.get_conversation_messages(_NORMAL, "carol")
    assert exc.value.status_code == 403


async def test_gcm_empty_returns_empty(harness):
    assert await harness.manager.get_conversation_messages(_NORMAL, "alice") == []


async def test_gcm_normal_room_hides_text_after_p2cd(harness):
    # 옛 ChatLog 텍스트 잔재는 노출 안 됨.
    await _seed_log(harness.sessionmaker, text="leftover")
    msgs = await harness.manager.get_conversation_messages(_NORMAL, "alice")
    assert msgs == []


async def test_gcm_secret_room_hides_text_after_p2cd(harness):
    await _seed_log(harness.sessionmaker, room_id=_SECRET, text="leftover")
    msgs = await harness.manager.get_conversation_messages(_SECRET, "alice")
    assert msgs == []


async def test_gcm_group_room_hides_text_after_p2a(harness):
    await _seed_log(harness.sessionmaker, room_id=_GROUP, text="leftover")
    msgs = await harness.manager.get_conversation_messages(_GROUP, "alice")
    assert msgs == []


async def test_gcm_group_room_media_kind_legacy_row(harness):
    # Phase 6 · media_url 필드 폐기 · row 는 · kind="media" 로 노출되지만 ·
    # 실제 참조는 · 봉인 봉투 (`/messages/send` · message_kind="media-ref") 안.
    await _seed_log(
        harness.sessionmaker,
        room_id=_GROUP,
        text="",
        kind="media",
        message_kind="media",
    )
    msgs = await harness.manager.get_conversation_messages(_GROUP, "alice")
    assert len(msgs) == 1
    assert msgs[0]["kind"] == "media"
    # media_url 필드는 응답 표면에서 · 완전 폐기됐다 (Phase 6 · serialize_message_response).
    assert "media_url" not in msgs[0]


# ===========================================================================
# list_conversations
#
# P2-CD Step 1 · 1:1 (normal · secret) 은 서버 목록에서 사라졌다 — 그룹만 반환.
# ===========================================================================
async def test_list_conversations_returns_group_rooms_only(harness):
    convos = await harness.manager.list_conversations("alice")
    ids = {c["conversation_id"] for c in convos}
    # normal · secret 는 제외 · group 만 남는다.
    assert ids == {_GROUP}


async def test_list_conversations_excludes_non_member(harness):
    assert await harness.manager.list_conversations("carol") == []


async def test_list_conversations_type_filter_secret_returns_empty(harness):
    # 1:1 secret 필터는 이제 빈 배열 — 앱 구버전 호환용 no-op.
    assert (
        await harness.manager.list_conversations("alice", conversation_type="secret") == []
    )


async def test_list_conversations_type_filter_group_returns_group(harness):
    group_only = await harness.manager.list_conversations("alice", conversation_type="group")
    assert [c["conversation_id"] for c in group_only] == [_GROUP]


async def test_list_conversations_preview_group_masked_after_p2a(harness):
    # P2-A: normal group 도 relay 라 서버는 평문을 저장하지 않는다 — 미리보기는
    # 옛 ChatLog 가 남아 있지 않는 한 세팅되지 않는다. 여기선 방금 만든 group 에
    # 어떤 메시지도 없으므로 preview 는 None.
    convos = {c["conversation_id"]: c for c in await harness.manager.list_conversations("alice")}
    assert convos[_GROUP].get("last_message_preview") in (None, "")


# --- P2-CD Step 1: is_relay_room 은 그룹만 True (1:1 폐기) --------------------
async def test_is_relay_room_group_only(harness):
    # 1:1 (normal · secret) 은 서버에서 사라졌으므로 릴레이 판정 대상이 아니다 —
    # WS msg/dm 경로가 그 방에 도달할 일 자체가 없다(라우터/서비스가 각각 410).
    assert await harness.manager.is_relay_room(_NORMAL) is False
    assert await harness.manager.is_relay_room(_SECRET) is False
    assert await harness.manager.is_relay_room(_GROUP) is True


async def test_broadcast_room_message_group_writes_no_chatlog_p2a(harness):
    # P2-A: normal group 도 relay 라 WS 평문 broadcast 는 ChatLog 를 남기지 않는다.
    await harness.manager.broadcast_room_message(_GROUP, "alice", "plaintext", "Alice")
    async with harness.sessionmaker() as s:
        logs = (
            (await s.execute(select(models.ChatLog).where(models.ChatLog.room_id == _GROUP)))
            .scalars()
            .all()
        )
    assert logs == []


async def test_dm_in_room_group_rejected(harness):
    # is_relay_room=True 인 그룹 방은 평문 WS DM 을 여전히 거부한다.
    status_ = await harness.manager.dm_in_room(_GROUP, "alice", "bob", "plaintext", "Alice")
    assert status_ == "E2E_ROOM_REST_ONLY"
    async with harness.sessionmaker() as s:
        logs = (
            (await s.execute(select(models.ChatLog).where(models.ChatLog.room_id == _GROUP)))
            .scalars()
            .all()
        )
    assert logs == []


# ===========================================================================
# _append_log
# ===========================================================================
async def test_append_log_creates_chatlog_and_updates_room_last(harness):
    log = await harness.manager._append_log(_NORMAL, "msg", "hello log", "alice", "Alice")
    assert log.id is not None
    assert log.text == "hello log"
    async with harness.sessionmaker() as s:
        room = (await s.execute(select(models.Room).where(models.Room.id == _NORMAL))).scalar_one()
    assert room.last_message_text == "hello log"
    assert room.last_message_from == "alice"


async def test_append_log_dm_kind_skips_room_last(harness):
    # _update_room_last returns early for dm-kind messages.
    await harness.manager._append_log(_NORMAL, "dm", "dm body", "alice", "Alice", to_user="bob")
    async with harness.sessionmaker() as s:
        room = (await s.execute(select(models.Room).where(models.Room.id == _NORMAL))).scalar_one()
    assert room.last_message_text is None


async def test_append_log_preview_override_used_for_room_last(harness):
    await harness.manager._append_log(
        _NORMAL, "msg", "real text", "alice", "Alice", preview_text_override="[preview]"
    )
    async with harness.sessionmaker() as s:
        room = (await s.execute(select(models.Room).where(models.Room.id == _NORMAL))).scalar_one()
    # Room preview uses the override; the ChatLog itself keeps the real text.
    assert room.last_message_text == "[preview]"
