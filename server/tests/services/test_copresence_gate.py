"""동시 접속 게이트 — active_rooms 추적과 wrap 차단 판정.

`copresence_required` 는 sender 본인이 켜는 설정이다. 켜져 있으면 sender 가 그 방에
실제로 들어와 있을 때만 상대에게 wrap 을 내준다. 모듈을 붙이는 순간 그 사람과의 방이
전부 열리는 폭을 "그 사람이 그 방을 보고 있는 동안"으로 좁히는 것이 목적이다.

여기서는 DB 를 타지 않는 부분 — room_active/room_inactive 가 active_rooms 를 어떻게
갱신하는지 — 를 고정한다. 판정 자체(403)는 이 상태를 읽을 뿐이다.
"""

import pytest

from binu_server.api.routers.normal_e2ee import messages as messages_router
from binu_server.realtime.manager import ConnectionManager


@pytest.fixture
def cm() -> ConnectionManager:
    manager = ConnectionManager()

    # 상대 fan-out 은 DB(방 멤버 조회)를 타므로 잘라낸다 — 여기서 고정하려는 건
    # presence 상태 전이이지 신호 배달이 아니다.
    async def _noop(*args, **kwargs) -> None:
        return None

    manager._push_signal_to_room_peers = _noop  # type: ignore[method-assign]
    manager._push_signal_to_user_secret_peers = _noop  # type: ignore[method-assign]
    # K_author revoke/restore 통지도 DB(설정 조회 + 방 멤버 조회)를 탄다. 같은 이유로
    # 잘라낸다 — 통지 내용은 아래 test_copresence_kauthor_notify 가 따로 고정한다.
    manager._notify_copresence_transition = _noop  # type: ignore[method-assign]
    return manager


@pytest.mark.asyncio
async def test_starts_with_no_active_rooms(cm: ConnectionManager) -> None:
    # 서버 재시작 직후가 이 상태다 — 아무도 방에 없으니 wrap 이 막힌다(fail-closed).
    assert cm.active_rooms.get("alice", set()) == set()


@pytest.mark.asyncio
async def test_room_active_marks_user_present(cm: ConnectionManager) -> None:
    await cm.handle_room_active("r_1", "alice")
    assert "r_1" in cm.active_rooms["alice"]


@pytest.mark.asyncio
async def test_room_inactive_clears_that_room_only(cm: ConnectionManager) -> None:
    await cm.handle_room_active("r_1", "alice")
    await cm.handle_room_active("r_2", "alice")

    await cm.handle_room_inactive("r_1", "alice")

    # 한 방을 나가도 다른 방의 접속 상태는 유지돼야 한다.
    assert "r_1" not in cm.active_rooms["alice"]
    assert "r_2" in cm.active_rooms["alice"]


@pytest.mark.asyncio
async def test_presence_is_per_user(cm: ConnectionManager) -> None:
    await cm.handle_room_active("r_1", "alice")

    # 같은 방에 bob 이 들어온 것으로 새어나가면 안 된다 — 게이트가 통째로 무력해진다.
    assert "r_1" not in cm.active_rooms.get("bob", set())


@pytest.mark.asyncio
async def test_inactive_without_active_is_noop(cm: ConnectionManager) -> None:
    # 앱이 재시작 직후 room_inactive 만 보내는 경우 — 예외 없이 조용히 넘어가야 한다.
    await cm.handle_room_inactive("r_1", "alice")
    assert cm.active_rooms["alice"] == set()


@pytest.mark.asyncio
async def test_last_socket_close_clears_active_rooms(cm: ConnectionManager) -> None:
    """앱 강제종료 후 재접속 시 stale presence 로 게이트가 새면 안 된다.

    이게 없으면: 방 X 를 열어둔 채 앱이 죽음 → 재접속 → heartbeat 가 module_off 만
    풀어줌 → active_rooms[A] 에 X 가 남아 있어 A 가 방에 들어가지도 않았는데 상대가
    wrap 을 받아간다. 사용자가 켠 방어가 조용히 무력화되는 경로다.
    """

    class FakeWS:
        async def accept(self) -> None:
            return None

        async def send_json(self, payload: dict) -> None:
            return None

    ws = FakeWS()
    await cm.accept("alice", ws)
    await cm.handle_room_active("r_1", "alice")
    assert "r_1" in cm.active_rooms["alice"]

    await cm.remove("alice", ws)

    assert cm.active_rooms.get("alice", set()) == set()


@pytest.mark.asyncio
async def test_other_socket_remaining_keeps_active_rooms(cm: ConnectionManager) -> None:
    """소켓이 남아 있으면(다른 기기) 방 접속 상태를 지우면 안 된다."""

    class FakeWS:
        async def accept(self) -> None:
            return None

        async def send_json(self, payload: dict) -> None:
            return None

    ws1, ws2 = FakeWS(), FakeWS()
    await cm.accept("alice", ws1)
    await cm.accept("alice", ws2)
    await cm.handle_room_active("r_1", "alice")

    await cm.remove("alice", ws1)

    assert "r_1" in cm.active_rooms["alice"]


@pytest.mark.asyncio
async def test_module_off_clears_active_rooms(cm: ConnectionManager) -> None:
    """모듈이 떨어지면 어떤 방도 열어둘 수 없다."""
    await cm.handle_room_active("r_1", "alice")

    await cm.handle_module_off("alice")

    assert cm.active_rooms.get("alice", set()) == set()


# --------------------------------------------------------------------------- #
# K_author 통지 — Option B 는 wrap 조회가 아니라 릴레이라 서버 게이트만으로는
# 부족하다. 이미 상대 폰에 들어간 키를 회수하는 push 가 짝으로 있어야 한다.
# --------------------------------------------------------------------------- #


@pytest.fixture
def notifier(monkeypatch) -> tuple[ConnectionManager, list[tuple[str, dict]]]:
    """DB 조회 두 곳만 갈아끼운 매니저 — payload 조립은 실제 코드가 돌아야 한다.

    `cm` 픽스처는 통지 자체를 스텁하므로 여기서는 쓰지 않는다.
    """
    manager = ConnectionManager()
    pushed: list[tuple[str, dict]] = []

    async def _fake_push(recipient: str, payload: dict) -> None:
        pushed.append((recipient, payload))

    async def _always_required(_room_id: str, _sender: str) -> bool:
        return True

    async def _peers(_room_id: str, _author: str) -> list[str]:
        return ["bob"]

    monkeypatch.setattr(messages_router, "_push_to_recipient", _fake_push)
    manager._copresence_required = _always_required  # type: ignore[method-assign]
    manager._copresence_peers = _peers  # type: ignore[method-assign]
    return manager, pushed


@pytest.mark.asyncio
async def test_copresence_notify_is_scoped_to_one_room(notifier) -> None:
    """revoke 는 전이가 일어난 그 방만 담아야 한다.

    자석 뗌은 그 사람의 모든 방을 한꺼번에 잠그는 게 맞지만, 동시 접속은 방 단위
    설정이다. room_ids 를 넓게 실으면 다른 방 대화까지 같이 잠긴다.
    """
    manager, pushed = notifier

    await manager._notify_copresence_transition("r_1", "alice", revoke=True)

    assert len(pushed) == 1
    recipient, payload = pushed[0]
    assert recipient == "bob"
    assert payload["kind"] == "revoke_kauthor"
    assert payload["author_id"] == "alice"
    assert payload["room_ids"] == ["r_1"]
    # 수신측이 "이 방만 폐기" 와 "자석 뗌(전 방 폐기)" 를 구분하는 근거.
    assert payload["reason"] == "copresence"


@pytest.mark.asyncio
async def test_copresence_notify_restore_on_reentry(notifier) -> None:
    """다시 들어오면 복구를 알린다 — 없으면 상대 화면이 잠긴 채로 남는다."""
    manager, pushed = notifier

    await manager._notify_copresence_transition("r_1", "alice", revoke=False)

    assert [p["kind"] for _, p in pushed] == ["restore_kauthor"]


@pytest.mark.asyncio
async def test_copresence_notify_skipped_when_not_required() -> None:
    """요구하지 않는 방은 아무 통지도 하지 않는다 (기존 동작 그대로)."""
    manager = ConnectionManager()
    pushed: list[str] = []

    async def _never(_room_id: str, _sender: str) -> bool:
        return False

    async def _boom(*_args, **_kwargs) -> None:
        pushed.append("pushed")

    manager._copresence_required = _never  # type: ignore[method-assign]
    manager._push_kauthor_presence = _boom  # type: ignore[method-assign]

    await manager._notify_copresence_transition("r_1", "alice", revoke=True)

    assert pushed == []
