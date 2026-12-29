"""Characterization tests: friend serializers + follow-request-id helpers.

Pins the CURRENT behaviour of five pure functions in serverPostgres.py:
  - serialize_friend_summary  (~372)
  - serialize_friend_profile  (~383)
  - serialize_friend_request  (~394)
  - build_follow_request_id   (~405)
  - parse_follow_request_id   (~409)

These are ADD-ONLY tests.  Do NOT modify serverPostgres.py.
The User ORM objects are built in-memory; no DB session is required.
"""

import pytest
from fastapi import HTTPException

from binu_server.db.models import User
from binu_server.serialization import (
    build_follow_request_id,
    parse_follow_request_id,
    serialize_friend_profile,
    serialize_friend_request,
    serialize_friend_summary,
)

# ---------------------------------------------------------------------------
# Helpers: build lightweight in-memory User stubs
# ---------------------------------------------------------------------------


def _user(
    username: str,
    nickname: str | None = None,
    extra: str | None = None,
    bio: str | None = None,
) -> User:
    """Instantiate a User ORM object without a DB session."""
    u = User()
    u.username = username
    u.nickname = nickname
    u.extra = extra
    u.bio = bio
    return u


# ---------------------------------------------------------------------------
# serialize_friend_summary
# ---------------------------------------------------------------------------


class TestSerializeFriendSummary:
    def test_all_keys_present(self):
        result = serialize_friend_summary(_user("alice", "Alice"))
        assert set(result.keys()) == {
            "user_id",
            "username",
            "handle",
            "nickname",
            "profile_image_url",
            "is_favorite",
            "is_online",
        }

    def test_user_id_equals_username(self):
        result = serialize_friend_summary(_user("alice"))
        assert result["user_id"] == result["username"] == "alice"

    def test_nickname_returned_when_set(self):
        result = serialize_friend_summary(_user("alice", "Alice Wonderland"))
        assert result["nickname"] == "Alice Wonderland"

    def test_nickname_falls_back_to_username_when_none(self):
        result = serialize_friend_summary(_user("alice", nickname=None))
        assert result["nickname"] == "alice"

    def test_nickname_falls_back_to_username_when_empty_string(self):
        # Empty string is falsy; current code: nickname or username
        result = serialize_friend_summary(_user("alice", nickname=""))
        assert result["nickname"] == "alice"

    def test_profile_image_url_is_always_none(self):
        result = serialize_friend_summary(_user("alice", "Alice"))
        assert result["profile_image_url"] is None

    def test_is_favorite_is_hardcoded_false(self):
        # is_favorite has no parameter — always False regardless of user data
        result = serialize_friend_summary(_user("alice", "Alice"))
        assert result["is_favorite"] is False

    def test_is_online_defaults_to_false(self):
        result = serialize_friend_summary(_user("alice"))
        assert result["is_online"] is False

    def test_is_online_true_when_passed(self):
        result = serialize_friend_summary(_user("alice"), is_online=True)
        assert result["is_online"] is True

    def test_is_favorite_is_false_even_when_is_online_true(self):
        result = serialize_friend_summary(_user("alice"), is_online=True)
        assert result["is_favorite"] is False


# ---------------------------------------------------------------------------
# serialize_friend_profile
# ---------------------------------------------------------------------------


class TestSerializeFriendProfile:
    def test_all_keys_present(self):
        result = serialize_friend_profile(_user("bob", "Bob", "some bio"))
        assert set(result.keys()) == {
            "user_id",
            "username",
            "handle",
            "nickname",
            "profile_image_url",
            "bio",
            "is_online",
            "module_state",
            # 한 방향 추가 · 비공개 · 차단 (2026-10-27) — 일부러 넓힌 키 집합.
            "is_private",
            "follow_relation",
            "i_follow",
            "follows_me",
            "blocked_by_me",
            "can_message",
        }

    def test_relation_fields_default_to_a_stranger_and_pass_through(self):
        # 2026-10-27: 기본값은 "모르는 사람" — 호출부(get_friend_profile)가 늘 채운다.
        result = serialize_friend_profile(_user("bob"))
        assert (
            result["is_private"],
            result["follow_relation"],
            result["i_follow"],
            result["follows_me"],
            result["blocked_by_me"],
            result["can_message"],
        ) == (False, "none", False, False, False, False)
        private = _user("bob")
        private.is_private = True
        result = serialize_friend_profile(
            private,
            follow_relation="requested",
            i_follow=True,
            follows_me=False,
            blocked_by_me=False,
            can_message=False,
        )
        assert result["is_private"] is True
        assert (result["follow_relation"], result["i_follow"]) == ("requested", True)

    def test_module_state_defaults_to_none_and_passes_through(self):
        # 2026-10-21: 친구 프로필 배지의 처음 값. 모르면 None.
        assert serialize_friend_profile(_user("bob"))["module_state"] is None
        result = serialize_friend_profile(_user("bob"), module_state="attached")
        assert result["module_state"] == "attached"

    def test_no_is_favorite_key(self):
        # profile does NOT include is_favorite (unlike summary)
        result = serialize_friend_profile(_user("bob"))
        assert "is_favorite" not in result

    def test_user_id_equals_username(self):
        result = serialize_friend_profile(_user("bob", "Bob"))
        assert result["user_id"] == result["username"] == "bob"

    def test_nickname_falls_back_to_username_when_none(self):
        result = serialize_friend_profile(_user("bob", nickname=None))
        assert result["nickname"] == "bob"

    def test_nickname_falls_back_to_username_when_empty_string(self):
        result = serialize_friend_profile(_user("bob", nickname=""))
        assert result["nickname"] == "bob"

    def test_bio_returned_when_set(self):
        # 2026-06-30: bio 가 별도 컬럼(user.bio)으로 분리. extra 는 더 이상 bio 가 아님.
        result = serialize_friend_profile(_user("bob", bio="Loves coding"))
        assert result["bio"] == "Loves coding"

    def test_bio_is_none_when_bio_none(self):
        result = serialize_friend_profile(_user("bob", bio=None))
        assert result["bio"] is None

    def test_bio_is_none_when_bio_empty_string(self):
        # Empty string is falsy; current code: bio or None → None
        result = serialize_friend_profile(_user("bob", bio=""))
        assert result["bio"] is None

    def test_profile_image_url_is_always_none(self):
        result = serialize_friend_profile(_user("bob", extra="bio"))
        assert result["profile_image_url"] is None

    def test_is_online_defaults_to_false(self):
        result = serialize_friend_profile(_user("bob"))
        assert result["is_online"] is False

    def test_is_online_true_when_passed(self):
        result = serialize_friend_profile(_user("bob"), is_online=True)
        assert result["is_online"] is True


# ---------------------------------------------------------------------------
# serialize_friend_request
# ---------------------------------------------------------------------------


class TestSerializeFriendRequest:
    def test_all_keys_present(self):
        result = serialize_friend_request(
            _user("carol"), "req-1", "pending", "2026-01-01T00:00:00Z"
        )
        assert set(result.keys()) == {
            "request_id",
            "from_user_id",
            "username",
            "handle",
            "nickname",
            "profile_image_url",
            "status",
            "created_at",
            # 2026-10-27 — 한 방향 행의 뜻. 해당 없는 응답은 None.
            "follow_state",
        }

    def test_follow_state_defaults_to_none_and_passes_through(self):
        assert (
            serialize_friend_request(_user("carol"), "r", "pending", None)["follow_state"] is None
        )
        result = serialize_friend_request(
            _user("carol"), "r", "pending", None, follow_state="following"
        )
        assert result["follow_state"] == "following"

    def test_request_id_passthrough(self):
        result = serialize_friend_request(_user("carol"), "req-abc", "pending", None)
        assert result["request_id"] == "req-abc"

    def test_from_user_id_equals_username(self):
        result = serialize_friend_request(_user("carol"), "req-1", "pending", None)
        assert result["from_user_id"] == result["username"] == "carol"

    def test_nickname_returned_when_set(self):
        result = serialize_friend_request(_user("carol", "Carol"), "req-1", "accepted", None)
        assert result["nickname"] == "Carol"

    def test_nickname_falls_back_to_username_when_none(self):
        result = serialize_friend_request(_user("carol", nickname=None), "req-1", "pending", None)
        assert result["nickname"] == "carol"

    def test_nickname_falls_back_to_username_when_empty_string(self):
        result = serialize_friend_request(_user("carol", nickname=""), "req-1", "pending", None)
        assert result["nickname"] == "carol"

    def test_status_passthrough(self):
        for status in ("pending", "accepted", "rejected", "cancelled", "arbitrary"):
            result = serialize_friend_request(_user("carol"), "r", status, None)
            assert result["status"] == status

    def test_created_at_passthrough_string(self):
        result = serialize_friend_request(_user("carol"), "r", "pending", "2026-06-01T12:00:00Z")
        assert result["created_at"] == "2026-06-01T12:00:00Z"

    def test_created_at_passthrough_none(self):
        result = serialize_friend_request(_user("carol"), "r", "pending", None)
        assert result["created_at"] is None


# ---------------------------------------------------------------------------
# build_follow_request_id
# ---------------------------------------------------------------------------


class TestBuildFollowRequestId:
    def test_basic_format(self):
        assert build_follow_request_id("alice", "bob") == "follow-alice-bob"

    def test_format_prefix_is_follow_dash(self):
        result = build_follow_request_id("alice", "bob")
        assert result.startswith("follow-")

    def test_from_username_embedded(self):
        result = build_follow_request_id("alice", "bob")
        assert "alice" in result

    def test_to_username_embedded(self):
        result = build_follow_request_id("alice", "bob")
        assert "bob" in result

    def test_order_matters(self):
        assert build_follow_request_id("alice", "bob") != build_follow_request_id("bob", "alice")

    def test_same_username_both_sides(self):
        result = build_follow_request_id("alice", "alice")
        assert result == "follow-alice-alice"

    def test_hyphenated_from_username_creates_ambiguous_string(self):
        # "alice-smith" contains a hyphen: the built string is indistinguishable
        # from a valid id where from="alice" and to="smith-bob" — this is the
        # known asymmetry between build and parse.
        result = build_follow_request_id("alice-smith", "bob")
        assert result == "follow-alice-smith-bob"

    def test_hyphenated_to_username(self):
        result = build_follow_request_id("alice", "bob-jones")
        assert result == "follow-alice-bob-jones"

    def test_empty_strings_produce_double_dash(self):
        # Degenerate case: empty from/to produce "follow--"  / "follow-alice-"
        assert build_follow_request_id("", "bob") == "follow--bob"
        assert build_follow_request_id("alice", "") == "follow-alice-"
        assert build_follow_request_id("", "") == "follow--"


# ---------------------------------------------------------------------------
# parse_follow_request_id
# ---------------------------------------------------------------------------


class TestParseFollowRequestId:
    def test_basic_round_trip(self):
        rid = build_follow_request_id("alice", "bob")
        assert parse_follow_request_id(rid) == ("alice", "bob")

    def test_canonical_format(self):
        assert parse_follow_request_id("follow-alice-bob") == ("alice", "bob")

    def test_single_char_usernames(self):
        assert parse_follow_request_id("follow-a-b") == ("a", "b")

    def test_missing_prefix_raises_400(self):
        with pytest.raises(HTTPException) as exc_info:
            parse_follow_request_id("foobar")
        assert exc_info.value.status_code == 400
        assert "Unsupported" in exc_info.value.detail

    def test_empty_string_raises_400(self):
        with pytest.raises(HTTPException) as exc_info:
            parse_follow_request_id("")
        assert exc_info.value.status_code == 400
        assert "Unsupported" in exc_info.value.detail

    def test_wrong_prefix_raises_400(self):
        with pytest.raises(HTTPException) as exc_info:
            parse_follow_request_id("req-alice-bob")
        assert exc_info.value.status_code == 400

    def test_prefix_only_no_payload_raises_400(self):
        # "follow-" → payload="" → no hyphen → "Invalid request_id"
        with pytest.raises(HTTPException) as exc_info:
            parse_follow_request_id("follow-")
        assert exc_info.value.status_code == 400
        assert "Invalid" in exc_info.value.detail

    def test_payload_with_no_separator_raises_400(self):
        # "follow-alice" → payload="alice" → no "-" → "Invalid request_id"
        with pytest.raises(HTTPException) as exc_info:
            parse_follow_request_id("follow-alice")
        assert exc_info.value.status_code == 400
        assert "Invalid" in exc_info.value.detail

    def test_empty_from_username_raises_400(self):
        # "follow--bob" → payload="-bob" → partition → ("", "-", "bob") → empty from
        with pytest.raises(HTTPException) as exc_info:
            parse_follow_request_id("follow--bob")
        assert exc_info.value.status_code == 400
        assert "Invalid" in exc_info.value.detail

    def test_empty_to_username_raises_400(self):
        # "follow-alice-" → payload="alice-" → partition → ("alice", "-", "") → empty to
        with pytest.raises(HTTPException) as exc_info:
            parse_follow_request_id("follow-alice-")
        assert exc_info.value.status_code == 400
        assert "Invalid" in exc_info.value.detail

    def test_all_dashes_payload_raises_400(self):
        # "follow---" → payload="--" → partition("-") → ("", "-", "-") → empty from
        with pytest.raises(HTTPException) as exc_info:
            parse_follow_request_id("follow---")
        assert exc_info.value.status_code == 400

    # -----------------------------------------------------------------------
    # KEY ASYMMETRY: partition splits on the FIRST "-" in payload.
    # build("alice-smith", "bob") → "follow-alice-smith-bob"
    # parse("follow-alice-smith-bob") → ("alice", "smith-bob")  ← NOT ("alice-smith", "bob")
    # This means build/parse is NOT a round-trip for usernames that contain "-".
    # -----------------------------------------------------------------------

    def test_hyphenated_from_username_parse_asymmetry(self):
        """parse uses partition so it always splits at the FIRST hyphen in payload.

        build("alice-smith", "bob") produces "follow-alice-smith-bob".
        parse of that string yields ("alice", "smith-bob") — not the original pair.
        This characterises the current (potentially buggy) behaviour exactly.
        """
        built = build_follow_request_id("alice-smith", "bob")
        # built == "follow-alice-smith-bob"
        assert built == "follow-alice-smith-bob"
        from_u, to_u = parse_follow_request_id(built)
        # first-hyphen split gives "alice" and "smith-bob", NOT "alice-smith"/"bob"
        assert from_u == "alice"
        assert to_u == "smith-bob"

    def test_hyphenated_to_username_round_trips_correctly(self):
        """Hyphens in *to_username* survive the round-trip because the first hyphen
        in the payload belongs to the separator between from and to."""
        built = build_follow_request_id("alice", "bob-jones")
        # built == "follow-alice-bob-jones"
        assert built == "follow-alice-bob-jones"
        from_u, to_u = parse_follow_request_id(built)
        # from_u = "alice", to_u = "bob-jones"  (correct round-trip)
        assert from_u == "alice"
        assert to_u == "bob-jones"

    def test_multiple_hyphens_in_to_username_preserved(self):
        # "follow-alice-a-b-c" → payload="alice-a-b-c" → partition → ("alice", "-", "a-b-c")
        assert parse_follow_request_id("follow-alice-a-b-c") == ("alice", "a-b-c")

    def test_returns_tuple_of_two_strings(self):
        result = parse_follow_request_id("follow-alice-bob")
        assert isinstance(result, tuple)
        assert len(result) == 2
        assert all(isinstance(s, str) for s in result)
