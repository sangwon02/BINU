"""옛 WS 친구 변경 경로(friend_follow · friend_unfollow · friend_add_by_username)는 동작한다.

2026-10-27: friend_add_by_username 은 한 방향만 넣는다(`ADDED` 응답은 그대로). 차단한 쌍에는
두 경로 모두 "없는 사람" 으로 답한다(USER_NOT_FOUND · NOT_REGISTERED).

develop 에 잠깐 들어왔던 친구 교환(QR)은 이 세 경로를 막았다 — Follow 를 직접 바꾸면 교환
기록·지급을 건너뛸 수 있어서였다. 교환을 뺀 지금은 막을 이유가 없고, 운영(main)은 처음부터
이 경로를 받는다(옛 Kotlin Android 앱이 쓴다). 운영과 같은 동작인지 여기서 고정한다.

httpx ASGITransport 는 WebSocket 을 지원하지 않고, 이 저장소의 starlette TestClient 는
설치된 httpx 와 맞지 않는다. 그래서 `/ws` 핸들러에 최소 소켓을 직접 넣는다 — 인증·
세션 세대 확인·수신 루프는 실제 코드 그대로 돈다.
"""

import pytest
from fastapi import WebSocketDisconnect
from sqlalchemy import select

from binu_server.api.routers.ws import ws_endpoint
from binu_server.db.models import Follow, UserBlock
from tests.integration.test_group_conversations import _register_and_login


class ScriptedWS:
    def __init__(self, token: str, frames: list[dict]):
        self.headers = {"authorization": f"Bearer {token}"}
        self._frames = list(frames)
        self.sent: list[dict] = []
        self.closed_with: int | None = None

    async def accept(self) -> None:
        return None

    async def close(self, code: int = 1000) -> None:
        self.closed_with = code

    async def send_json(self, payload: dict) -> None:
        self.sent.append(payload)

    async def receive_json(self) -> dict:
        if not self._frames:
            raise WebSocketDisconnect()
        return self._frames.pop(0)


async def _follows(client) -> set[tuple[str, str]]:
    async with client.session_factory() as s:
        rows = await s.execute(select(Follow.follower_username, Follow.followee_username))
        return {(a, b) for a, b in rows.all()}


def _acks(ws: ScriptedWS, type_: str) -> list[dict]:
    return [frame for frame in ws.sent if frame.get("type") == type_]


async def test_old_ws_follow_and_unfollow_change_the_follow_row(client):
    token = await _register_and_login(client, "u_jun", "01090004401")
    await _register_and_login(client, "u_hana", "01090004402")

    ws = ScriptedWS(token, [{"type": "friend_follow", "to": "u_hana"}])
    await ws_endpoint(ws)
    assert [a["status"] for a in _acks(ws, "friend_follow_ack")] == ["FOLLOWED"]
    assert await _follows(client) == {("u_jun", "u_hana")}

    ws = ScriptedWS(token, [{"type": "friend_unfollow", "to": "u_hana"}])
    await ws_endpoint(ws)
    assert [a["status"] for a in _acks(ws, "friend_unfollow_ack")] == ["UNFOLLOWED"]
    assert await _follows(client) == set()

    assert [frame for frame in ws.sent if frame.get("type") == "error"] == []


async def test_old_ws_add_by_username_adds_one_way_only(client):
    """2026-10-27 — 한 방향(나 → 상대)만 넣는다. 예전에는 양쪽을 넣어 동의 없이 친구가 됐다.

    옛 클라가 기다리는 `ADDED` 응답은 그대로다. 상대가 맞추가해야 친구가 된다.
    """
    token = await _register_and_login(client, "u_jun", "01090004403")
    await _register_and_login(client, "u_hana", "01090004404")

    ws = ScriptedWS(token, [{"type": "friend_add_by_username", "username": "u_hana"}])
    await ws_endpoint(ws)

    [ack] = _acks(ws, "friend_add_by_username_ack")
    assert (ack["status"], ack["username"]) == ("ADDED", "u_hana")
    assert await _follows(client) == {("u_jun", "u_hana")}

    # 다시 보내면 이미 추가했다는 답(옛 상태 코드 그대로).
    ws = ScriptedWS(token, [{"type": "friend_add_by_username", "username": "u_hana"}])
    await ws_endpoint(ws)
    assert [a["status"] for a in _acks(ws, "friend_add_by_username_ack")] == ["ALREADY_FRIENDS"]


async def _block(client, blocker: str, blocked: str) -> None:
    async with client.session_factory() as s:
        s.add(UserBlock(blocker_username=blocker, blocked_username=blocked))
        await s.commit()


@pytest.mark.parametrize(("blocker", "blocked"), [("u_jun", "u_hana"), ("u_hana", "u_jun")])
async def test_old_ws_add_by_username_hides_a_blocked_pair(client, blocker, blocked):
    token = await _register_and_login(client, "u_jun", "01090004405")
    await _register_and_login(client, "u_hana", "01090004406")
    await _block(client, blocker, blocked)

    ws = ScriptedWS(token, [{"type": "friend_add_by_username", "username": "u_hana"}])
    await ws_endpoint(ws)

    assert [a["status"] for a in _acks(ws, "friend_add_by_username_ack")] == ["USER_NOT_FOUND"]
    assert await _follows(client) == set()


@pytest.mark.parametrize(("blocker", "blocked"), [("u_jun", "u_hana"), ("u_hana", "u_jun")])
async def test_old_ws_follow_hides_a_blocked_pair(client, blocker, blocked):
    token = await _register_and_login(client, "u_jun", "01090004407")
    await _register_and_login(client, "u_hana", "01090004408")
    await _block(client, blocker, blocked)

    ws = ScriptedWS(token, [{"type": "friend_follow", "to": "u_hana"}])
    await ws_endpoint(ws)

    assert [a["status"] for a in _acks(ws, "friend_follow_ack")] == ["NOT_REGISTERED"]
    assert await _follows(client) == set()
