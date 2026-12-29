"""WS 연결 종료 시 module_off 마킹.

`module_off` 는 앱이 명시적으로 프레임을 보낼 때만 등록된다. 앱이 강제 종료되거나
네트워크가 끊기면 그 프레임이 영원히 도달하지 않고, 그동안 상대는 이 유저의
per-sender wrap 을 계속 조회할 수 있었다 — 앱이 죽었는데도 비밀 대화가 열려 있는
구멍이다.

여기서 고정하는 계약: **마지막 소켓이 끊기면 그 유저는 module_off 로 마킹된다.**
소켓이 하나라도 남아 있으면(다른 기기/탭) 마킹하지 않는다.
"""

import pytest

from binu_server.realtime.manager import ConnectionManager


class FakeWS:
    """accept/send_json 만 흉내내는 최소 소켓."""

    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def accept(self) -> None:  # noqa: D102
        return None

    async def send_json(self, payload: dict) -> None:  # noqa: D102
        self.sent.append(payload)


@pytest.fixture
def cm() -> ConnectionManager:
    manager = ConnectionManager()

    # 상대 fan-out 은 DB(비밀방 멤버 조회)를 타므로 여기서는 잘라낸다 — 이 파일이
    # 고정하려는 건 "마킹 여부"이지 신호 배달이 아니다.
    async def _noop(*args, **kwargs) -> None:
        return None

    manager._push_signal_to_user_secret_peers = _noop  # type: ignore[method-assign]
    return manager


@pytest.mark.asyncio
async def test_handle_module_off_marks_user(cm: ConnectionManager) -> None:
    await cm.handle_module_off("alice")
    assert "alice" in cm.module_off_users


@pytest.mark.asyncio
async def test_heartbeat_clears_the_mark(cm: ConnectionManager) -> None:
    await cm.handle_module_off("alice")
    await cm.handle_module_heartbeat("alice")
    # 재연결 직후 클라이언트가 즉시 1틱 heartbeat 를 쏘므로, 오탐은 이 경로로 풀린다.
    assert "alice" not in cm.module_off_users


@pytest.mark.asyncio
async def test_user_stays_online_while_another_socket_remains(cm: ConnectionManager) -> None:
    ws1, ws2 = FakeWS(), FakeWS()
    await cm.accept("alice", ws1)
    await cm.accept("alice", ws2)

    await cm.remove("alice", ws1)

    # 소켓이 남아 있으면 아직 온라인 — 라우터는 이때 module_off 를 마킹하지 않는다.
    assert await cm.is_online("alice") is True


@pytest.mark.asyncio
async def test_last_socket_removal_makes_user_offline(cm: ConnectionManager) -> None:
    ws = FakeWS()
    await cm.accept("alice", ws)

    await cm.remove("alice", ws)

    # 라우터의 finally 가 이 조건으로 module_off 를 건다.
    assert await cm.is_online("alice") is False
