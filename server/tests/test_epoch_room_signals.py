from binu_server.services.messaging import is_secret_peer_signal, peer_read_cursor_scope

ROOM = "se_" + "a" * 32


def test_epoch_room_uses_the_secret_rule():
    assert is_secret_peer_signal("secret_epoch_started", ROOM, {})
    assert is_secret_peer_signal("read_cursor", ROOM, {})
    assert not is_secret_peer_signal("read_cursor", "bob", {})


def test_epoch_cursor_never_replaces_the_normal_chat_cursor():
    assert peer_read_cursor_scope(ROOM, {"up_to_ts": 1}, "alice", "bob") is None
    assert peer_read_cursor_scope("bob", {"up_to_ts": 1}, "alice", "bob") == ""
