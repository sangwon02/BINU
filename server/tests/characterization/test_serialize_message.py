"""Characterization tests for pure functions in serverPostgres.py.

These tests pin the CURRENT behaviour before any refactor moves functions into
binu_server/. Per CLAUDE.md §4: tests assert what the code ACTUALLY does now.
Target functions:
  - serialize_conversation_summary  (~line 267)
  - _reply_snippet_for              (~line 310)
  - serialize_message_response      (~line 325)

Excluded: resolve_direct_conversation_title (async, DB-dependent).
"""

import json
from datetime import datetime, timezone

from binu_server.db.models import ChatLog, ReadReceipt, Room
from binu_server.serialization import (
    _reply_snippet_for,
    compute_unread_member_count,
    serialize_conversation_summary,
    serialize_message_response,
)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

_TS = datetime(2026, 1, 15, 10, 30, 0, tzinfo=timezone.utc)
_TS2 = datetime(2026, 2, 20, 8, 0, 0, tzinfo=timezone.utc)


def _room(**kwargs) -> Room:
    """Build a detached Room with sensible defaults."""
    r = Room()
    r.id = kwargs.get("id", "r_00000001")
    r.name = kwargs.get("name", "Test Room")
    r.conversation_type = kwargs.get("conversation_type", "normal")
    r.last_message_text = kwargs.get("last_message_text", "hello")
    r.last_message_ts = kwargs.get("last_message_ts", _TS)
    return r


def _log(**kwargs) -> ChatLog:
    """Build a detached ChatLog with sensible defaults for a plain text message.

    Phase 6 (2026-08-03) · media_url · thumbnail_url · mime_type · file_size ·
    protected_media · media_access_status 필드는 · ChatLog 모델에서 삭제됐다 (미디어
    는 봉인 봉투로 전환). 관련 테스트도 함께 삭제됐다.
    """
    log = ChatLog()
    log.id = kwargs.get("id", 1)
    log.room_id = kwargs.get("room_id", "r_00000001")
    log.ts = kwargs.get("ts", _TS)
    log.kind = kwargs.get("kind", "msg")
    log.from_user = kwargs.get("from_user", "alice")
    log.from_nickname = kwargs.get("from_nickname", "Alice")
    log.to_user = kwargs.get("to_user", None)
    log.text = kwargs.get("text", "Hello world")
    log.message_kind = kwargs.get("message_kind", None)
    log.disappear_mode = kwargs.get("disappear_mode", None)
    log.expire_after_sec = kwargs.get("expire_after_sec", None)
    log.expires_at = kwargs.get("expires_at", None)
    log.secret_payload_ref = kwargs.get("secret_payload_ref", None)
    log.edited_at = kwargs.get("edited_at", None)
    log.deleted_at = kwargs.get("deleted_at", None)
    log.reply_to_message_id = kwargs.get("reply_to_message_id", None)
    return log


# ---------------------------------------------------------------------------
# serialize_conversation_summary
# ---------------------------------------------------------------------------


class TestSerializeConversationSummary:
    def test_basic_normal_room_all_fields(self):
        room = _room()
        result = serialize_conversation_summary(room, participants=["alice", "bob"])
        assert result["conversation_id"] == "r_00000001"
        assert result["type"] == "normal"
        assert result["title"] == "Test Room"
        assert result["participant_user_ids"] == ["alice", "bob"]
        assert result["last_message_preview"] == "hello"
        assert result["last_message_at"] == _TS.isoformat()
        assert result["unread_count"] == 0
        assert result["receipt_status"] is None
        assert result["lock_state"] is None
        assert result["secret_visible"] is True

    def test_normal_type_gives_secret_visible_true(self):
        room = _room(conversation_type="normal")
        assert serialize_conversation_summary(room, [])["secret_visible"] is True

    def test_none_conversation_type_defaults_to_normal(self):
        room = _room(conversation_type=None)
        result = serialize_conversation_summary(room, [])
        assert result["type"] == "normal"
        assert result["secret_visible"] is True

    def test_secret_type_gives_secret_visible_none(self):
        room = _room(conversation_type="secret")
        result = serialize_conversation_summary(room, [])
        assert result["type"] == "secret"
        assert result["secret_visible"] is None

    def test_non_normal_type_gives_secret_visible_none(self):
        room = _room(conversation_type="group")
        result = serialize_conversation_summary(room, [])
        assert result["secret_visible"] is None

    def test_title_override_takes_priority_over_room_name(self):
        room = _room(name="Original Name")
        result = serialize_conversation_summary(room, [], title_override="Override Title")
        assert result["title"] == "Override Title"

    def test_no_title_override_uses_room_name(self):
        room = _room(name="My Room")
        result = serialize_conversation_summary(room, [])
        assert result["title"] == "My Room"

    def test_last_message_ts_none_gives_none(self):
        room = _room(last_message_ts=None)
        result = serialize_conversation_summary(room, [])
        assert result["last_message_at"] is None

    def test_last_message_ts_isoformat(self):
        room = _room(last_message_ts=_TS)
        result = serialize_conversation_summary(room, [])
        assert result["last_message_at"] == _TS.isoformat()

    def test_receipt_status_passed_through(self):
        room = _room()
        result = serialize_conversation_summary(room, [], receipt_status="read")
        assert result["receipt_status"] == "read"

    def test_receipt_status_delivered_passed_through(self):
        room = _room()
        result = serialize_conversation_summary(room, [], receipt_status="delivered")
        assert result["receipt_status"] == "delivered"

    def test_unread_count_defaults_zero_and_passes_through(self):
        room = _room()
        # 계산이 없는 경로(그룹 검색 등)는 기본 0, list_conversations 가 넘긴 값은 그대로.
        assert serialize_conversation_summary(room, [])["unread_count"] == 0
        assert serialize_conversation_summary(room, [], unread_count=7)["unread_count"] == 7

    def test_lock_state_always_none(self):
        room = _room()
        assert serialize_conversation_summary(room, [])["lock_state"] is None

    # --- owner_username: 그룹은 Room.owner_username, 그 외는 None ---
    # P2-CD Step 2 (2026-08-03) · 비밀 1:1 은 서버에서 폐기됐다. serialize_secret_key
    # 는 사라졌고 · summary 의 secret_owner_username 파라미터도 제거됐다. 그룹만
    # owner_username 을 노출한다.

    def test_secret_room_owner_stays_none(self):
        # 비밀 1:1 방은 폐기 · 옛 row 가 남아 있어도 owner_username 은 노출 안 됨.
        room = _room(conversation_type="secret")
        assert serialize_conversation_summary(room, [])["owner_username"] is None

    def test_group_room_owner_comes_from_the_room(self):
        room = _room(conversation_type="group")
        room.owner_username = "carol"
        result = serialize_conversation_summary(room, [])
        assert result["owner_username"] == "carol"

    def test_normal_room_never_exposes_an_owner(self):
        room = _room(conversation_type="normal")
        assert serialize_conversation_summary(room, [])["owner_username"] is None

    def test_participant_list_propagated_verbatim(self):
        room = _room()
        participants = ["alice", "bob", "carol"]
        result = serialize_conversation_summary(room, participants)
        assert result["participant_user_ids"] == ["alice", "bob", "carol"]

    def test_empty_participant_list_propagated(self):
        room = _room()
        assert serialize_conversation_summary(room, [])["participant_user_ids"] == []

    def test_last_message_preview_propagated(self):
        room = _room(last_message_text="Latest message content")
        result = serialize_conversation_summary(room, [])
        assert result["last_message_preview"] == "Latest message content"

    def test_last_message_preview_none_propagated(self):
        room = _room(last_message_text=None)
        result = serialize_conversation_summary(room, [])
        assert result["last_message_preview"] is None


# ---------------------------------------------------------------------------
# _reply_snippet_for
# ---------------------------------------------------------------------------


class TestReplySnippetFor:
    def test_deleted_message_returns_korean_deleted_label(self):
        log = _log(deleted_at=_TS)
        assert _reply_snippet_for(log) == "(삭제된 메시지)"

    def test_deleted_takes_priority_over_secret_payload_ref(self):
        log = _log(deleted_at=_TS, secret_payload_ref='{"ciphertext_body": "x"}')
        assert _reply_snippet_for(log) == "(삭제된 메시지)"

    def test_secret_payload_ref_returns_encrypted_label(self):
        log = _log(secret_payload_ref='{"ciphertext_body": "cipher", "body_nonce": "n"}')
        assert _reply_snippet_for(log) == "[Encrypted message]"

    def test_empty_text_returns_none(self):
        # Phase 6 · media_url 필드 폐기 · [미디어] 특수 라벨 · 앱 로컬로 이동.
        log = _log(text="")
        assert _reply_snippet_for(log) is None

    def test_none_text_returns_none(self):
        log = _log(text=None)
        assert _reply_snippet_for(log) is None

    def test_whitespace_only_text_returns_none(self):
        log = _log(text="   ")
        assert _reply_snippet_for(log) is None

    def test_short_text_returned_verbatim(self):
        log = _log(text="Hi there")
        assert _reply_snippet_for(log) == "Hi there"

    def test_text_leading_trailing_whitespace_stripped(self):
        log = _log(text="  hi  ")
        assert _reply_snippet_for(log) == "hi"

    def test_text_exactly_80_chars_not_truncated(self):
        text = "a" * 80
        log = _log(text=text)
        assert _reply_snippet_for(log) == text

    def test_text_81_chars_truncated_with_ellipsis(self):
        text = "a" * 81
        log = _log(text=text)
        assert _reply_snippet_for(log) == "a" * 80 + "..."

    def test_long_text_truncated_at_default_80_chars(self):
        text = "x" * 200
        log = _log(text=text)
        assert _reply_snippet_for(log) == "x" * 80 + "..."

    def test_trailing_whitespace_rstripped_before_ellipsis(self):
        # First 80 chars end in spaces → rstripped before appending "..."
        # 75 a's + 5 spaces + 10 b's = 90 chars total
        text = "a" * 75 + "     " + "b" * 10
        log = _log(text=text)
        assert _reply_snippet_for(log) == "a" * 75 + "..."

    def test_custom_max_len_truncates_at_custom_boundary(self):
        log = _log(text="Hello world")
        assert _reply_snippet_for(log, max_len=5) == "Hello..."

    def test_custom_max_len_no_truncation_when_short_enough(self):
        log = _log(text="Hi")
        assert _reply_snippet_for(log, max_len=5) == "Hi"


# ---------------------------------------------------------------------------
# serialize_message_response
# ---------------------------------------------------------------------------


class TestSerializeMessageResponse:
    # --- basic fields ---

    def test_basic_message_fields(self):
        log = _log()
        result = serialize_message_response(log)
        assert result["message_id"] == "1"
        assert result["conversation_id"] == "r_00000001"
        assert result["sender_user_id"] == "alice"
        assert result["sender_display_name"] == "Alice"
        assert result["sender_device_id"] is None
        assert result["created_at"] == _TS.isoformat()

    def test_message_id_is_stringified_int(self):
        log = _log(id=42)
        assert serialize_message_response(log)["message_id"] == "42"

    # --- kind mapping ---

    def test_kind_msg_maps_to_text(self):
        log = _log(kind="msg")
        assert serialize_message_response(log)["kind"] == "text"

    def test_kind_dm_maps_to_text(self):
        log = _log(kind="dm")
        assert serialize_message_response(log)["kind"] == "text"

    def test_kind_system_maps_to_text(self):
        log = _log(kind="system")
        assert serialize_message_response(log)["kind"] == "text"

    def test_unknown_kind_with_message_kind_uses_message_kind(self):
        log = _log(kind="photo", message_kind="image")
        assert serialize_message_response(log)["kind"] == "image"

    def test_unknown_kind_without_message_kind_falls_back_to_kind(self):
        log = _log(kind="photo", message_kind=None)
        assert serialize_message_response(log)["kind"] == "photo"

    def test_unknown_kind_empty_message_kind_falls_back_to_kind(self):
        log = _log(kind="video", message_kind="")
        # empty string is falsy → log.message_kind or log.kind → log.kind
        assert serialize_message_response(log)["kind"] == "video"

    # --- sender display name ---

    def test_from_nickname_used_as_display_name(self):
        log = _log(from_user="alice", from_nickname="Alice Wonder")
        assert serialize_message_response(log)["sender_display_name"] == "Alice Wonder"

    def test_empty_from_nickname_falls_back_to_from_user(self):
        log = _log(from_user="alice", from_nickname="")
        assert serialize_message_response(log)["sender_display_name"] == "alice"

    def test_none_from_nickname_falls_back_to_from_user(self):
        log = _log(from_user="alice", from_nickname=None)
        assert serialize_message_response(log)["sender_display_name"] == "alice"

    # --- hardcoded / always-constant fields ---

    def test_view_once_always_false(self):
        log = _log()
        assert serialize_message_response(log)["view_once"] is False

    def test_requires_sender_approval_always_false(self):
        log = _log()
        assert serialize_message_response(log)["requires_sender_approval"] is False

    def test_block_capture_always_false(self):
        log = _log()
        assert serialize_message_response(log)["block_capture"] is False

    def test_block_download_always_false(self):
        log = _log()
        assert serialize_message_response(log)["block_download"] is False

    def test_sender_device_id_always_none(self):
        log = _log()
        assert serialize_message_response(log)["sender_device_id"] is None

    # --- text / body fields (plain message) ---

    def test_text_and_plaintext_body_present_for_nonempty_text(self):
        log = _log(text="Hello world")
        result = serialize_message_response(log)
        assert result["text"] == "Hello world"
        assert result["plaintext_body"] == "Hello world"

    def test_empty_string_text_produces_none_text_field(self):
        log = _log(text="")
        result = serialize_message_response(log)
        assert result["text"] is None
        assert result["plaintext_body"] is None

    def test_none_text_produces_none_text_field(self):
        log = _log(text=None)
        result = serialize_message_response(log)
        assert result["text"] is None
        assert result["plaintext_body"] is None

    def test_ciphertext_body_none_without_secret_payload(self):
        log = _log(secret_payload_ref=None)
        result = serialize_message_response(log)
        assert result["ciphertext_body"] is None
        assert result["body_nonce"] is None

    def test_room_key_version_none_without_secret_payload(self):
        log = _log(secret_payload_ref=None)
        assert serialize_message_response(log)["room_key_version"] is None

    # --- deleted message ---

    def test_deleted_message_body_text_cleared(self):
        log = _log(text="secret content", deleted_at=_TS)
        result = serialize_message_response(log)
        assert result["text"] is None
        assert result["plaintext_body"] is None

    def test_deleted_message_deleted_at_isoformat(self):
        log = _log(deleted_at=_TS)
        assert serialize_message_response(log)["deleted_at"] == _TS.isoformat()

    def test_not_deleted_gives_deleted_at_none(self):
        log = _log(deleted_at=None)
        assert serialize_message_response(log)["deleted_at"] is None

    def test_deleted_message_ciphertext_body_is_none_even_with_payload(self):
        payload = json.dumps({"ciphertext_body": "abc", "body_nonce": "nonce"})
        log = _log(deleted_at=_TS, secret_payload_ref=payload)
        result = serialize_message_response(log)
        assert result["ciphertext_body"] is None
        assert result["body_nonce"] is None

    # --- edited message ---

    def test_edited_at_isoformat_when_set(self):
        log = _log(edited_at=_TS2)
        assert serialize_message_response(log)["edited_at"] == _TS2.isoformat()

    def test_edited_at_none_when_not_edited(self):
        log = _log(edited_at=None)
        assert serialize_message_response(log)["edited_at"] is None

    # --- disappear mode / expiry ---

    def test_disappear_mode_none_gives_string_none(self):
        log = _log(disappear_mode=None)
        assert serialize_message_response(log)["disappear_mode"] == "none"

    def test_disappear_mode_value_passed_through(self):
        log = _log(disappear_mode="24h")
        assert serialize_message_response(log)["disappear_mode"] == "24h"

    def test_expire_after_sec_passed_through(self):
        log = _log(expire_after_sec=3600)
        assert serialize_message_response(log)["expire_after_sec"] == 3600

    def test_expire_after_sec_none_when_not_set(self):
        log = _log(expire_after_sec=None)
        assert serialize_message_response(log)["expire_after_sec"] is None

    def test_expires_at_isoformat_when_set(self):
        log = _log(expires_at=_TS2)
        assert serialize_message_response(log)["expires_at"] == _TS2.isoformat()

    def test_expires_at_none_when_not_set(self):
        log = _log(expires_at=None)
        assert serialize_message_response(log)["expires_at"] is None

    # --- reply_to ---

    def test_reply_to_message_id_converted_to_str(self):
        log = _log(reply_to_message_id=99)
        assert serialize_message_response(log)["reply_to_message_id"] == "99"

    def test_reply_to_message_id_none_gives_none(self):
        log = _log(reply_to_message_id=None)
        assert serialize_message_response(log)["reply_to_message_id"] is None

    def test_reply_preview_populates_snippet_and_sender(self):
        log = _log(reply_to_message_id=5)
        preview = {"snippet": "Original message", "sender": "bob"}
        result = serialize_message_response(log, reply_preview=preview)
        assert result["reply_to_snippet"] == "Original message"
        assert result["reply_to_sender"] == "bob"

    def test_no_reply_preview_gives_none_snippet_and_sender(self):
        log = _log()
        result = serialize_message_response(log, reply_preview=None)
        assert result["reply_to_snippet"] is None
        assert result["reply_to_sender"] is None

    # --- secret / encrypted payload ---

    def test_valid_secret_payload_clears_text_and_plaintext_body(self):
        payload = json.dumps(
            {"ciphertext_body": "CIPHER", "body_nonce": "NONCE", "room_key_version": 3}
        )
        log = _log(text="should be hidden", secret_payload_ref=payload)
        result = serialize_message_response(log)
        assert result["text"] is None
        assert result["plaintext_body"] is None

    def test_valid_secret_payload_exposes_ciphertext_and_nonce(self):
        payload = json.dumps(
            {"ciphertext_body": "CIPHER", "body_nonce": "NONCE", "room_key_version": 3}
        )
        log = _log(secret_payload_ref=payload)
        result = serialize_message_response(log)
        assert result["ciphertext_body"] == "CIPHER"
        assert result["body_nonce"] == "NONCE"
        assert result["room_key_version"] == 3

    def test_secret_payload_missing_fields_give_none(self):
        log = _log(secret_payload_ref=json.dumps({}))
        result = serialize_message_response(log)
        assert result["ciphertext_body"] is None
        assert result["body_nonce"] is None
        assert result["room_key_version"] is None

    def test_invalid_json_secret_payload_falls_back_to_plain_text(self):
        log = _log(text="fallback text", secret_payload_ref="not-valid-json{{{")
        result = serialize_message_response(log)
        # Invalid JSON → secret_payload={} (falsy) → text returned as-is
        assert result["text"] == "fallback text"
        assert result["ciphertext_body"] is None

    # --- media fields / access status (Phase 6 폐기) ---
    # 정상채팅 미디어는 봉인 봉투 안 · MediaBody 로만 존재 · 서버 응답에서 · 완전
    # 제거됐다 (media_url · thumbnail_url · mime_type · file_size · access_status).
    # 앱 로컬에서만 · 상태 · 관리.

    # --- receipt_status ---

    def test_receipt_status_passed_through(self):
        log = _log()
        result = serialize_message_response(log, receipt_status="delivered")
        assert result["receipt_status"] == "delivered"

    def test_receipt_status_default_none(self):
        log = _log()
        assert serialize_message_response(log)["receipt_status"] is None

    # --- unread_member_count ---

    def test_unread_member_count_passed_through_and_defaults_none(self):
        log = _log()
        assert serialize_message_response(log)["unread_member_count"] is None
        assert serialize_message_response(log, unread_member_count=3)["unread_member_count"] == 3


# ---------------------------------------------------------------------------
# compute_unread_member_count
# ---------------------------------------------------------------------------


def _receipt(username: str, status: str = "read") -> ReadReceipt:
    receipt = ReadReceipt()
    receipt.message_id = 1
    receipt.username = username
    receipt.status = status
    return receipt


class TestComputeUnreadMemberCount:
    def test_group_counts_members_without_read_receipt(self):
        # 멤버 4명(발신자 alice 포함), bob 만 읽음 → 안읽음 2 (carol, dave).
        count = compute_unread_member_count(
            sender_username="alice",
            participant_usernames=["alice", "bob", "carol", "dave"],
            receipt_rows=[_receipt("bob")],
        )
        assert count == 2

    def test_one_to_one_is_one_until_read_then_zero(self):
        args = {
            "sender_username": "alice",
            "participant_usernames": ["alice", "bob"],
        }
        assert compute_unread_member_count(**args, receipt_rows=[]) == 1
        assert compute_unread_member_count(**args, receipt_rows=[_receipt("bob")]) == 0

    def test_delivered_is_not_read(self):
        count = compute_unread_member_count(
            sender_username="alice",
            participant_usernames=["alice", "bob"],
            receipt_rows=[_receipt("bob", status="delivered")],
        )
        assert count == 1

    def test_sender_and_non_member_receipts_ignored(self):
        # 발신자 자신의 영수증·멤버가 아닌 사람의 영수증은 세지 않는다.
        count = compute_unread_member_count(
            sender_username="alice",
            participant_usernames=["alice", "bob"],
            receipt_rows=[_receipt("alice"), _receipt("mallory")],
        )
        assert count == 1

    def test_never_negative(self):
        assert (
            compute_unread_member_count(
                sender_username="alice",
                participant_usernames=["alice"],
                receipt_rows=[],
            )
            == 0
        )
