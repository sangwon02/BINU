"""`/messages/subscribe` · `/kauthor/relay` 소켓 루프 (2026-10-20).

starlette TestClient 는 신형 httpx 와 맞지 않아 쓸 수 없다 (test_messages.py 머리말).
대신 ASGI 메시지를 흉내 내는 가짜 소켓으로 핸들러를 직접 돌린다.

고정하는 계약:
  1. `{"type": "ping"}` → `{"type": "pong"}` (앱이 half-open 소켓을 알아채는 유일한 길)
  2. 깨진 프레임 하나가 소켓을 죽이지 않는다
  3. 예상 못 한 예외는 소켓을 **닫는다** (1011) — 예전에는 열린 채로 남아 앱이
     "연결됨" 인 채 아무것도 받지 못했다 (uvicorn 0.24 재현)
"""

import asyncio
import json

import pytest

from binu_server.api.routers.normal_e2ee import kauthor as kauthor_router
from binu_server.api.routers.normal_e2ee import messages as messages_router

pytestmark = pytest.mark.asyncio


class FakeWebSocket:
    def __init__(self, token: str, frames: list[dict]):
        self.headers = {"authorization": f"Bearer {token}"}
        self._inbox: asyncio.Queue = asyncio.Queue()
        for frame in frames:
            self._inbox.put_nowait(frame)
        self.sent: list[dict] = []
        self.closed_with: int | None = None

    async def accept(self) -> None:
        pass

    async def receive(self) -> dict:
        return await self._inbox.get()

    async def send_json(self, data: dict) -> None:
        self.sent.append(data)

    async def close(self, code: int = 1000) -> None:
        self.closed_with = code


def text(payload) -> dict:
    return {"type": "websocket.receive", "text": json.dumps(payload)}


def raw(body: str) -> dict:
    return {"type": "websocket.receive", "text": body}


DISCONNECT = {"type": "websocket.disconnect", "code": 1000}


async def test_subscribe_answers_ping_with_pong(client, register_user):
    token = await register_user(client, "bobby", "pw", "01000000951")
    ws = FakeWebSocket(token, [text({"type": "ping"}), DISCONNECT])

    await messages_router.subscribe_messages(ws)

    assert ws.sent == [{"type": "pong"}]
    assert ws.closed_with is None
    assert await messages_router._snapshot_connections("bobby") == []


async def test_subscribe_survives_malformed_frames(client, register_user, auth_headers, b64):
    """깨진 JSON · 배열 · 빈 프레임은 건너뛰고, 그 뒤 ack 는 그대로 처리한다."""
    sender = await register_user(client, "alice", "pw", "01000000952")
    send = await client.post(
        "/messages/send",
        json={"recipient_id": "bobby", "envelope_base64": b64(b"hi")},
        headers=auth_headers(sender),
    )
    receipt = send.json()["delivery_receipt_id"]
    token = await register_user(client, "bobby", "pw", "01000000953")
    ws = FakeWebSocket(
        token,
        [
            raw("{not json"),
            raw("[1,2]"),
            raw(""),
            text({"delivery_receipt_id": receipt}),
            DISCONNECT,
        ],
    )

    await messages_router.subscribe_messages(ws)

    drained, ack = ws.sent
    assert drained["delivery_receipt_id"] == receipt
    assert ack == {"type": "ack_result", "delivery_receipt_id": receipt, "ok": True}
    assert ws.closed_with is None


async def test_subscribe_closes_socket_on_unexpected_error(client, register_user, monkeypatch):
    async def _boom(*_args, **_kwargs):
        raise RuntimeError("db went away")

    monkeypatch.setattr(messages_router, "_ack_receipt", _boom)
    token = await register_user(client, "bobby", "pw", "01000000954")
    ws = FakeWebSocket(token, [text({"delivery_receipt_id": "r1"})])

    await messages_router.subscribe_messages(ws)

    assert ws.closed_with == 1011
    assert await messages_router._snapshot_connections("bobby") == []
    assert not await messages_router._has_subscriber("bobby")


async def test_subscribe_registers_as_message_subscriber(client, register_user):
    token = await register_user(client, "bobby", "pw", "01000000955")
    ws = FakeWebSocket(token, [])
    task = asyncio.create_task(messages_router.subscribe_messages(ws))
    try:
        for _ in range(50):
            if await messages_router._has_subscriber("bobby"):
                break
            await asyncio.sleep(0.01)
        assert await messages_router._has_subscriber("bobby")
    finally:
        ws._inbox.put_nowait(DISCONNECT)
        await task
    assert not await messages_router._has_subscriber("bobby")


async def test_kauthor_relay_answers_ping_and_ignores_garbage(client, register_user):
    token = await register_user(client, "bobby", "pw", "01000000956")
    ws = FakeWebSocket(token, [raw("garbage"), text({"type": "ping"}), DISCONNECT])

    await kauthor_router.kauthor_relay(ws)

    assert ws.sent == [{"type": "pong"}]
    assert ws.closed_with is None
    # relay 소켓은 메시지 구독자가 아니다 (알림 판정에서 빠진다).
    assert not await messages_router._has_subscriber("bobby")


async def test_kauthor_relay_closes_socket_on_unexpected_error(client, register_user, monkeypatch):
    async def _boom(*_args, **_kwargs):
        raise RuntimeError("db went away")

    monkeypatch.setattr(kauthor_router, "_handle_author_alive", _boom)
    token = await register_user(client, "bobby", "pw", "01000000957")
    ws = FakeWebSocket(token, [text({"kind": "author_alive", "attest_base64": "x"})])

    await kauthor_router.kauthor_relay(ws)

    assert ws.closed_with == 1011
    assert await messages_router._snapshot_connections("bobby") == []
