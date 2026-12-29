"""`_push_to_recipient` 는 등록된 소켓마다 **동시에** 보낸다 (2026-10-21 · 에뮬 실측).

차례로 보내면 앞에 남은 끊긴 소켓(앱을 강제 종료해 서버가 아직 정리하지 못한 것)에 쓰는
동안 새로 붙은 소켓이 기다렸다. 앱을 켠 직후 비밀 단톡 K_author 응답이 6초씩 늦게 와
첫 요청이 늘 허탕이 됐다.
"""

import asyncio

import pytest

from binu_server.api.routers.normal_e2ee import messages as m

pytestmark = pytest.mark.asyncio


class _StuckSocket:
    """쓰기가 끝나지 않는 소켓 — 끊겼지만 서버가 아직 모르는 연결."""

    def __init__(self) -> None:
        self.release = asyncio.Event()

    async def send_json(self, item: dict) -> None:
        await self.release.wait()


class _LiveSocket:
    def __init__(self) -> None:
        self.got: list[dict] = []

    async def send_json(self, item: dict) -> None:
        self.got.append(item)


class _ClosedSocket:
    async def send_json(self, item: dict) -> None:
        raise RuntimeError("closed")


async def test_live_socket_is_not_held_by_a_stuck_one():
    stuck, live = _StuckSocket(), _LiveSocket()
    await m._register("alice", stuck)
    await m._register("alice", live)
    try:
        task = asyncio.create_task(m._push_to_recipient("alice", {"kind": "x"}))
        for _ in range(5):
            await asyncio.sleep(0)
        assert live.got == [{"kind": "x"}]
        stuck.release.set()
        await asyncio.wait_for(task, timeout=1)
    finally:
        await m._unregister("alice", stuck)
        await m._unregister("alice", live)


async def test_closed_socket_is_unregistered_and_others_still_get_it():
    closed, live = _ClosedSocket(), _LiveSocket()
    await m._register("bob", closed)
    await m._register("bob", live)
    try:
        await m._push_to_recipient("bob", {"kind": "y"})
        assert live.got == [{"kind": "y"}]
        assert await m._snapshot_connections("bob") == [live]
    finally:
        await m._unregister("bob", live)
