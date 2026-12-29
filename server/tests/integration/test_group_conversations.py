"""HTTP-level integration tests for group(단톡) conversation endpoints.

대상:
- POST /conversations/group  (생성)
- GET /conversations/{id}/members, POST/DELETE /members
- PATCH /conversations/{id}/owner, POST/DELETE /admins
- PATCH /conversations/{id}/notice, /info, /settings
- POST/GET /conversations/{id}/invites, DELETE /invites/{token}
- POST /conversations/join
- GET /conversations/group/search
- is_owner_only_post 게이트 (POST /messages)

기존 test_auth_endpoints.py 와 동일한 SMS 게이트 패턴으로 회원가입 → 토큰 사용.
(/register 가 가입 직후 토큰을 함께 주므로 별도 로그인 왕복이 필요 없다.)
"""

import secrets

import pytest
from sqlalchemy import event, select

from binu_server.db import models
from binu_server.services import relationships

# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def _make_group_id() -> str:
    """Signal Groups V2 정합 · 256-bit hex.

    실 앱은 groupMasterKey (32B random) 로부터 HKDF-SHA256 파생.
    테스트에서 · 서버 형식 검증만 · 목적 · secrets.token_hex(32) · 동등 · 랜덤.
    """
    return f"g_{secrets.token_hex(32)}"


async def _verify_phone(client, phone: str) -> None:
    req = await client.post("/auth/sms/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    code = req.json()["dev_code"]
    ver = await client.post("/auth/sms/verify", json={"phone": phone, "code": code})
    assert ver.status_code == 200, ver.text


async def _register_and_login(client, username: str, phone: str) -> str:
    await _verify_phone(client, phone)
    resp = await client.post(
        "/register",
        json={
            "username": username,
            "password": "pw",
            "nickname": username.capitalize(),
            "phone": phone,
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "CREATED", body
    # 가입 응답이 토큰을 함께 준다(방금 SMS 인증을 마쳤으므로). 로그인 2단계를 여기서
    # 다시 밟을 이유가 없다 — 로그인 경로 자체는 test_auth_recovery.py 가 덮는다.
    return body["access_token"]


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def _befriend_all(client, usernames: list[str]) -> None:
    """모두를 서로 추가한 친구로 만든다 — 단톡 직접 초대는 서로 추가한 친구만 된다 (2026-10-27)."""
    async with client.session_factory() as s:
        s.add_all(
            [
                models.Follow(follower_username=a, followee_username=b)
                for a in usernames
                for b in usernames
                if a != b
            ]
        )
        await s.commit()


async def _make_users(client, n: int, *, friends: bool = True) -> list[tuple[str, str]]:
    """n명 가입+로그인 → [(username, token)] 반환.

    기본으로 모두를 서로 친구로 만든다 — 직접 초대가 친구 전용이 된 뒤(2026-10-27)에도 이 파일의
    기존 시나리오(생성 · 초대 · 권한 · 강퇴 …)가 그대로 돌게. 친구 아닌 경우를 볼 때만 끈다.
    """
    out: list[tuple[str, str]] = []
    for i in range(n):
        u = f"u_g{i}"
        phone = f"0109000{i:04d}"
        tok = await _register_and_login(client, u, phone)
        out.append((u, tok))
    if friends:
        await _befriend_all(client, [u for u, _ in out])
    return out


# --------------------------------------------------------------------------- #
# 생성
# --------------------------------------------------------------------------- #


async def test_create_group_minimal(client):
    [(a, ta), (b, _tb)] = await _make_users(client, 2)
    resp = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "Friends", "member_usernames": [b]},
        headers=_auth(ta),
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["type"] == "group"
    assert body["title"] == "Friends"
    assert set(body["participant_user_ids"]) == {a, b}
    assert body["owner_username"] == a
    assert body["my_role"] == "owner"
    assert body["is_owner_only_post"] is False
    assert body["max_members"] == 1000
    assert body["member_count"] == 2


async def test_create_group_empty_title_400(client):
    [(_a, ta)] = await _make_users(client, 1)
    # pydantic min_length=1 → 422; 빈 공백 한 글자는 통과 후 strip → 400.
    resp = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "   ", "member_usernames": []},
        headers=_auth(ta),
    )
    assert resp.status_code == 400
    assert resp.json()["detail"] == "title is required"


async def test_create_group_invalid_max_members(client):
    [(_a, ta)] = await _make_users(client, 1)
    resp = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [], "max_members": 1001},
        headers=_auth(ta),
    )
    # pydantic Field(ge=2, le=1000) → 422 validation error.
    assert resp.status_code == 422


async def test_create_group_unknown_member_404(client):
    [(_a, ta)] = await _make_users(client, 1)
    resp = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": ["ghost"]},
        headers=_auth(ta),
    )
    assert resp.status_code == 404


async def test_create_group_emits_system_message(client):
    [(_a, ta), (_b, _tb)] = await _make_users(client, 2)
    resp = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "Welcome", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = resp.json()["conversation_id"]
    async with client.session_factory() as s:
        logs = (
            (await s.execute(select(models.ChatLog).where(models.ChatLog.room_id == rid)))
            .scalars()
            .all()
        )
    assert any("생성되었습니다" in (log.text or "") for log in logs)


# --------------------------------------------------------------------------- #
# 멤버 조회·추가·제거
# --------------------------------------------------------------------------- #


async def test_list_members_returns_roles(client):
    [(a, ta), (b, _tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.get(f"/conversations/{rid}/members", headers=_auth(ta))
    assert resp.status_code == 200
    roles = {m["username"]: m["role"] for m in resp.json()}
    assert roles[a] == "owner"
    assert roles[b] == "member"


async def test_list_members_carries_handle(client):
    """`GET /conversations/{id}/members` 가 사용자가 설정한 `@handle` 을 실어야 한다.

    ⚠️ 회귀 (2026-08-31 제보: "그룹채팅에 핸들러가 사용자가 설정한 게 아니라 다른 게
    뜬다"): 이 직렬화만 handle 을 빼먹고 있었다. 친구 직렬화
    (`serialize_friend_summary`)는 처음부터 실어 보냈기 때문에, **같은 사람이 친구
    탭에서는 `@user_ab12cd`, 단톡 화면에서는 서버 발급 난수 `@uxe99po2s1p6x`** 로
    보였다 — 앱이 보여 줄 것이 없어 username 으로 폴백했기 때문이다.

    handle 을 설정하지 않은 레거시 계정은 null 이 내려가고, 폴백은 앱이 한다.
    """
    [(a, ta), (b, tb)] = await _make_users(client, 2)
    # b 만 handle 을 설정한다 — 설정한 쪽과 안 한 쪽이 한 응답에 섞여야 한다.
    set_handle = await client.patch("/me/handle", json={"handle": "bob_handle"}, headers=_auth(tb))
    assert set_handle.status_code == 200, set_handle.text

    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]

    resp = await client.get(f"/conversations/{rid}/members", headers=_auth(ta))
    assert resp.status_code == 200, resp.text
    by_name = {m["username"]: m for m in resp.json()}

    assert by_name[b]["handle"] == "bob_handle"
    # 직접 설정하지 않아도 가입 때 handle 이 자동 발급된다 — 그래서 이 칸이 비어 있는
    # 계정은 사실상 레거시뿐이다. 핵심은 **username 과 다른 값**이라는 것: 앱이 이걸
    # 못 받아서 `@uxe99po2s1p6x` 를 그리고 있었다.
    assert by_name[a]["handle"]
    assert by_name[a]["handle"] != a


async def test_conversation_list_carries_my_role(client):
    """`GET /conversations` 가 방마다 **뷰어 기준 역할**을 실어야 한다.

    ⚠️ 회귀 (2026-08-16 감사): `list_conversations` 가 참가자를
    `select(RoomMember.username)` 로만 뽑아 role 을 안 가져왔고,
    `serialize_conversation_summary` 에 `my_role` 을 넘기지 않았다. 그래서 이 필드가
    **모든 방에서 항상 null** 이었다.

    앱은 이 값 하나로 방장 권한 UI 를 켠다 — 강퇴 · 방장 위임 · 부방장 임명 ·
    정보/공지 수정 · 초대 링크 · 방장 전용 모드. 그래서 방장 본인 화면에서도 그
    메뉴가 통째로 렌더되지 않았다. 방 생성 응답(`POST /conversations/group`)에는
    `my_role` 이 실려 있어서 생성 직후에만 잠깐 맞고, 앱을 다시 켜면 사라졌다 —
    그 비대칭이 이 결함을 오래 숨겼다.
    """
    [(a, ta), (b, tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]

    owner_list = await client.get("/conversations", headers=_auth(ta))
    assert owner_list.status_code == 200
    owner_room = next(c for c in owner_list.json() if c["conversation_id"] == rid)
    assert owner_room["my_role"] == "owner"
    # participant_user_ids 계약은 그대로 문자열 목록이어야 한다 (role 튜플 누출 금지).
    assert set(owner_room["participant_user_ids"]) == {a, b}

    member_list = await client.get("/conversations", headers=_auth(tb))
    member_room = next(c for c in member_list.json() if c["conversation_id"] == rid)
    assert member_room["my_role"] == "member"


async def test_list_members_non_member_403(client):
    [(_a, ta), (_b, _tb), (_c, tc)] = await _make_users(client, 3)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.get(f"/conversations/{rid}/members", headers=_auth(tc))
    assert resp.status_code == 403


async def test_module_states_for_members_include_non_friends(client):
    """단톡 멤버 모듈 상태 (2026-11-02) — 친구가 아닌 멤버의 상태도 같은 방 멤버에게 준다.

    친구 프로필은 서로 친구에게만 module_state 를 주므로, 단톡에서 친구 아닌 멤버의 보호 글은
    그 사람이 모듈을 붙여도 늘 가려졌다.
    """
    from binu_server.realtime.manager import manager

    [(a, ta), (b, tb), (c, _tc)] = await _make_users(client, 3, friends=False)
    # 방장 a 만 b · c 와 친구 — b 와 c 는 서로 친구가 아니다.
    async with client.session_factory() as s:
        s.add_all(
            [
                models.Follow(follower_username=x, followee_username=y)
                for x, y in ((a, b), (b, a), (a, c), (c, a))
            ]
        )
        await s.commit()
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b, c]},
        headers=_auth(ta),
    )
    assert r.status_code == 200, r.text
    rid = r.json()["conversation_id"]
    manager.module_attached.clear()
    try:
        await manager.set_module_attached(c, True)
        await manager.set_module_attached(a, False)
        resp = await client.get(f"/conversations/{rid}/module-states", headers=_auth(tb))
        assert resp.status_code == 200, resp.text
        assert resp.json()["states"] == {a: "detached", b: None, c: "attached"}
    finally:
        manager.module_attached.clear()


async def test_module_states_non_member_403(client):
    [(_a, ta), (_b, _tb), (_c, tc)] = await _make_users(client, 3)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.get(f"/conversations/{rid}/module-states", headers=_auth(tc))
    assert resp.status_code == 403


async def test_module_states_include_requested_departed_authors(client):
    """나간 작성자 (2026-11-03) — `?authors=` 로 지금 멤버가 아닌 작성자의 상태도 준다.

    서버는 나간 멤버를 기억하지 않아서, 앱이 화면에 있는 보호 글의 작성자를 넘긴다. 안 넘기면
    (옛 앱) 지금 멤버만 온다. 아이디 꼴이 아닌 값은 버린다.
    """
    from binu_server.realtime.manager import manager

    [(a, ta), (b, tb), (c, tc)] = await _make_users(client, 3)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b, c]},
        headers=_auth(ta),
    )
    assert r.status_code == 200, r.text
    rid = r.json()["conversation_id"]
    left = await client.delete(f"/conversations/{rid}/members/{c}", headers=_auth(tc))
    assert left.status_code == 200, left.text
    manager.module_attached.clear()
    try:
        await manager.set_module_attached(c, True)
        old_app = await client.get(f"/conversations/{rid}/module-states", headers=_auth(tb))
        assert old_app.status_code == 200, old_app.text
        assert c not in old_app.json()["states"]
        resp = await client.get(
            f"/conversations/{rid}/module-states",
            params={"authors": f"{c.upper()}, {a},../etc,{b}"},
            headers=_auth(tb),
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["states"] == {a: None, b: None, c: "attached"}
    finally:
        manager.module_attached.clear()


async def test_module_states_requested_authors_skip_blocked(client):
    """`?authors=` 로도 나와 차단 관계인 사람의 상태는 주지 않는다 (2026-11-03).

    친구 프로필은 나를 차단한 사람의 모듈 상태를 주지 않는다 — 혼자 있는 방을 만들어 이 경로로
    우회하지 못하게 한다(어느 쪽 차단이든).
    """
    from binu_server.realtime.manager import manager

    [(a, ta), (b, _tb), (c, _tc)] = await _make_users(client, 3, friends=False)
    async with client.session_factory() as s:
        s.add(models.UserBlock(blocker_username=b, blocked_username=a))
        s.add(models.UserBlock(blocker_username=a, blocked_username=c))
        await s.commit()
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "solo", "member_usernames": []},
        headers=_auth(ta),
    )
    assert r.status_code == 200, r.text
    rid = r.json()["conversation_id"]
    manager.module_attached.clear()
    try:
        await manager.set_module_attached(b, True)
        await manager.set_module_attached(c, True)
        resp = await client.get(
            f"/conversations/{rid}/module-states",
            params={"authors": f"{b},{c}"},
            headers=_auth(ta),
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["states"] == {a: None}
    finally:
        manager.module_attached.clear()


async def test_add_members_by_owner(client):
    [(_a, ta), (b, _tb), (c, _tc)] = await _make_users(client, 3)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.post(
        f"/conversations/{rid}/members",
        json={"usernames": [c]},
        headers=_auth(ta),
    )
    assert resp.status_code == 200
    assert resp.json()["added"] == [c]


async def test_add_members_by_plain_member_of_normal_group_ok(client):
    """일반 단톡(g_)은 멤버 누구나 초대할 수 있다 (2026-10-21)."""
    [(_a, ta), (_b, tb), (c, _tc)] = await _make_users(client, 3)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [_b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.post(
        f"/conversations/{rid}/members",
        json={"usernames": [c]},
        headers=_auth(tb),
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["added"] == [c]


async def test_add_members_by_plain_member_of_secret_group_403(client):
    """비밀 단톡(sg_)은 방장 · 부방장만 초대한다 — 일반 멤버는 403 (2026-10-21)."""
    [(_a, ta), (_b, tb), (c, _tc)] = await _make_users(client, 3)
    r = await client.post(
        "/conversations/group",
        json={"id": f"sg_{secrets.token_hex(32)}", "title": "X", "member_usernames": [_b]},
        headers=_auth(ta),
    )
    assert r.status_code == 200, r.text
    rid = r.json()["conversation_id"]
    resp = await client.post(
        f"/conversations/{rid}/members",
        json={"usernames": [c]},
        headers=_auth(tb),
    )
    assert resp.status_code == 403


async def test_add_members_by_admin_of_secret_group_ok(client):
    """방장이 부방장(admin)으로 올리면 그 사람도 비밀 단톡에 초대할 수 있다."""
    [(_a, ta), (b, tb), (c, _tc)] = await _make_users(client, 3)
    r = await client.post(
        "/conversations/group",
        json={"id": f"sg_{secrets.token_hex(32)}", "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    grant = await client.post(
        f"/conversations/{rid}/admins", json={"usernames": [b]}, headers=_auth(ta)
    )
    assert grant.status_code == 200, grant.text
    resp = await client.post(
        f"/conversations/{rid}/members",
        json={"usernames": [c]},
        headers=_auth(tb),
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["added"] == [c]


async def test_add_members_by_non_member_403(client):
    [(_a, ta), (_b, _tb), (c, tc), (d, _td)] = await _make_users(client, 4)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [_b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.post(
        f"/conversations/{rid}/members",
        json={"usernames": [d]},
        headers=_auth(tc),
    )
    assert resp.status_code == 403


async def test_remove_member_self_leave(client):
    [(_a, ta), (b, tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.delete(f"/conversations/{rid}/members/{b}", headers=_auth(tb))
    assert resp.status_code == 200
    # b 가 빠졌는지 alice 시점에서 멤버 목록 확인.
    members = (await client.get(f"/conversations/{rid}/members", headers=_auth(ta))).json()
    assert all(m["username"] != b for m in members)


async def test_remove_member_kick_by_owner(client):
    [(_a, ta), (b, _tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.delete(f"/conversations/{rid}/members/{b}", headers=_auth(ta))
    assert resp.status_code == 200


async def test_member_cannot_kick_owner(client):
    [(a, _ta), (_b, tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [_b]},
        headers=_auth(_ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.delete(f"/conversations/{rid}/members/{a}", headers=_auth(tb))
    assert resp.status_code == 403


async def test_silent_leave_skips_system_message(client):
    [(_a, ta), (b, tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.delete(
        f"/conversations/{rid}/members/{b}?silent_leave=true",
        headers=_auth(tb),
    )
    assert resp.status_code == 200
    async with client.session_factory() as s:
        logs = (
            (await s.execute(select(models.ChatLog).where(models.ChatLog.room_id == rid)))
            .scalars()
            .all()
        )
    assert not any("나갔습니다" in (log.text or "") for log in logs)


async def test_owner_leave_promotes_admin_then_member(client):
    [(_a, ta), (b, _tb), (c, _tc)] = await _make_users(client, 3)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b, c]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    # b 를 admin 으로.
    await client.post(
        f"/conversations/{rid}/admins",
        json={"usernames": [b]},
        headers=_auth(ta),
    )
    # owner 나가기.
    resp = await client.delete(f"/conversations/{rid}/members/{_a}", headers=_auth(ta))
    assert resp.status_code == 200
    # 새 owner_username 은 b.
    members = (await client.get(f"/conversations/{rid}/members", headers=_auth(_tb))).json()
    roles = {m["username"]: m["role"] for m in members}
    assert roles[b] == "owner"


async def test_last_member_leave_drops_room(client):
    [(_a, ta)] = await _make_users(client, 1)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.delete(f"/conversations/{rid}/members/{_a}", headers=_auth(ta))
    assert resp.status_code == 200
    assert resp.json()["room_dropped"] is True
    async with client.session_factory() as s:
        row = (
            await s.execute(select(models.Room).where(models.Room.id == rid))
        ).scalar_one_or_none()
    assert row is None


# --------------------------------------------------------------------------- #
# 권한 전환
# --------------------------------------------------------------------------- #


async def test_transfer_owner(client):
    [(_a, ta), (b, tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.patch(
        f"/conversations/{rid}/owner",
        json={"new_owner_username": b},
        headers=_auth(ta),
    )
    assert resp.status_code == 200
    members = (await client.get(f"/conversations/{rid}/members", headers=_auth(tb))).json()
    roles = {m["username"]: m["role"] for m in members}
    assert roles[b] == "owner"
    # ⚠️ 계약이 뒤집혔다 (2026-08-20). 예전에는 양도한 방장을 `admin`(부방장)으로
    # 강등했다. 위임의 의미는 "이 방의 주인을 넘긴다" 이지 "부주인으로 남는다" 가
    # 아니다 — 넘긴 사람에게 부방장 권한이 자동으로 남으면 새 방장이 원치 않아도
    # 회수 절차를 따로 밟아야 한다. 부방장이 필요하면 새 방장이 명시적으로 임명한다.
    assert roles[_a] == "member"


async def test_transfer_owner_non_owner_403(client):
    [(_a, ta), (b, tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.patch(
        f"/conversations/{rid}/owner",
        json={"new_owner_username": _a},
        headers=_auth(tb),
    )
    assert resp.status_code == 403


async def test_grant_and_revoke_admin(client):
    [(_a, ta), (b, _tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    g = await client.post(
        f"/conversations/{rid}/admins",
        json={"usernames": [b]},
        headers=_auth(ta),
    )
    assert g.status_code == 200
    assert g.json()["granted"] == [b]
    rv = await client.delete(f"/conversations/{rid}/admins/{b}", headers=_auth(ta))
    assert rv.status_code == 200


# --------------------------------------------------------------------------- #
# 공지 / 정보 / 설정
# --------------------------------------------------------------------------- #


async def test_update_notice(client):
    [(_a, ta), (b, _tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.patch(
        f"/conversations/{rid}/notice",
        json={"notice": "오늘 7시 모임"},
        headers=_auth(ta),
    )
    assert resp.status_code == 200
    assert resp.json()["notice"] == "오늘 7시 모임"
    assert resp.json()["notice_set_by"] == _a


async def test_update_notice_clear(client):
    [(_a, ta)] = await _make_users(client, 1)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    await client.patch(f"/conversations/{rid}/notice", json={"notice": "init"}, headers=_auth(ta))
    resp = await client.patch(
        f"/conversations/{rid}/notice", json={"notice": None}, headers=_auth(ta)
    )
    assert resp.status_code == 200
    assert resp.json()["notice"] is None


async def test_update_info_title_description(client):
    [(_a, ta)] = await _make_users(client, 1)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.patch(
        f"/conversations/{rid}/info",
        json={"id": _make_group_id(), "title": "New Title", "description": "설명"},
        headers=_auth(ta),
    )
    assert resp.status_code == 200
    assert resp.json()["title"] == "New Title"
    assert resp.json()["description"] == "설명"


async def test_update_settings_owner_only_post(client):
    [(_a, ta), (b, tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    s = await client.patch(
        f"/conversations/{rid}/settings",
        json={"is_owner_only_post": True},
        headers=_auth(ta),
    )
    assert s.status_code == 200
    assert s.json()["is_owner_only_post"] is True
    # b 는 member → 메시지 거부 (owner-only-post 가드 · 403).
    msg = await client.post(
        "/messages",
        json={"conversation_id": rid, "kind": "text", "text": "안녕"},
        headers=_auth(tb),
    )
    assert msg.status_code == 403
    # P2-A: owner 라도 `/messages` 로 group 텍스트를 보낼 수 없다 — SKDM 릴레이로
    # 전환됐고 실제 전송은 `/messages/send` (Signal envelope) 로 이루어진다.
    # 여기서는 owner-only-post 가드(403) 뒤에 릴레이 가드(400) 가 이어짐을 확인.
    msg2 = await client.post(
        "/messages",
        json={"conversation_id": rid, "kind": "text", "text": "안녕"},
        headers=_auth(ta),
    )
    assert msg2.status_code == 400


async def test_update_settings_non_owner_403(client):
    [(_a, ta), (b, tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    resp = await client.patch(
        f"/conversations/{rid}/settings",
        json={"is_owner_only_post": True},
        headers=_auth(tb),
    )
    assert resp.status_code == 403


# --------------------------------------------------------------------------- #
# 초대 토큰
# --------------------------------------------------------------------------- #


async def test_create_invite_and_join(client):
    [(_a, ta), (b, tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    inv = await client.post(f"/conversations/{rid}/invites", json={}, headers=_auth(ta))
    assert inv.status_code == 200
    token = inv.json()["token"]
    assert inv.json()["deeplink"] == f"binu://join/{token}"
    join = await client.post("/conversations/join", json={"invite_token": token}, headers=_auth(tb))
    assert join.status_code == 200
    assert b in join.json()["participant_user_ids"]


async def test_create_invite_ttl_presets(client):
    """앱 초대 화면(`/group/[id]/invite`)의 TTL 프리셋 4종이 보내는 payload 계약.

    앱은 '무제한' 을 고르면 `{"expires_in_seconds": null}` 을 **명시적으로** 보낸다.
    키를 빼면 서버 기본값(7일)이 조용히 먹혀 화면의 '무제한' 문구가 거짓말이 되고,
    422 로 튕기지도 않아 아무도 눈치채지 못한다. 그래서 null 이 422 가 아니라
    `expires_at: null`(무기한)로 들어가는지를 서버 쪽에서 못박는다.
    """
    [(_a, ta)] = await _make_users(client, 1)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]

    # 1시간 / 1일 / 7일 — 정수 초는 만료 시각이 박힌다.
    for seconds in (3600, 86400, 604800):
        inv = await client.post(
            f"/conversations/{rid}/invites",
            json={"expires_in_seconds": seconds},
            headers=_auth(ta),
        )
        assert inv.status_code == 200, inv.text
        assert inv.json()["expires_at"] is not None

    # 무제한 — 명시적 null. 422 가 아니라 만료 없는 토큰이어야 한다.
    unlimited = await client.post(
        f"/conversations/{rid}/invites",
        json={"expires_in_seconds": None},
        headers=_auth(ta),
    )
    assert unlimited.status_code == 200, unlimited.text
    assert unlimited.json()["expires_at"] is None

    # 키 생략 = 7일 기본값. null 과 같은 뜻이 **아니다**.
    omitted = await client.post(f"/conversations/{rid}/invites", json={}, headers=_auth(ta))
    assert omitted.status_code == 200, omitted.text
    assert omitted.json()["expires_at"] is not None

    # 하한(ge=60) 아래는 422 — 앱 프리셋에는 없지만 계약을 같이 못박는다.
    too_short = await client.post(
        f"/conversations/{rid}/invites",
        json={"expires_in_seconds": 30},
        headers=_auth(ta),
    )
    assert too_short.status_code == 422, too_short.text


async def test_join_with_unlimited_invite(client):
    """무기한 토큰(`expires_at: null`)이 실제로 입장까지 통과하는지.

    만료 비교 코드가 None 을 잘못 다루면 발급은 되는데 입장에서 410 이 난다 —
    사용자에게는 '초대 링크가 만료되었습니다' 로 보이는, 진단 어려운 실패다.
    """
    [(_a, ta), (b, tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    inv = await client.post(
        f"/conversations/{rid}/invites",
        json={"expires_in_seconds": None},
        headers=_auth(ta),
    )
    assert inv.status_code == 200, inv.text
    assert inv.json()["expires_at"] is None
    join = await client.post(
        "/conversations/join",
        json={"invite_token": inv.json()["token"]},
        headers=_auth(tb),
    )
    assert join.status_code == 200, join.text
    assert b in join.json()["participant_user_ids"]


async def test_revoke_invite_blocks_join(client):
    [(_a, ta), (_b, tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    inv = await client.post(f"/conversations/{rid}/invites", json={}, headers=_auth(ta))
    token = inv.json()["token"]
    await client.delete(f"/conversations/{rid}/invites/{token}", headers=_auth(ta))
    join = await client.post("/conversations/join", json={"invite_token": token}, headers=_auth(tb))
    assert join.status_code == 410


async def test_list_invites_owner_only(client):
    [(_a, ta), (_b, tb)] = await _make_users(client, 2)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [_b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    await client.post(f"/conversations/{rid}/invites", json={}, headers=_auth(ta))
    resp = await client.get(f"/conversations/{rid}/invites", headers=_auth(ta))
    assert resp.status_code == 200
    assert len(resp.json()) == 1
    # member 는 403.
    forbidden = await client.get(f"/conversations/{rid}/invites", headers=_auth(tb))
    assert forbidden.status_code == 403


async def test_join_invalid_token_404(client):
    [(_a, ta)] = await _make_users(client, 1)
    resp = await client.post(
        "/conversations/join", json={"invite_token": "nonexistent"}, headers=_auth(ta)
    )
    assert resp.status_code == 404


# --------------------------------------------------------------------------- #
# 검색
# --------------------------------------------------------------------------- #


async def test_search_my_group_conversations(client):
    [(_a, ta)] = await _make_users(client, 1)
    await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "스터디 모임", "member_usernames": []},
        headers=_auth(ta),
    )
    await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "농구팀", "member_usernames": []},
        headers=_auth(ta),
    )
    resp = await client.get("/conversations/group/search?q=스터디", headers=_auth(ta))
    assert resp.status_code == 200
    titles = [c["title"] for c in resp.json()]
    assert "스터디 모임" in titles
    assert "농구팀" not in titles


async def test_search_only_returns_my_rooms(client):
    [(_a, ta), (_b, tb)] = await _make_users(client, 2)
    await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "비밀 회의", "member_usernames": []},
        headers=_auth(ta),
    )
    resp = await client.get("/conversations/group/search?q=비밀", headers=_auth(tb))
    assert resp.status_code == 200
    assert resp.json() == []


# --------------------------------------------------------------------------- #
# 권한 일반
# --------------------------------------------------------------------------- #


async def test_create_group_requires_auth(client):
    resp = await client.post(
        "/conversations/group", json={"id": _make_group_id(), "title": "X", "member_usernames": []}
    )
    assert resp.status_code == 401


# --------------------------------------------------------------------------- #
# Group ID · 시그널 정합 · 형식 · 중복 방어 (Phase A · 2026-08-05)
# --------------------------------------------------------------------------- #


async def test_create_group_id_wrong_prefix_422(client):
    """`g_` 아닌 prefix 는 · pydantic pattern · 검증 · 422."""
    [(_a, ta)] = await _make_users(client, 1)
    import secrets as _s

    bad_id = f"x_{_s.token_hex(32)}"
    resp = await client.post(
        "/conversations/group",
        json={"id": bad_id, "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    assert resp.status_code == 422


async def test_create_group_id_wrong_length_422(client):
    """256-bit (hex 64자) 아니면 · pydantic pattern · 검증 · 422."""
    [(_a, ta)] = await _make_users(client, 1)
    import secrets as _s

    # 32-bit (hex 8) · 이전 형식 · 재발 방지
    bad_id = f"g_{_s.token_hex(4)}"
    resp = await client.post(
        "/conversations/group",
        json={"id": bad_id, "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    assert resp.status_code == 422


async def test_create_group_id_valid_256_bit_ok(client):
    """256-bit hex (64자) · 정상 통과."""
    [(_a, ta)] = await _make_users(client, 1)
    gid = _make_group_id()
    assert len(gid) == 66  # "g_" + 64 hex
    resp = await client.post(
        "/conversations/group",
        json={"id": gid, "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    assert resp.status_code == 200
    assert resp.json()["conversation_id"] == gid


async def test_only_owner_can_kick(client):
    """강퇴는 방장만 — 멤버는 다른 멤버를 못 내보낸다.

    강퇴가 상대 기기의 방을 지우는 동작으로 바뀌면서, 그만한 권한을 방장 외에 주는 것이
    과했다. 예전에는 owner/admin 이면 자기보다 아래를 내보낼 수 있었다.
    (자진 나가기는 이 규칙 밖이라 멤버도 계속 스스로 나갈 수 있다.)
    """
    [(_a, ta), (b, tb), (c, _tc)] = await _make_users(client, 3)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b, c]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]

    kick = await client.delete(f"/conversations/{rid}/members/{c}", headers=_auth(tb))
    assert kick.status_code == 403, kick.text
    assert "owner" in kick.json()["detail"].lower()

    # 멤버 본인의 자진 나가기는 계속 된다.
    leave = await client.delete(f"/conversations/{rid}/members/{b}", headers=_auth(tb))
    assert leave.status_code == 200, leave.text


# --------------------------------------------------------------------------- #
# 인원 변경 → 남은 사람들 목록 다시 읽기 (2026-10-20)
#
# 초대 · 나가기 · 강퇴 · 초대 링크 입장 뒤 다른 참여자의 목록 인원수("· 3")가 다음
# 메시지 전까지 옛 값에 머물러, 방 안 헤더와 숫자가 달랐다. 커밋 뒤 서버가 알린다.
# --------------------------------------------------------------------------- #


def _capture_list_signals(monkeypatch) -> list[tuple[str, str]]:
    from binu_server.realtime.manager import manager

    sent: list[tuple[str, str]] = []

    async def _capture(username: str, payload) -> None:
        if isinstance(payload, dict) and payload.get("type") == "conversation.created":
            sent.append((username, payload["payload"]["conversation_id"]))

    monkeypatch.setattr(manager, "send_user", _capture)
    return sent


async def test_leave_tells_remaining_members_to_refresh_list(client, monkeypatch):
    [(a, ta), (b, _tb), (c, tc)] = await _make_users(client, 3)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b, c]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    sent = _capture_list_signals(monkeypatch)

    resp = await client.delete(f"/conversations/{rid}/members/{c}", headers=_auth(tc))
    assert resp.status_code == 200

    assert sorted(user for user, room in sent if room == rid) == sorted([a, b])
    listed = (await client.get("/conversations", headers=_auth(ta))).json()
    row = next(x for x in listed if x["conversation_id"] == rid)
    assert row["member_count"] == 2


async def test_kick_tells_owner_and_remaining_members(client, monkeypatch):
    [(a, ta), (b, _tb), (c, _tc)] = await _make_users(client, 3)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b, c]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    sent = _capture_list_signals(monkeypatch)

    resp = await client.delete(f"/conversations/{rid}/members/{c}", headers=_auth(ta))
    assert resp.status_code == 200
    # 강퇴한 방장의 목록도 바뀌어야 한다. 내보내진 사람은 받지 않는다.
    assert sorted(user for user, room in sent if room == rid) == sorted([a, b])


async def test_invite_tells_existing_members_too(client, monkeypatch):
    [(a, ta), (b, _tb), (c, _tc)] = await _make_users(client, 3)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    sent = _capture_list_signals(monkeypatch)

    resp = await client.post(
        f"/conversations/{rid}/members", json={"usernames": [c]}, headers=_auth(ta)
    )
    assert resp.status_code == 200
    # 초대받은 사람(새 방) + 원래 있던 사람들(인원수 변경) 모두.
    assert sorted(user for user, room in sent if room == rid) == sorted([a, b, c])


async def test_invite_link_join_tells_existing_members(client, monkeypatch):
    [(a, ta), (b, _tb), (c, tc)] = await _make_users(client, 3)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    token = (await client.post(f"/conversations/{rid}/invites", json={}, headers=_auth(ta))).json()[
        "token"
    ]
    sent = _capture_list_signals(monkeypatch)

    join = await client.post("/conversations/join", json={"invite_token": token}, headers=_auth(tc))
    assert join.status_code == 200
    assert sorted(user for user, room in sent if room == rid) == sorted([a, b])


# --------------------------------------------------------------------------- #
# 직접 초대는 서로 추가한 친구만 (2026-10-27)
# --------------------------------------------------------------------------- #


async def _follow(client, follower: str, followee: str) -> None:
    async with client.session_factory() as s:
        s.add(models.Follow(follower_username=follower, followee_username=followee))
        await s.commit()


async def test_create_group_with_a_non_friend_is_403_and_creates_nothing(client):
    [(_a, ta), (b, _tb)] = await _make_users(client, 2, friends=False)
    rid = _make_group_id()

    resp = await client.post(
        "/conversations/group",
        json={"id": rid, "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )

    assert resp.status_code == 403
    assert resp.json()["detail"] == "not mutual friends"
    async with client.session_factory() as s:
        assert (await s.execute(select(models.Room).where(models.Room.id == rid))).first() is None


async def test_create_group_unknown_member_is_still_404_before_the_friend_check(client):
    [(_a, ta)] = await _make_users(client, 1, friends=False)
    resp = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": ["ghost"]},
        headers=_auth(ta),
    )
    assert resp.status_code == 404


async def test_create_group_without_members_needs_no_friends(client):
    [(_a, ta)] = await _make_users(client, 1, friends=False)
    resp = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    assert resp.status_code == 200, resp.text


async def test_add_member_who_is_not_the_actors_friend_is_403(client):
    """b 가 c 를 초대한다 — c 는 방장(a)의 친구지만 초대하는 b 의 친구가 아니다."""
    [(a, ta), (b, tb), (c, _tc)] = await _make_users(client, 3, friends=False)
    await _befriend_all(client, [a, b])
    await _befriend_all(client, [a, c])
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": [b]},
        headers=_auth(ta),
    )
    assert r.status_code == 200, r.text
    rid = r.json()["conversation_id"]

    resp = await client.post(
        f"/conversations/{rid}/members", json={"usernames": [c]}, headers=_auth(tb)
    )
    assert resp.status_code == 403
    assert resp.json()["detail"] == "not mutual friends"
    members = await client.get(f"/conversations/{rid}/members", headers=_auth(ta))
    assert {m["username"] for m in members.json()} == {a, b}

    # 방장(a)은 친구라 초대할 수 있다.
    resp = await client.post(
        f"/conversations/{rid}/members", json={"usernames": [c]}, headers=_auth(ta)
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["added"] == [c]


async def test_re_adding_an_existing_member_needs_no_friend_check(client):
    """이미 방에 있는 사람은 건너뛴다 — 친구가 아니어도(초대 링크로 들어옴) 실패하지 않는다."""
    [(a, ta), (b, tb)] = await _make_users(client, 2, friends=False)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    token = (await client.post(f"/conversations/{rid}/invites", json={}, headers=_auth(ta))).json()[
        "token"
    ]
    assert (
        await client.post("/conversations/join", json={"invite_token": token}, headers=_auth(tb))
    ).status_code == 200

    resp = await client.post(
        f"/conversations/{rid}/members", json={"usernames": [b]}, headers=_auth(ta)
    )
    assert resp.status_code == 200
    assert resp.json()["added"] == []


async def test_invite_link_join_stays_open_to_non_friends(client):
    [(_a, ta), (b, tb)] = await _make_users(client, 2, friends=False)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    token = (await client.post(f"/conversations/{rid}/invites", json={}, headers=_auth(ta))).json()[
        "token"
    ]

    join = await client.post("/conversations/join", json={"invite_token": token}, headers=_auth(tb))

    assert join.status_code == 200, join.text
    assert b in join.json()["participant_user_ids"]


async def test_add_members_reads_the_actors_friends_once(client, monkeypatch):
    """여러 명을 한 번에 초대해도 초대하는 사람의 친구 목록은 한 번만 읽는다 — 사람마다 읽으면
    50명 초대에 같은 follows 자기 조인이 50번 돈다."""
    users = await _make_users(client, 4)
    (a, ta), others = users[0], [u for u, _ in users[1:]]
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]
    calls: list[str] = []
    original = relationships.mutual_friends

    async def _counting(db, username):
        calls.append(username)
        return await original(db, username)

    monkeypatch.setattr(relationships, "mutual_friends", _counting)

    resp = await client.post(
        f"/conversations/{rid}/members", json={"usernames": others}, headers=_auth(ta)
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["added"] == others
    assert calls == [a]


async def test_add_members_unknown_user_is_404_before_a_non_friend_403(client):
    """한 번에 검사해도 오류 순서는 그대로다 — 없는 사람(404)이 친구 아님(403)보다 먼저. 아무도
    넣지 않는다."""
    [(a, ta), (b, _tb)] = await _make_users(client, 2, friends=False)
    r = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "X", "member_usernames": []},
        headers=_auth(ta),
    )
    rid = r.json()["conversation_id"]

    resp = await client.post(
        f"/conversations/{rid}/members", json={"usernames": [b, "ghost"]}, headers=_auth(ta)
    )

    assert (resp.status_code, resp.json()["detail"]) == (404, "User not found: ghost")
    resp = await client.post(
        f"/conversations/{rid}/members", json={"usernames": [b]}, headers=_auth(ta)
    )
    assert (resp.status_code, resp.json()["detail"]) == (403, "not mutual friends")
    members = await client.get(f"/conversations/{rid}/members", headers=_auth(ta))
    assert {m["username"] for m in members.json()} == {a}


# --------------------------------------------------------------------------- #
# 일반 단톡은 내가 추가한 공개 계정도 직접 초대할 수 있다 (2026-11-05)
# --------------------------------------------------------------------------- #


def _make_secret_group_id() -> str:
    return f"sg_{secrets.token_hex(32)}"


async def _create_group(client, token: str, members: list[str], group_id: str | None = None):
    return await client.post(
        "/conversations/group",
        json={"id": group_id or _make_group_id(), "title": "X", "member_usernames": members},
        headers=_auth(token),
    )


async def _empty_group(client, token: str, group_id: str | None = None) -> str:
    resp = await _create_group(client, token, [], group_id)
    assert resp.status_code == 200, resp.text
    return resp.json()["conversation_id"]


async def _add_members(client, token: str, room_id: str, usernames: list[str]):
    return await client.post(
        f"/conversations/{room_id}/members", json={"usernames": usernames}, headers=_auth(token)
    )


async def _member_names(client, token: str, room_id: str) -> set[str]:
    resp = await client.get(f"/conversations/{room_id}/members", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    return {m["username"] for m in resp.json()}


async def _set_private(client, token: str, is_private: bool = True) -> None:
    resp = await client.patch("/me/privacy", json={"is_private": is_private}, headers=_auth(token))
    assert resp.status_code == 200, resp.text


async def _block(client, blocker: str, blocked: str) -> None:
    """차단 행만 넣는다 — `POST /blocks` 는 Follow 도 지워서 차단 판정까지 닿지 않는다."""
    async with client.session_factory() as s:
        s.add(models.UserBlock(blocker_username=blocker, blocked_username=blocked))
        await s.commit()


async def _assert_invite_refused(
    client, actor: str, token: str, invitees: list[str], make_id=_make_group_id
) -> None:
    """만들 때도 멤버 추가할 때도 403 이고, 방도 멤버도 생기지 않는다."""
    rid = make_id()
    resp = await _create_group(client, token, invitees, rid)
    assert (resp.status_code, resp.json()["detail"]) == (403, "not mutual friends")
    async with client.session_factory() as s:
        assert (await s.execute(select(models.Room).where(models.Room.id == rid))).first() is None

    rid = await _empty_group(client, token, make_id())
    resp = await _add_members(client, token, rid, invitees)
    assert (resp.status_code, resp.json()["detail"]) == (403, "not mutual friends")
    assert await _member_names(client, token, rid) == {actor}


async def _assert_invite_allowed(
    client, token: str, invitees: list[str], make_id=_make_group_id
) -> None:
    """만들 때도 멤버 추가할 때도 들어간다."""
    resp = await _create_group(client, token, invitees, make_id())
    assert resp.status_code == 200, resp.text
    assert set(invitees) <= set(resp.json()["participant_user_ids"])

    rid = await _empty_group(client, token, make_id())
    resp = await _add_members(client, token, rid, invitees)
    assert resp.status_code == 200, resp.text
    assert resp.json()["added"] == invitees


async def test_public_one_way_can_be_invited_at_create(client):
    [(a, ta), (b, _tb)] = await _make_users(client, 2, friends=False)
    await _follow(client, a, b)

    resp = await _create_group(client, ta, [b])

    assert resp.status_code == 200, resp.text
    assert await _member_names(client, ta, resp.json()["conversation_id"]) == {a, b}


async def test_public_one_way_can_be_invited_at_add_member(client):
    [(a, ta), (b, _tb)] = await _make_users(client, 2, friends=False)
    await _follow(client, a, b)
    rid = await _empty_group(client, ta)

    resp = await _add_members(client, ta, rid, [b])

    assert resp.status_code == 200, resp.text
    assert resp.json()["added"] == [b]
    assert await _member_names(client, ta, rid) == {a, b}


async def test_plain_member_invites_with_their_own_follow(client):
    """초대하는 사람의 추가만 본다 — 방장이 추가한 사람이어도 초대하는 멤버가 추가해야 한다."""
    [(a, ta), (b, tb), (c, _tc)] = await _make_users(client, 3, friends=False)
    await _follow(client, a, c)
    await _befriend_all(client, [a, b])
    rid = (await _create_group(client, ta, [b])).json()["conversation_id"]

    resp = await _add_members(client, tb, rid, [c])
    assert (resp.status_code, resp.json()["detail"]) == (403, "not mutual friends")

    await _follow(client, b, c)
    resp = await _add_members(client, tb, rid, [c])
    assert resp.status_code == 200, resp.text
    assert resp.json()["added"] == [c]


async def test_private_inviter_can_still_invite_a_public_one_way(client):
    """비공개인지는 초대받는 사람만 본다."""
    [(a, ta), (b, _tb)] = await _make_users(client, 2, friends=False)
    await _follow(client, a, b)
    await _set_private(client, ta)

    await _assert_invite_allowed(client, ta, [b])


async def test_one_way_to_a_private_account_is_403(client):
    """공개일 때 추가했어도 지금 비공개면 요청으로 돌아간 것이다. 다시 공개로 풀면 된다."""
    [(a, ta), (b, tb)] = await _make_users(client, 2, friends=False)
    await _follow(client, a, b)
    await _set_private(client, tb)

    await _assert_invite_refused(client, a, ta, [b])

    await _set_private(client, tb, False)
    await _assert_invite_allowed(client, ta, [b])


async def test_pending_request_to_a_private_account_is_403(client):
    """비공개 계정에 보낸 요청은 Follow 행이 있어도 안 된다. 수락하면 친구라 된다."""
    [(a, ta), (b, tb)] = await _make_users(client, 2, friends=False)
    await _set_private(client, tb)
    sent = await client.post("/friends/requests", json={"target_username": b}, headers=_auth(ta))
    assert sent.status_code == 200, sent.text
    assert sent.json()["follow_state"] == "pending"

    await _assert_invite_refused(client, a, ta, [b])

    accept = await client.post(f"/friends/requests/follow-{a}-{b}/accept", headers=_auth(tb))
    assert accept.status_code == 200, accept.text
    await _assert_invite_allowed(client, ta, [b])


async def test_no_relation_is_403_even_for_a_public_account(client):
    [(a, ta), (b, _tb)] = await _make_users(client, 2, friends=False)

    await _assert_invite_refused(client, a, ta, [b])


async def test_follower_i_did_not_add_is_403(client):
    """상대만 나를 추가한 사이 — 공개 계정이어도 내가 추가하지 않았으면 안 된다."""
    [(a, ta), (b, _tb)] = await _make_users(client, 2, friends=False)
    await _follow(client, b, a)

    await _assert_invite_refused(client, a, ta, [b])


@pytest.mark.parametrize("actor_blocks", [True, False])
async def test_blocked_either_way_is_403_with_the_follow_row_in_place(client, actor_blocks):
    [(a, ta), (b, _tb)] = await _make_users(client, 2, friends=False)
    await _follow(client, a, b)
    await _block(client, *((a, b) if actor_blocks else (b, a)))

    await _assert_invite_refused(client, a, ta, [b])


@pytest.mark.parametrize("actor_blocks", [True, False])
async def test_blocked_through_the_api_is_403(client, actor_blocks):
    """진짜 차단 경로 — Follow 까지 지워지고, 풀어도 되살아나지 않으니 그대로 403 이다."""
    [(a, ta), (b, tb)] = await _make_users(client, 2, friends=False)
    await _follow(client, a, b)
    blocker_token, target = (ta, b) if actor_blocks else (tb, a)
    resp = await client.post(
        "/blocks", json={"target_username": target}, headers=_auth(blocker_token)
    )
    assert resp.status_code == 200, resp.text

    await _assert_invite_refused(client, a, ta, [b])

    resp = await client.delete(f"/blocks/{target}", headers=_auth(blocker_token))
    assert resp.status_code == 200, resp.text
    await _assert_invite_refused(client, a, ta, [b])


async def test_secret_group_stays_mutual_only(client):
    """비밀 단톡은 공개 계정이어도 한쪽 추가로는 안 된다. 서로 추가하면 된다."""
    [(a, ta), (b, _tb)] = await _make_users(client, 2, friends=False)
    await _follow(client, a, b)

    await _assert_invite_refused(client, a, ta, [b], make_id=_make_secret_group_id)

    await _follow(client, b, a)
    await _assert_invite_allowed(client, ta, [b], make_id=_make_secret_group_id)


@pytest.mark.parametrize("make_id", [_make_group_id, _make_secret_group_id])
async def test_mutual_friend_is_still_allowed_even_if_private(client, make_id):
    [(a, ta), (b, tb)] = await _make_users(client, 2)
    await _set_private(client, tb)

    await _assert_invite_allowed(client, ta, [b], make_id=make_id)


async def test_mixed_list_with_one_bad_person_is_403_and_adds_nobody(client):
    """친구 · 공개 한쪽 추가는 괜찮아도 한 명이 안 되면 전체가 403 이다."""
    [(a, ta), (friend, _tf), (public, _tp), (stranger, _ts)] = await _make_users(
        client, 4, friends=False
    )
    await _befriend_all(client, [a, friend])
    await _follow(client, a, public)

    await _assert_invite_refused(client, a, ta, [friend, public, stranger])

    await _assert_invite_allowed(client, ta, [friend, public])


async def test_invite_link_join_still_ignores_relations_and_privacy(client):
    """초대 링크는 그대로다 — 관계가 없는 비공개 계정도 링크로는 들어온다."""
    [(a, ta), (b, tb)] = await _make_users(client, 2, friends=False)
    await _set_private(client, tb)
    rid = await _empty_group(client, ta)
    token = (await client.post(f"/conversations/{rid}/invites", json={}, headers=_auth(ta))).json()[
        "token"
    ]

    join = await client.post("/conversations/join", json={"invite_token": token}, headers=_auth(tb))

    assert join.status_code == 200, join.text
    assert await _member_names(client, ta, rid) == {a, b}


async def test_invite_rule_query_count_does_not_grow_with_people(client):
    """관계 판정은 사람 수와 상관없이 일정한 횟수로 끝난다 — 사람마다 묻지 않는다."""
    users = await _make_users(client, 5, friends=False)
    a, others = users[0][0], [u for u, _ in users[1:]]
    for other in others:
        await _follow(client, a, other)
    engine = client.session_factory.kw["bind"].sync_engine
    statements: list[str] = []

    def _record(_conn, _cursor, statement, *_rest) -> None:
        statements.append(statement)

    async def _count(invitees: list[str], room_id: str) -> tuple[int, set[str]]:
        statements.clear()
        event.listen(engine, "before_cursor_execute", _record)
        try:
            async with client.session_factory() as s:
                allowed = await relationships.can_invite_to_group_many(
                    s, a, invitees, room_id=room_id
                )
        finally:
            event.remove(engine, "before_cursor_execute", _record)
        return len(statements), allowed

    assert await _count(others[:1], _make_group_id()) == (4, set(others[:1]))
    assert await _count(others, _make_group_id()) == (4, set(others))
    # 비밀 단톡은 친구 목록만 본다.
    assert await _count(others, _make_secret_group_id()) == (1, set())
