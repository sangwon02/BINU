"""한 방향 추가 취소 · 차단 · 비공개 계정 엔드포인트 (2026-10-27) — HTTP 배선.

  - DELETE /follows/{username}   내 쪽 Follow 만 지운다 · 멱등 · 400(자기 자신)
  - POST /blocks                 차단 + 양쪽 Follow 삭제 · 멱등 · 400(자기 자신) · 404(없는 사람)
  - DELETE /blocks/{username}    차단 해제 · 멱등 · 친구는 되살리지 않는다
  - GET /blocks                  최근에 막은 순
  - 상대가 이미 나를 막았으면 POST · GET /blocks 둘 다 닉네임 · 프로필 사진을 비운다 (2026-10-29)
  - PATCH /me/privacy            `{is_private}` · GET /me 에도 실린다
  - 막힌 사람에게: 검색에서 안 보이고 · 프로필 404 · 추가 404, 막은 사람의 추가는 409

/friends/ 밑이 아닌 이유(경로 충돌)도 고정한다 — "blocks" 라는 아이디의 프로필 조회는 여전히
`/friends/{friend_id}` 가 받는다.
"""

from sqlalchemy import select

from binu_server.db import models
from tests.integration.test_group_conversations import _register_and_login


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def _follows(client) -> set[tuple[str, str]]:
    async with client.session_factory() as s:
        rows = await s.execute(
            select(models.Follow.follower_username, models.Follow.followee_username)
        )
        return {(a, b) for a, b in rows.all()}


async def _pair(client, a: str = "u_jun", b: str = "u_hana", base: int = 0) -> tuple[str, str]:
    ta = await _register_and_login(client, a, f"0109100{base:04d}")
    tb = await _register_and_login(client, b, f"0109100{base + 1:04d}")
    return ta, tb


async def _add(client, token: str, target: str):
    return await client.post(
        "/friends/requests", json={"target_username": target}, headers=_auth(token)
    )


# --------------------------------------------------------------------------- #
# DELETE /follows/{username}
# --------------------------------------------------------------------------- #


async def test_unfollow_removes_only_my_row(client):
    ta, tb = await _pair(client, base=10)
    assert (await _add(client, ta, "u_hana")).status_code == 200
    assert (await _add(client, tb, "u_jun")).status_code == 200
    assert await _follows(client) == {("u_jun", "u_hana"), ("u_hana", "u_jun")}

    resp = await client.delete("/follows/u_hana", headers=_auth(ta))
    assert resp.status_code == 200
    assert resp.json() == {"status": "unfollowed"}
    again = await client.delete("/follows/u_hana", headers=_auth(ta))
    assert again.json() == {"status": "unfollowed"}

    assert await _follows(client) == {("u_hana", "u_jun")}
    friends = await client.get("/friends", headers=_auth(ta))
    assert friends.json() == []


async def test_unfollow_self_is_400_and_auth_is_required(client):
    ta, _tb = await _pair(client, base=20)
    assert (await client.delete("/follows/u_jun", headers=_auth(ta))).status_code == 400
    assert (await client.delete("/follows/u_hana")).status_code == 401


# --------------------------------------------------------------------------- #
# POST /blocks · DELETE /blocks/{u} · GET /blocks
# --------------------------------------------------------------------------- #


async def test_block_roundtrip(client):
    ta, tb = await _pair(client, base=30)
    await _add(client, ta, "u_hana")
    await _add(client, tb, "u_jun")

    resp = await client.post("/blocks", json={"target_username": "u_hana"}, headers=_auth(ta))
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "blocked"
    assert set(body["user"]) == {"user_id", "username", "handle", "nickname", "profile_image_url"}
    assert body["user"]["username"] == "u_hana"
    assert await _follows(client) == set()
    # 멱등.
    again = await client.post("/blocks", json={"target_username": "u_hana"}, headers=_auth(ta))
    assert again.status_code == 200

    listed = await client.get("/blocks", headers=_auth(ta))
    assert listed.status_code == 200
    [item] = listed.json()
    assert (item["username"], bool(item["blocked_at"])) == ("u_hana", True)
    assert (await client.get("/blocks", headers=_auth(tb))).json() == []

    resp = await client.delete("/blocks/u_hana", headers=_auth(ta))
    assert resp.json() == {"status": "unblocked"}
    assert (await client.delete("/blocks/u_hana", headers=_auth(ta))).status_code == 200
    assert (await client.get("/blocks", headers=_auth(ta))).json() == []
    # 풀어도 친구는 되살리지 않는다.
    assert await _follows(client) == set()


async def test_block_validation(client):
    ta, _tb = await _pair(client, base=40)
    resp = await client.post("/blocks", json={"target_username": "u_jun"}, headers=_auth(ta))
    assert resp.status_code == 400
    resp = await client.post("/blocks", json={"target_username": "ghost"}, headers=_auth(ta))
    assert (resp.status_code, resp.json()["detail"]) == (404, "Target user not found")
    assert (await client.post("/blocks", json={}, headers=_auth(ta))).status_code == 422
    assert (await client.get("/blocks")).status_code == 401


async def test_blocked_user_sees_the_blocker_as_missing(client):
    ta, tb = await _pair(client, base=50)
    me = (await client.get("/me", headers=_auth(ta))).json()
    await client.post("/blocks", json={"target_username": "u_hana"}, headers=_auth(ta))

    # 검색 — 막힌 쪽(hana)은 jun 을 못 찾는다.
    found = await client.get("/users/search", params={"q": me["handle"]}, headers=_auth(tb))
    assert found.status_code == 200
    assert found.json()["items"] == []
    # 프로필 404 — 없는 사람과 같은 답.
    profile = await client.get("/friends/u_jun", headers=_auth(tb))
    assert (profile.status_code, profile.json()["detail"]) == (404, "Friend not found")
    # 추가 404 · 막은 쪽의 추가는 409.
    resp = await _add(client, tb, "u_jun")
    assert (resp.status_code, resp.json()["detail"]) == (404, "Target user not found")
    resp = await _add(client, ta, "u_hana")
    assert (resp.status_code, resp.json()["detail"]) == (409, "blocked")
    # 막은 쪽은 프로필을 본다 — blocked.
    mine = await client.get("/friends/u_hana", headers=_auth(ta))
    assert mine.status_code == 200
    assert (mine.json()["follow_relation"], mine.json()["blocked_by_me"]) == ("blocked", True)


async def test_blocking_back_does_not_reveal_the_blockers_profile(client):
    """jun 이 hana 를 막은 뒤 hana 가 jun 을 거꾸로 막아도 jun 의 닉네임 · 프로필 사진은 오지 않는다
    (2026-10-29). 아이디 · 핸들은 남아 줄을 알아보고 풀 수 있다. 서로 막은 사이면 양쪽 목록 모두
    상대 프로필을 비운다."""
    ta, tb = await _pair(client, base=55)
    async with client.session_factory() as s:
        jun = await s.get(models.User, "u_jun")
        jun.profile_image_url = "/media/profile/u_jun.jpg"
        await s.commit()
    me = (await client.get("/me", headers=_auth(ta))).json()
    resp = await client.post("/blocks", json={"target_username": "u_hana"}, headers=_auth(ta))
    assert (resp.status_code, resp.json()["user"]["nickname"]) == (200, "U_hana")

    resp = await client.post("/blocks", json={"target_username": "u_jun"}, headers=_auth(tb))
    assert resp.status_code == 200, resp.text
    assert resp.json()["user"] == {
        "user_id": "u_jun",
        "username": "u_jun",
        "handle": me["handle"],
        "nickname": "",
        "profile_image_url": None,
    }
    [item] = (await client.get("/blocks", headers=_auth(tb))).json()
    assert (item["username"], item["handle"], item["nickname"], item["profile_image_url"]) == (
        "u_jun",
        me["handle"],
        "",
        None,
    )
    assert item["blocked_at"]

    # 서로 막은 사이 — jun 의 목록에서도 hana 의 프로필이 비워진다(아이디는 남는다).
    [mine] = (await client.get("/blocks", headers=_auth(ta))).json()
    assert (mine["username"], mine["nickname"], mine["profile_image_url"]) == ("u_hana", "", None)

    # 비워도 차단은 풀린다 · jun 이 풀면 hana 의 목록에 jun 의 프로필이 다시 온다.
    assert (await client.delete("/blocks/u_hana", headers=_auth(ta))).status_code == 200
    [item] = (await client.get("/blocks", headers=_auth(tb))).json()
    assert (item["nickname"], item["profile_image_url"]) == ("U_jun", "/media/profile/u_jun.jpg")
    assert (await client.delete("/blocks/u_jun", headers=_auth(tb))).status_code == 200
    assert (await client.get("/blocks", headers=_auth(tb))).json() == []


async def test_new_routes_do_not_shadow_friend_profiles_named_like_them(client):
    """아이디가 "blocks" 인 사람의 프로필은 여전히 /friends/blocks 로 본다."""
    ta, _tb = await _pair(client, a="u_jun", b="blocks", base=60)
    resp = await client.get("/friends/blocks", headers=_auth(ta))
    assert resp.status_code == 200
    assert resp.json()["username"] == "blocks"


# --------------------------------------------------------------------------- #
# PATCH /me/privacy
# --------------------------------------------------------------------------- #


async def test_privacy_toggle_and_its_effect_on_pending(client):
    ta, tb = await _pair(client, base=70)
    assert (await client.get("/me", headers=_auth(tb))).json()["is_private"] is False
    await _add(client, ta, "u_hana")

    resp = await client.patch("/me/privacy", json={"is_private": True}, headers=_auth(tb))
    assert resp.status_code == 200
    assert resp.json() == {"is_private": True}
    assert (await client.get("/me", headers=_auth(tb))).json()["is_private"] is True

    [incoming] = (await client.get("/friends/requests", headers=_auth(tb))).json()
    [sent] = (await client.get("/friends/requests/sent", headers=_auth(ta))).json()
    assert incoming["follow_state"] == sent["follow_state"] == "pending"
    profile = (await client.get("/friends/u_hana", headers=_auth(ta))).json()
    assert (profile["is_private"], profile["follow_relation"], profile["can_message"]) == (
        True,
        "requested",
        False,
    )

    resp = await client.patch("/me/privacy", json={"is_private": False}, headers=_auth(tb))
    assert resp.json() == {"is_private": False}
    [incoming] = (await client.get("/friends/requests", headers=_auth(tb))).json()
    assert incoming["follow_state"] == "following"


async def test_privacy_validation(client):
    ta, _tb = await _pair(client, base=80)
    assert (await client.patch("/me/privacy", json={}, headers=_auth(ta))).status_code == 422
    resp = await client.patch("/me/privacy", json={"is_private": True})
    assert resp.status_code == 401


async def test_create_response_follow_state_by_target_privacy(client):
    ta, tb = await _pair(client, base=90)
    await client.patch("/me/privacy", json={"is_private": True}, headers=_auth(tb))

    resp = await _add(client, ta, "u_hana")
    assert (resp.json()["status"], resp.json()["follow_state"]) == ("pending", "pending")

    accept = await client.post("/friends/requests/follow-u_jun-u_hana/accept", headers=_auth(tb))
    assert accept.status_code == 200
    assert accept.json()["follow_state"] == "friend"
    assert [f["username"] for f in (await client.get("/friends", headers=_auth(ta))).json()] == [
        "u_hana"
    ]
