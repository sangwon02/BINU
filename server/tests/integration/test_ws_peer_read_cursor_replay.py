"""`/ws` 접속 — 꺼져 있을 때 온 1:1 읽음 커서를 다시 받는다 (2026-10-27).

실제 경로 그대로: 보낸 사람이 `POST /signals`(peer 축)로 커서를 보내고(받는 사람은 꺼져 있다 —
`delivered: false`), 받는 사람이 `/ws` 에 붙으면 라이브와 같은 프레임을 req 없이 한 장 받는다.
재생이 터져도 접속이 살아 있고 소켓 정리(`finally`)까지 도는지도 고정한다 — 재생은 수신 루프의
try/finally 밖에서 돈다.

재생은 받겠다고 표시한 앱(`/ws?read_cursor_replay=1`)에만 한다. 옛 앱의 일반 1:1 방 화면은 같은
상대의 비밀 1:1 방 커서도 받아서, 접속마다 다시 주면 안 읽은 "1" 이 잘못 사라진다.

`/ws` 핸들러에 최소 소켓을 직접 넣는다(`test_ws_friend_mutations.py` 와 같은 방식).
"""

import pytest

from binu_server.api.deps import manager
from binu_server.api.routers.ws import READ_CURSOR_REPLAY_QUERY, ws_endpoint
from binu_server.services.messaging import PEER_READ_CURSOR_REPLAY_FIELD
from tests.integration.test_group_conversations import _auth, _register_and_login
from tests.integration.test_ws_friend_mutations import ScriptedWS


@pytest.fixture(autouse=True)
def _clean_cursor_memory():
    # 모듈 전역 manager 의 인메모리 상태 — 앞뒤 테스트로 새지 않게.
    manager.peer_read_cursors.clear()
    yield
    manager.peer_read_cursors.clear()


class ReplayWS(ScriptedWS):
    """새 앱 — `/ws?read_cursor_replay=1` 로 붙는다."""

    def __init__(self, token: str, frames: list[dict]):
        super().__init__(token, frames)
        self.query_params = {READ_CURSOR_REPLAY_QUERY: "1"}


def _cursor_frames(ws: ScriptedWS) -> list[dict]:
    return [
        f for f in ws.sent if f.get("type") == "signal" and f.get("signal_type") == "read_cursor"
    ]


async def _friends(client, a: str, a_phone: str, b: str, b_phone: str) -> tuple[str, str]:
    token_a = await _register_and_login(client, a, a_phone)
    token_b = await _register_and_login(client, b, b_phone)
    ws = ScriptedWS(token_a, [{"type": "friend_add_by_username", "username": b}])
    await ws_endpoint(ws)
    return token_a, token_b


async def test_cursor_sent_while_offline_arrives_on_ws_connect(client):
    token_a, token_b = await _friends(client, "u_rc_a", "01090006601", "u_rc_b", "01090006602")

    for up_to, req in ((1_730_000_000_000, 1), (1_730_000_000_500, 0)):
        resp = await client.post(
            "/signals",
            headers=_auth(token_b),
            json={
                "type": "read_cursor",
                "local_message_id": "u_rc_a",
                "peer_user_id": "u_rc_a",
                "payload": {"up_to_ts": up_to, "req": req},
            },
        )
        assert resp.status_code == 200, resp.text
        # 응답은 예전 그대로 — 지금 라이브로 못 갔다.
        assert resp.json()["delivered"] is False

    ws = ReplayWS(token_a, [])
    await ws_endpoint(ws)

    [frame] = _cursor_frames(ws)
    assert frame["sender"] == frame["peer_user_id"] == "u_rc_b"
    assert frame["local_message_id"] == "u_rc_a"
    assert frame["up_to_ts"] == 1_730_000_000_500
    assert "req" not in frame
    assert "room_id" not in frame
    # 다시 준 프레임이라는 표시 — 새 앱의 방 화면은 이 프레임을 받지 않는다.
    assert frame[PEER_READ_CURSOR_REPLAY_FIELD] is True
    assert ws.closed_with is None


async def test_replay_failure_does_not_break_the_ws_connection(client, monkeypatch):
    token_a, _token_b = await _friends(client, "u_rc_c", "01090006603", "u_rc_d", "01090006604")

    async def boom(*_args, **_kw):
        raise RuntimeError("unexpected")

    monkeypatch.setattr(manager, "_replay_peer_read_cursors", boom)

    ws = ReplayWS(token_a, [{"type": "ping"}])
    await ws_endpoint(ws)

    # 수신 루프까지 갔다(ping 에 답했다) · 정상 종료 · 소켓 정리도 돌았다.
    assert [f for f in ws.sent if f.get("type") == "pong"] == [{"type": "pong"}]
    assert ws.closed_with is None
    assert not await manager.is_online("u_rc_c")


async def test_old_app_without_the_flag_gets_no_replay(client):
    """표시 없이 붙는 옛 앱은 예전과 똑같다 — 기억은 남아 표시를 단 접속이 받는다."""
    token_a, token_b = await _friends(client, "u_rc_e", "01090006605", "u_rc_f", "01090006606")
    resp = await client.post(
        "/signals",
        headers=_auth(token_b),
        json={
            "type": "read_cursor",
            "local_message_id": "u_rc_e",
            "peer_user_id": "u_rc_e",
            "payload": {"up_to_ts": 1_730_000_000_000},
        },
    )
    assert resp.status_code == 200, resp.text

    old = ScriptedWS(token_a, [])
    await ws_endpoint(old)
    assert _cursor_frames(old) == []
    assert old.closed_with is None

    # 다른 값이면 표시로 보지 않는다.
    other = ScriptedWS(token_a, [])
    other.query_params = {READ_CURSOR_REPLAY_QUERY: "0"}
    await ws_endpoint(other)
    assert _cursor_frames(other) == []

    new = ReplayWS(token_a, [])
    await ws_endpoint(new)
    assert [f["up_to_ts"] for f in _cursor_frames(new)] == [1_730_000_000_000]
