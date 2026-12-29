"""Unit tests for binu_server.services.group_conversations 의 pure helpers."""

from datetime import timedelta

from binu_server.db.models import RoomInvite
from binu_server.helpers import now_utc
from binu_server.services.group_conversations import (
    generate_invite_token,
    is_invite_active,
)

# --------------------------------------------------------------------------- #
# generate_invite_token
# --------------------------------------------------------------------------- #


def test_generate_invite_token_is_16_hex_chars():
    token = generate_invite_token()
    assert isinstance(token, str)
    assert len(token) == 16
    # hex 문자만.
    int(token, 16)


def test_generate_invite_token_uniqueness_smoke():
    # 1000회 호출에 충돌 0회.
    tokens = {generate_invite_token() for _ in range(1000)}
    assert len(tokens) == 1000


# --------------------------------------------------------------------------- #
# is_invite_active
# --------------------------------------------------------------------------- #


def _make_invite(*, revoked: bool = False, expires_at=None) -> RoomInvite:
    inv = RoomInvite()
    inv.id = 1
    inv.room_id = "r_xxx"
    inv.token = "deadbeefdeadbeef"
    inv.created_by = "alice"
    inv.created_at = now_utc()
    inv.expires_at = expires_at
    inv.revoked = revoked
    return inv


def test_invite_active_no_expiry():
    inv = _make_invite(expires_at=None)
    assert is_invite_active(inv) is True


def test_invite_active_future_expiry():
    inv = _make_invite(expires_at=now_utc() + timedelta(days=7))
    assert is_invite_active(inv) is True


def test_invite_inactive_past_expiry():
    inv = _make_invite(expires_at=now_utc() - timedelta(seconds=1))
    assert is_invite_active(inv) is False


def test_invite_inactive_when_revoked_even_if_unexpired():
    inv = _make_invite(revoked=True, expires_at=now_utc() + timedelta(days=7))
    assert is_invite_active(inv) is False


def test_invite_inactive_when_revoked_with_no_expiry():
    inv = _make_invite(revoked=True, expires_at=None)
    assert is_invite_active(inv) is False


def test_invite_active_respects_at_param():
    # at 을 미래 시점으로 주면 만료 후로 보일 수 있다.
    inv = _make_invite(expires_at=now_utc() + timedelta(seconds=10))
    far_future = now_utc() + timedelta(days=30)
    assert is_invite_active(inv, at=far_future) is False
