"""Characterization tests for serverHelper pure functions.

These lock the CURRENT behaviour before any refactor moves them into the
`binu_server/` package. Per CLAUDE.md §4: "리팩토링 = 전후 테스트 통과".
"""

from datetime import datetime, timezone

import pytest

import binu_server.helpers as h


class TestExtractToken:
    class _FakeWS:
        def __init__(self, headers):
            self.headers = headers

    def test_returns_token_from_bearer_header(self):
        ws = self._FakeWS({"authorization": "Bearer abc.def.ghi"})
        assert h.extract_token(ws) == "abc.def.ghi"

    def test_bearer_is_case_insensitive_and_strips(self):
        ws = self._FakeWS({"authorization": "bearer   spaced.token  "})
        assert h.extract_token(ws) == "spaced.token"

    def test_returns_none_without_header(self):
        assert h.extract_token(self._FakeWS({})) is None

    def test_returns_none_for_non_bearer_scheme(self):
        ws = self._FakeWS({"authorization": "Basic abc"})
        assert h.extract_token(ws) is None


class TestNowUtc:
    def test_is_timezone_aware_utc(self):
        now = h.now_utc()
        assert now.tzinfo is not None
        assert now.utcoffset() == timezone.utc.utcoffset(None)


class TestParseIso:
    def test_parses_z_suffix_as_utc(self):
        dt = h._parse_iso("2026-01-02T03:04:05Z")
        assert dt == datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc)

    def test_parses_explicit_offset(self):
        dt = h._parse_iso("2026-01-02T03:04:05+09:00")
        assert dt.utcoffset().total_seconds() == 9 * 3600


class TestEvt:
    def test_wraps_type_and_timestamp_and_extra(self):
        evt = h._evt("hello", room="r_00000001", n=3)
        assert evt["type"] == "hello"
        assert evt["room"] == "r_00000001"
        assert evt["n"] == 3
        # ts is an ISO-8601 string parseable back to an aware datetime
        assert h._parse_iso(evt["ts"]).tzinfo is not None


class TestIsValidRoomId:
    @pytest.mark.parametrize(
        "rid",
        ["r_00000000", "r_0123abcd", "r_ffffffff"],
    )
    def test_accepts_well_formed_room_ids(self, rid):
        assert h.is_valid_room_id(rid) is True

    @pytest.mark.parametrize(
        "rid",
        [
            "",
            None,
            "r_123",  # too short
            "r_0123abcde",  # too long
            "r_0123ABCD",  # uppercase hex rejected
            "x_0123abcd",  # wrong prefix
            "0123abcd",  # missing prefix
        ],
    )
    def test_rejects_malformed_room_ids(self, rid):
        assert h.is_valid_room_id(rid) is False
