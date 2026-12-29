"""`POST /signals` 의 payload 는 서버가 채우는 이벤트 키를 덮어쓰지 못한다.

2026-11-14 보안 점검: 라이브 경로가 payload 를 이벤트 최상위에 그대로 펼쳐서
`payload={"type": "session_superseded"}` 가 서버 프레임으로 둔갑했다(상대 강제 로그아웃).
"""

import pytest

from binu_server.api.deps import manager
from binu_server.api.routers.ws import ws_endpoint
from binu_server.db.models import RoomMember
from tests.integration.test_group_conversations import (
    _auth,
    _make_group_id,
    _register_and_login,
)
from tests.integration.test_ws_friend_mutations import ScriptedWS


class _OnlineSocket:
    """`manager.user_conns` 에 꽂아 두는 받는 쪽 소켓 — 받은 프레임만 모은다."""

    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send_json(self, payload: dict) -> None:
        self.sent.append(payload)


@pytest.fixture
def online():
    added: list[tuple[str, _OnlineSocket]] = []

    def _go(username: str) -> _OnlineSocket:
        sock = _OnlineSocket()
        manager.user_conns[username].add(sock)
        added.append((username, sock))
        return sock

    yield _go
    for username, sock in added:
        manager.user_conns[username].discard(sock)


_FORGED = {
    "type": "session_superseded",
    "ts": "1999-01-01T00:00:00+00:00",
    "signal_type": "room_blast",
    "sender": "u_victim_owner",
    "local_message_id": "forged",
    "peer_user_id": "u_someone_else",
    # 부가 데이터는 예전처럼 실린다.
    "media_message_id": "m1",
}


async def test_peer_signal_payload_cannot_override_server_keys(client, online):
    token_a = await _register_and_login(client, "u_sig_a", "01090007701")
    await _register_and_login(client, "u_sig_b", "01090007702")
    ws = ScriptedWS(token_a, [{"type": "friend_add_by_username", "username": "u_sig_b"}])
    await ws_endpoint(ws)
    victim = online("u_sig_b")

    resp = await client.post(
        "/signals",
        headers=_auth(token_a),
        json={
            "type": "media_save_request",
            "local_message_id": "real-id",
            "peer_user_id": "u_sig_b",
            "payload": dict(_FORGED),
        },
    )
    assert resp.status_code == 200, resp.text

    [frame] = victim.sent
    assert frame["type"] == "signal"
    assert frame["signal_type"] == "media_save_request"
    assert frame["sender"] == frame["peer_user_id"] == "u_sig_a"
    assert frame["local_message_id"] == "real-id"
    assert frame["ts"] != _FORGED["ts"]
    assert frame["media_message_id"] == "m1"


async def test_room_signal_payload_cannot_override_server_keys(client, online):
    token_a = await _register_and_login(client, "u_sig_c", "01090007703")
    await _register_and_login(client, "u_sig_d", "01090007704")
    ws = ScriptedWS(token_a, [{"type": "friend_add_by_username", "username": "u_sig_d"}])
    await ws_endpoint(ws)
    gid = _make_group_id()
    created = await client.post(
        "/conversations/group",
        json={"id": gid, "title": "sig", "member_usernames": []},
        headers=_auth(token_a),
    )
    assert created.status_code == 200, created.text
    # 멤버를 DB 에 직접 넣는다 — 이 테스트가 보는 것은 신호 조립이지 초대 규칙이 아니다.
    async with client.session_factory() as s:
        s.add(RoomMember(room_id=gid, username="u_sig_d"))
        await s.commit()
    victim = online("u_sig_d")

    resp = await client.post(
        "/signals",
        headers=_auth(token_a),
        json={
            "type": "group_state_changed",
            "local_message_id": "real-id",
            "room_id": gid,
            "payload": {**_FORGED, "room_id": "g_other", "conversation_id": "g_other"},
        },
    )
    assert resp.status_code == 200, resp.text

    frames = [f for f in victim.sent if f.get("signal_type") == "group_state_changed"]
    assert len(frames) == 1, victim.sent
    frame = frames[0]
    assert frame["type"] == "signal"
    assert frame["sender"] == "u_sig_c"
    assert frame["room_id"] == frame["conversation_id"] == gid
    assert frame["local_message_id"] == "real-id"
    assert frame["media_message_id"] == "m1"
    assert all(f.get("type") != "session_superseded" for f in victim.sent)
