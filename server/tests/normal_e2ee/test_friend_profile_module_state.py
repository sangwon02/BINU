"""친구 프로필의 모듈 상태 (2026-10-21).

배지는 "모듈 연결됨 / 해제됨 / 알 수 없음" 셋이다. 예전엔 앱이 붙이고 뗄 때 보내는
author_online/author_offline 이 **키를 주고받은 상대에게만** 가서, 나머지 친구는 상대가
모듈을 붙이고 있어도 늘 "알 수 없음" 이었다(5대 실측: 안드로이드2 → 아이폰18). 서버가 그
신호를 기억해 두고 프로필에 실어 준다. 친구에게만.
"""

import pytest

from binu_server.db.models import Follow
from binu_server.realtime.manager import manager


@pytest.fixture(autouse=True)
def _clean_module_state():
    manager.module_attached.clear()
    yield
    manager.module_attached.clear()


async def _befriend(session_factory, a: str, b: str) -> None:
    async with session_factory() as db:
        db.add(Follow(follower_username=a, followee_username=b))
        db.add(Follow(follower_username=b, followee_username=a))
        await db.commit()


async def _profile(client, token, auth_headers, friend: str) -> dict:
    resp = await client.get(f"/friends/{friend}", headers=auth_headers(token))
    assert resp.status_code == 200, resp.text
    return resp.json()


async def test_friend_sees_module_state(client, session_factory, register_user, auth_headers):
    alice = await register_user(client, "alice", "pw", "01000000501")
    await register_user(client, "bobby", "pw", "01000000502")
    await _befriend(session_factory, "alice", "bobby")

    # 아직 아무 신호도 없다 — 모른다.
    assert (await _profile(client, alice, auth_headers, "bobby"))["module_state"] is None

    await manager.set_module_attached("bobby", True)
    assert (await _profile(client, alice, auth_headers, "bobby"))["module_state"] == "attached"

    await manager.set_module_attached("bobby", False)
    assert (await _profile(client, alice, auth_headers, "bobby"))["module_state"] == "detached"


async def test_non_friend_does_not_see_module_state(client, register_user, auth_headers):
    alice = await register_user(client, "alice", "pw", "01000000503")
    await register_user(client, "carol", "pw", "01000000504")
    await manager.set_module_attached("carol", True)

    assert (await _profile(client, alice, auth_headers, "carol"))["module_state"] is None


async def test_one_way_follower_sees_neither_module_state_nor_presence(
    client, session_factory, register_user, auth_headers
):
    """2026-10-27 — 추가만 한 사람(승인 전 요청자 포함)에게는 모듈 · 접속 상태를 안 보인다.

    예전에는 모듈 상태가 한 방향(내가 추가함)으로 열려 있었고, 접속 상태는 아무에게나 보였다.
    """
    alice = await register_user(client, "alice", "pw", "01000000505")
    await register_user(client, "erin", "pw", "01000000506")
    async with session_factory() as db:
        db.add(Follow(follower_username="alice", followee_username="erin"))
        await db.commit()
    await manager.set_module_attached("erin", True)
    manager.user_conns["erin"].add(object())
    try:
        profile = await _profile(client, alice, auth_headers, "erin")
        assert (profile["module_state"], profile["is_online"]) == (None, False)
        assert profile["follow_relation"] == "following"

        await _befriend_back(session_factory, "erin", "alice")
        profile = await _profile(client, alice, auth_headers, "erin")
        assert (profile["module_state"], profile["is_online"]) == ("attached", True)
        assert profile["follow_relation"] == "friend"
    finally:
        manager.user_conns.pop("erin", None)


async def _befriend_back(session_factory, follower: str, followee: str) -> None:
    async with session_factory() as db:
        db.add(Follow(follower_username=follower, followee_username=followee))
        await db.commit()


async def test_author_online_offline_record_state_without_peer_rows(client):
    """키를 한 번도 주고받지 않은 사람(관계 행 없음)도 기록해야 한다 — 그게 이 기능의 이유다."""
    from binu_server.api.routers.normal_e2ee.kauthor import (
        _handle_author_offline,
        _handle_author_online,
    )

    await _handle_author_online("dave", {"kind": "author_online", "author_id": "dave"})
    assert await manager.module_state_of("dave") == "attached"

    await _handle_author_offline("dave", {"kind": "author_offline", "author_id": "dave"})
    assert await manager.module_state_of("dave") == "detached"


async def test_copresence_frames_do_not_touch_device_state(client):
    """동시 접속(copresence) 신호는 방 단위다 — 기기 단위 배지를 바꾸면 안 된다."""
    from binu_server.api.routers.normal_e2ee.kauthor import _handle_author_offline

    await manager.set_module_attached("erin", True)
    await _handle_author_offline(
        "erin",
        {"kind": "author_offline", "author_id": "erin", "reason": "copresence", "peer_ids": ["x"]},
    )
    assert await manager.module_state_of("erin") == "attached"
