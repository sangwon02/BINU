"""Characterization tests for pure functions in serverPostgres.py.

These tests pin the CURRENT behaviour before any refactor moves functions into
binu_server/. Per CLAUDE.md §4: tests assert what the code ACTUALLY does now.
Target functions:
  - normalize_policy_payload
  - serialize_policy
  - serialize_receipt
  - _coerce_receipt_rank
  - compute_durable_receipt_status

P2-CD Step 2 (2026-08-03) · serialize_secret_key 관련 테스트는 폐기됐다 —
SecretConversationKey 테이블 · serialize_secret_key 함수 자체가 제거됐다.

Phase 6 (2026-08-03) · serialize_media_request / MediaAccessRequest 관련
테스트도 폐기됐다 — 서버 사이드 보호 미디어 승인 워크플로우 폐기.
"""

from datetime import datetime, timezone

from binu_server.db.models import (
    ConversationPolicy,
    ReadReceipt,
)
from binu_server.schemas import ConversationPolicyPayload
from binu_server.serialization import (
    _coerce_receipt_rank,
    compute_durable_receipt_status,
    normalize_policy_payload,
    serialize_policy,
    serialize_receipt,
)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

_TS = datetime(2025, 3, 15, 12, 0, 0, tzinfo=timezone.utc)


def _policy(**kwargs) -> ConversationPolicy:
    """Build a detached ConversationPolicy with sensible defaults."""
    p = ConversationPolicy()
    p.room_id = kwargs.get("room_id", "r_aabbccdd")
    p.disappearing_enabled = kwargs.get("disappearing_enabled", False)
    p.default_disappear_after_sec = kwargs.get("default_disappear_after_sec", None)
    p.read_receipt_enabled = kwargs.get("read_receipt_enabled", True)
    p.tap_to_reveal_enabled = kwargs.get("tap_to_reveal_enabled", False)
    p.screen_lock_required = kwargs.get("screen_lock_required", False)
    p.block_capture = kwargs.get("block_capture", False)
    p.block_download = kwargs.get("block_download", False)
    p.updated_at = kwargs.get("updated_at", _TS)
    return p


def _receipt(**kwargs) -> ReadReceipt:
    r = ReadReceipt()
    r.message_id = kwargs.get("message_id", 1)
    r.username = kwargs.get("username", "alice")
    r.device_id = kwargs.get("device_id", "dev_01")
    r.status = kwargs.get("status", "read")
    r.read_at = kwargs.get("read_at", _TS)
    r.updated_at = kwargs.get("updated_at", _TS)
    return r


# ---------------------------------------------------------------------------
# normalize_policy_payload
# ---------------------------------------------------------------------------


class TestNormalizePolicyPayload:
    def test_disappearing_enabled_false_forces_timer_to_none(self):
        payload = ConversationPolicyPayload(
            disappearing_enabled=False,
            default_disappear_after_sec=300,
        )
        result = normalize_policy_payload(payload)
        assert result["disappearing_enabled"] is False
        assert result["default_disappear_after_sec"] is None

    def test_disappearing_enabled_true_preserves_timer(self):
        payload = ConversationPolicyPayload(
            disappearing_enabled=True,
            default_disappear_after_sec=600,
        )
        result = normalize_policy_payload(payload)
        assert result["disappearing_enabled"] is True
        assert result["default_disappear_after_sec"] == 600

    def test_disappearing_enabled_true_timer_none_stays_none(self):
        payload = ConversationPolicyPayload(
            disappearing_enabled=True,
            default_disappear_after_sec=None,
        )
        result = normalize_policy_payload(payload)
        assert result["default_disappear_after_sec"] is None

    def test_returns_dict_with_all_policy_keys(self):
        payload = ConversationPolicyPayload()
        result = normalize_policy_payload(payload)
        expected_keys = {
            "disappearing_enabled",
            "default_disappear_after_sec",
            "read_receipt_enabled",
            "tap_to_reveal_enabled",
            "screen_lock_required",
            "block_capture",
            "block_download",
        }
        assert set(result.keys()) == expected_keys

    def test_default_values_are_correct(self):
        payload = ConversationPolicyPayload()
        result = normalize_policy_payload(payload)
        assert result["disappearing_enabled"] is False
        assert result["default_disappear_after_sec"] is None
        assert result["read_receipt_enabled"] is True
        assert result["tap_to_reveal_enabled"] is False
        assert result["screen_lock_required"] is False
        assert result["block_capture"] is False
        assert result["block_download"] is False

    def test_all_flags_true_are_preserved(self):
        payload = ConversationPolicyPayload(
            disappearing_enabled=True,
            default_disappear_after_sec=60,
            read_receipt_enabled=False,
            tap_to_reveal_enabled=True,
            screen_lock_required=True,
            block_capture=True,
            block_download=True,
        )
        result = normalize_policy_payload(payload)
        assert result["disappearing_enabled"] is True
        assert result["default_disappear_after_sec"] == 60
        assert result["read_receipt_enabled"] is False
        assert result["tap_to_reveal_enabled"] is True
        assert result["screen_lock_required"] is True
        assert result["block_capture"] is True
        assert result["block_download"] is True


# ---------------------------------------------------------------------------
# serialize_policy
# ---------------------------------------------------------------------------


class TestSerializePolicy:
    def test_all_fields_mapped_correctly(self):
        p = _policy()
        result = serialize_policy(p)
        assert result["conversation_id"] == "r_aabbccdd"
        assert result["disappearing_enabled"] is False
        assert result["default_disappear_after_sec"] is None
        assert result["read_receipt_enabled"] is True
        assert result["tap_to_reveal_enabled"] is False
        assert result["screen_lock_required"] is False
        assert result["block_capture"] is False
        assert result["block_download"] is False
        assert result["updated_at"] == _TS.isoformat()

    def test_updated_at_none_serializes_as_none(self):
        p = _policy(updated_at=None)
        result = serialize_policy(p)
        assert result["updated_at"] is None

    def test_updated_at_isoformat_is_string(self):
        p = _policy(updated_at=_TS)
        assert isinstance(serialize_policy(p)["updated_at"], str)

    def test_disappearing_enabled_true_with_timer(self):
        p = _policy(disappearing_enabled=True, default_disappear_after_sec=120)
        result = serialize_policy(p)
        assert result["disappearing_enabled"] is True
        assert result["default_disappear_after_sec"] == 120

    def test_all_flags_true(self):
        p = _policy(
            tap_to_reveal_enabled=True,
            screen_lock_required=True,
            block_capture=True,
            block_download=True,
        )
        result = serialize_policy(p)
        assert result["tap_to_reveal_enabled"] is True
        assert result["screen_lock_required"] is True
        assert result["block_capture"] is True
        assert result["block_download"] is True

    def test_room_id_is_exposed_as_conversation_id(self):
        p = _policy(room_id="r_deadbeef")
        assert serialize_policy(p)["conversation_id"] == "r_deadbeef"


# ---------------------------------------------------------------------------
# serialize_receipt
# ---------------------------------------------------------------------------


class TestSerializeReceipt:
    def test_all_fields_mapped_with_room_id(self):
        r = _receipt()
        result = serialize_receipt(r, "r_aabbccdd")
        assert result["message_id"] == 1
        assert result["conversation_id"] == "r_aabbccdd"
        assert result["username"] == "alice"
        assert result["device_id"] == "dev_01"
        assert result["status"] == "read"
        assert result["read_at"] == _TS.isoformat()
        assert result["updated_at"] == _TS.isoformat()

    def test_room_id_none_propagates(self):
        r = _receipt()
        result = serialize_receipt(r, None)
        assert result["conversation_id"] is None

    def test_read_at_none_serializes_as_none(self):
        r = _receipt(read_at=None)
        result = serialize_receipt(r, "r_aabbccdd")
        assert result["read_at"] is None

    def test_updated_at_none_serializes_as_none(self):
        r = _receipt(updated_at=None)
        result = serialize_receipt(r, "r_aabbccdd")
        assert result["updated_at"] is None

    def test_device_id_none_propagates(self):
        r = _receipt(device_id=None)
        result = serialize_receipt(r, "r_aabbccdd")
        assert result["device_id"] is None

    def test_status_delivered_serialized(self):
        r = _receipt(status="delivered")
        result = serialize_receipt(r, "r_aabbccdd")
        assert result["status"] == "delivered"


# ---------------------------------------------------------------------------
# _coerce_receipt_rank
# ---------------------------------------------------------------------------


class TestCoerceReceiptRank:
    def test_read_returns_2(self):
        assert _coerce_receipt_rank("read") == 2

    def test_delivered_returns_1(self):
        assert _coerce_receipt_rank("delivered") == 1

    def test_sent_returns_1(self):
        assert _coerce_receipt_rank("sent") == 1

    def test_none_returns_0(self):
        assert _coerce_receipt_rank(None) == 0

    def test_unknown_string_returns_0(self):
        assert _coerce_receipt_rank("pending") == 0

    def test_empty_string_returns_0(self):
        assert _coerce_receipt_rank("") == 0

    def test_case_sensitive_uppercase_read_returns_0(self):
        # "READ" != "read" so should fall through to 0
        assert _coerce_receipt_rank("READ") == 0


# ---------------------------------------------------------------------------
# compute_durable_receipt_status
# ---------------------------------------------------------------------------


class TestComputeDurableReceiptStatus:
    def test_viewer_not_sender_returns_none(self):
        result = compute_durable_receipt_status(
            viewer_username="alice",
            sender_username="bob",
            participant_usernames=["alice", "bob"],
            receipt_rows=[],
        )
        assert result is None

    def test_no_receipts_from_other_participants_returns_none(self):
        result = compute_durable_receipt_status(
            viewer_username="alice",
            sender_username="alice",
            participant_usernames=["alice", "bob"],
            receipt_rows=[],
        )
        assert result is None

    def test_delivered_status_on_receipt_returns_delivered(self):
        r = _receipt(username="bob", status="delivered")
        result = compute_durable_receipt_status(
            viewer_username="alice",
            sender_username="alice",
            participant_usernames=["alice", "bob"],
            receipt_rows=[r],
        )
        assert result == "delivered"

    def test_sent_status_on_receipt_returns_delivered(self):
        r = _receipt(username="bob", status="sent")
        result = compute_durable_receipt_status(
            viewer_username="alice",
            sender_username="alice",
            participant_usernames=["alice", "bob"],
            receipt_rows=[r],
        )
        assert result == "delivered"

    def test_read_status_on_receipt_returns_read(self):
        r = _receipt(username="bob", status="read")
        result = compute_durable_receipt_status(
            viewer_username="alice",
            sender_username="alice",
            participant_usernames=["alice", "bob"],
            receipt_rows=[r],
        )
        assert result == "read"

    def test_read_beats_delivered(self):
        r_del = _receipt(username="bob", status="delivered")
        r_read = _receipt(username="carol", status="read")
        result = compute_durable_receipt_status(
            viewer_username="alice",
            sender_username="alice",
            participant_usernames=["alice", "bob", "carol"],
            receipt_rows=[r_del, r_read],
        )
        assert result == "read"

    def test_receipt_from_non_participant_is_ignored(self):
        r = _receipt(username="stranger", status="read")
        result = compute_durable_receipt_status(
            viewer_username="alice",
            sender_username="alice",
            participant_usernames=["alice", "bob"],
            receipt_rows=[r],
        )
        assert result is None

    def test_receipt_from_sender_self_is_ignored(self):
        # sender is in participant list; a receipt for the sender themselves should be ignored
        r = _receipt(username="alice", status="read")
        result = compute_durable_receipt_status(
            viewer_username="alice",
            sender_username="alice",
            participant_usernames=["alice", "bob"],
            receipt_rows=[r],
        )
        assert result is None

    def test_none_username_in_participant_list_is_filtered(self):
        # participant_usernames may contain None; these should be excluded silently
        r = _receipt(username="bob", status="read")
        result = compute_durable_receipt_status(
            viewer_username="alice",
            sender_username="alice",
            participant_usernames=["alice", None, "bob"],
            receipt_rows=[r],
        )
        assert result == "read"

    def test_unknown_receipt_status_does_not_upgrade_rank(self):
        r = _receipt(username="bob", status="unknown_status")
        result = compute_durable_receipt_status(
            viewer_username="alice",
            sender_username="alice",
            participant_usernames=["alice", "bob"],
            receipt_rows=[r],
        )
        assert result is None
