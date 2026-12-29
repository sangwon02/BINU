"""앱이 뒤에 있거나 꺼져 있어도 휴대폰 · PC 가 확인한 모듈 상태 (`POST /me/module-seen`)."""

import pytest

from binu_server.realtime.manager import manager
from binu_server.services import presence
from tests.normal_e2ee.test_device_mailbox import _setup


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.setenv("BINU_PC_ENABLED", "1")
    from binu_server.api.routers import pc as pc_router

    pc_router._starts.clear()
    manager.module_attached.clear()
    manager.module_seen.clear()
    yield
    manager.module_attached.clear()
    manager.module_seen.clear()


async def _seen(client, headers, attached: bool) -> int:
    resp = await client.post("/me/module-seen", json={"attached": attached}, headers=headers)
    return resp.status_code


async def _state() -> str | None:
    return await manager.module_state_of("alice")


async def test_seen_outlives_app_disconnect_and_expires(client, register_user, monkeypatch):
    alice_h, *_ = await _setup(client, register_user)
    now = 1000.0
    monkeypatch.setattr(presence.time, "monotonic", lambda: now)
    assert await _seen(client, alice_h, True) == 204
    # 앱 소켓이 끊기며 남기는 기록(껐음 = False · 모름 = None)이 확인을 덮지 않는다
    await manager.set_module_attached("alice", False)
    assert await _state() == "attached"
    now += presence.MODULE_SEEN_TTL_SEC + 1
    assert await _state() == "detached"
    await manager.set_module_attached("alice", None)
    assert await _state() is None


async def test_pc_clears_only_its_own_check(client, register_user):
    alice_h, pc_h, *_ = await _setup(client, register_user)
    assert await _seen(client, pc_h, True) == 204
    assert await _state() == "attached"
    assert await _seen(client, alice_h, True) == 204
    # 휴대폰이 모듈을 잡으면 PC 에는 안 보인다 — 떨어진 게 아니다
    assert await _seen(client, pc_h, False) == 204
    assert await _state() == "attached"


async def test_phone_detach_clears_every_check(client, register_user):
    from binu_server.api.routers.normal_e2ee.kauthor import _handle_author_offline

    alice_h, pc_h, *_ = await _setup(client, register_user)
    await _seen(client, pc_h, True)
    assert await _seen(client, alice_h, False) == 204
    assert await _state() == "detached"

    await _seen(client, pc_h, True)
    await _handle_author_offline("alice", {"kind": "author_offline", "author_id": "alice"})
    assert await _state() == "detached"


async def test_pc_flag_off_keeps_the_phone_route(client, register_user, monkeypatch):
    alice_h, pc_h, *_ = await _setup(client, register_user)
    monkeypatch.setenv("BINU_PC_ENABLED", "0")
    assert await _seen(client, alice_h, True) == 204
    assert await _state() == "attached"
    assert await _seen(client, pc_h, True) == 401
    assert (await client.post("/me/module-seen", json={"attached": True})).status_code == 401


async def test_author_online_while_the_app_rests_expires(client, register_user, monkeypatch):
    """`/ws` 없이 온 '붙음' 은 지워 줄 연결이 없다 — 휴대폰이 꺼지면 스스로 사라져야 한다."""
    from binu_server.api.routers.normal_e2ee.kauthor import _handle_author_online

    await _setup(client, register_user)
    now = 1000.0
    monkeypatch.setattr(presence.time, "monotonic", lambda: now)
    await manager.set_module_attached("alice", None)
    await _handle_author_online("alice", {})
    assert await _state() == "attached"
    now += presence.MODULE_SEEN_TTL_SEC + 1
    assert await _state() is None


class _Ws:
    async def accept(self):
        pass


async def test_author_online_before_ws_lasts_for_old_apps(client, register_user, monkeypatch):
    """옛 앱은 '붙음' 을 한 번만 보낸다 — `/ws` 보다 먼저 와도 앱이 켜져 있는 동안 남아야 한다."""
    from binu_server.api.routers.normal_e2ee.kauthor import _handle_author_online

    await _setup(client, register_user)
    now = 1000.0
    monkeypatch.setattr(presence.time, "monotonic", lambda: now)
    await manager.set_module_attached("alice", None)
    await _handle_author_online("alice", {})
    ws = _Ws()
    await manager.accept("alice", ws)
    try:
        now += presence.MODULE_SEEN_TTL_SEC * 10
        assert await _state() == "attached"
    finally:
        await manager.remove("alice", ws)


async def test_ws_open_does_not_revive_a_detached_or_old_check(client, register_user, monkeypatch):
    """뗀 뒤 · 90초가 지난 뒤 · 뒤에서 본 확인뿐일 때는 앱을 열어도 '붙음' 이 눌러앉지 않는다."""
    from binu_server.api.routers.normal_e2ee import kauthor

    alice_h, *_ = await _setup(client, register_user)
    now = 1000.0
    monkeypatch.setattr(presence.time, "monotonic", lambda: now)
    ws = _Ws()

    await kauthor._handle_author_online("alice", {})
    await kauthor._handle_author_offline("alice", {})
    await manager.accept("alice", ws)
    assert await _state() == "detached"
    await manager.remove("alice", ws)

    await manager.set_module_attached("alice", None)
    await kauthor._handle_author_online("alice", {})
    now += presence.MODULE_SEEN_TTL_SEC + 1
    await manager.accept("alice", ws)
    assert await _state() is None
    await manager.remove("alice", ws)

    assert await _seen(client, alice_h, True) == 204
    await manager.accept("alice", ws)
    now += presence.MODULE_SEEN_TTL_SEC + 1
    assert await _state() is None
    await manager.remove("alice", ws)
