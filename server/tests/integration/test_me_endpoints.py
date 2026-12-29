"""HTTP-level integration tests for the profile feature surface.

대상:
  - POST /register 에 handle 페이로드 처리 (명시 입력 / 충돌 / 자동 생성)
  - GET /handle/suggest (인증 불필요)
  - GET /me (Bearer JWT)
  - PATCH /me/handle (정상 / 충돌 / 동일값 no-op / 검증 실패 / 미인증)
  - PATCH /me/nickname (정상 / 길이 초과 / 빈값 / 미인증)
  - friend 직렬화 응답에 handle 포함

기존 test_auth_endpoints.py 의 ``register`` 헬퍼와 동일 패턴을 사용해 SMS 게이트를
먼저 통과시킨 뒤 가입한다.
"""

import pytest
from sqlalchemy import select

from binu_server.db import models
from binu_server.services.profile_validation import HANDLE_PATTERN

# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


async def _verify_phone(client, phone: str) -> None:
    req = await client.post("/auth/sms/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    code = req.json()["dev_code"]
    ver = await client.post("/auth/sms/verify", json={"phone": phone, "code": code})
    assert ver.status_code == 200, ver.text


async def _register(client, username: str, phone: str, *, handle: str | None = None) -> dict:
    await _verify_phone(client, phone)
    payload = {
        "username": username,
        "password": "pw",
        "nickname": username,
        "phone": phone,
    }
    if handle is not None:
        payload["handle"] = handle
    resp = await client.post("/register", json=payload)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "CREATED", body
    return body


async def _login(client, username: str) -> str:
    """로그인 3-콜 — /login 은 티켓만 주고, 전화번호 인증을 마쳐야 토큰이 나온다."""
    start = await client.post("/login", json={"username": username, "password": "pw"})
    assert start.status_code == 200, start.text
    ticket = start.json()["ticket"]
    req = await client.post("/login/sms/request", json={"ticket": ticket})
    assert req.status_code == 200, req.text
    done = await client.post(
        "/login/verify", json={"ticket": ticket, "code": req.json()["dev_code"]}
    )
    assert done.status_code == 200, done.text
    return done.json()["access_token"]


# --------------------------------------------------------------------------- #
# /register — handle 처리
# --------------------------------------------------------------------------- #


async def test_register_auto_generates_handle_when_omitted(client):
    body = await _register(client, "alice", "01000001001")
    assert isinstance(body["handle"], str)
    assert body["handle"].startswith("user_")
    assert HANDLE_PATTERN.fullmatch(body["handle"])


async def test_register_auto_generates_handle_when_empty_string(client):
    body = await _register(client, "alice2", "01000001002", handle="")
    assert isinstance(body["handle"], str)
    assert body["handle"].startswith("user_")


async def test_register_accepts_explicit_handle(client):
    body = await _register(client, "alice3", "01000001003", handle="alice_explicit")
    assert body["handle"] == "alice_explicit"


async def test_register_rejects_uppercase_handle(client):
    # 정책 변경(2026-06-30): 대문자를 자동 소문자로 바꾸지 않고 명시적으로 거부한다.
    await _verify_phone(client, "01000001004")
    resp = await client.post(
        "/register",
        json={
            "username": "alice4",
            "password": "pw",
            "phone": "01000001004",
            "handle": "ALICE.X",
        },
    )
    assert resp.status_code == 400
    assert "대문자" in resp.json()["detail"]


async def test_register_rejects_invalid_handle(client):
    await _verify_phone(client, "01000001005")
    resp = await client.post(
        "/register",
        json={
            "username": "alice5",
            "password": "pw",
            "phone": "01000001005",
            "handle": "bad!handle",
        },
    )
    assert resp.status_code == 400
    assert "허용" in resp.json()["detail"] or "1~30자" in resp.json()["detail"]


async def test_register_conflicts_on_taken_handle(client):
    await _register(client, "alice6", "01000001006", handle="popular")
    # 다른 사용자가 같은 handle 로 가입 시도 → 409.
    await _verify_phone(client, "01000001007")
    resp = await client.post(
        "/register",
        json={
            "username": "bob6",
            "password": "pw",
            "phone": "01000001007",
            "handle": "popular",
        },
    )
    assert resp.status_code == 409
    assert resp.json() == {"detail": "handle already taken"}


async def test_register_persists_handle_to_db(client):
    await _register(client, "alice7", "01000001008", handle="alice_persist")
    async with client.session_factory() as db:
        user = (
            await db.execute(select(models.User).where(models.User.username == "alice7"))
        ).scalar_one()
    assert user.handle == "alice_persist"


# --------------------------------------------------------------------------- #
# /handle/suggest
# --------------------------------------------------------------------------- #


async def test_handle_suggest_no_auth_required(client):
    resp = await client.get("/handle/suggest")
    assert resp.status_code == 200
    handle = resp.json()["handle"]
    assert handle.startswith("user_")
    assert HANDLE_PATTERN.fullmatch(handle)


async def test_handle_suggest_returns_unused_handle(client):
    # DB 에 이미 같은 형식의 handle 이 있어도 추천은 새 값을 돌려준다.
    await _register(client, "occupied", "01000001020")
    resp = await client.get("/handle/suggest")
    assert resp.status_code == 200
    suggested = resp.json()["handle"]
    # 추천은 DB 에서 충돌 검사를 거치므로 기존 점유자(occupied 의 handle)와 달라야 한다.
    async with client.session_factory() as db:
        existing = (
            await db.execute(select(models.User).where(models.User.handle == suggested))
        ).scalar_one_or_none()
    assert existing is None


# --------------------------------------------------------------------------- #
# /me
# --------------------------------------------------------------------------- #


async def test_get_me_returns_full_profile(client):
    await _register(client, "frank", "01000001031", handle="frank_h")
    token = await _login(client, "frank")
    resp = await client.get("/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["username"] == "frank"
    assert body["handle"] == "frank_h"
    assert body["nickname"] == "frank"
    assert "friend_code" not in body
    assert body["phone"] == "01000001031"
    # 프로필 사진은 out of scope → 항상 null.
    assert body["profile_image_url"] is None
    # 가입 시점엔 handle_changed_at 은 None (변경 이력 없음).
    assert body["handle_changed_at"] is None
    # 이 서버가 아는 기능 (2026-10-31) — 새 앱은 이 목록으로 연락처 자동 추가를 켠다(시험 요청 없이).
    assert "contacts_sync" in body["features"]
    # 일반 단톡에 내가 추가한 공개 계정도 초대할 수 있다 (2026-11-05).
    assert "group_invite_public" in body["features"]
    # 회원 탈퇴 · 사용자 신고 (2026-12-10).
    assert {"account_delete", "user_report"} <= set(body["features"])


async def test_get_me_requires_bearer(client):
    resp = await client.get("/me")
    assert resp.status_code == 401
    assert resp.json() == {"detail": "Bearer token required"}


# --------------------------------------------------------------------------- #
# PATCH /me/handle
# --------------------------------------------------------------------------- #


async def test_change_handle_updates_db_and_timestamp(client):
    await _register(client, "gina", "01000001041", handle="gina_old")
    token = await _login(client, "gina")
    resp = await client.patch(
        "/me/handle",
        json={"handle": "gina_new"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["handle"] == "gina_new"
    assert isinstance(body["handle_changed_at"], str) and body["handle_changed_at"]


async def test_change_handle_same_value_is_noop(client):
    await _register(client, "hank", "01000001042", handle="hank_h")
    token = await _login(client, "hank")
    resp = await client.patch(
        "/me/handle",
        json={"handle": "hank_h"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["handle"] == "hank_h"
    # 동일값이면 handle_changed_at 을 갱신하지 않는다 → 가입 직후라 null.
    assert body["handle_changed_at"] is None


async def test_change_handle_conflict_returns_409(client):
    await _register(client, "iris", "01000001043", handle="iris_h")
    await _register(client, "jade", "01000001044", handle="jade_h")
    token = await _login(client, "iris")
    resp = await client.patch(
        "/me/handle",
        json={"handle": "jade_h"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 409
    assert resp.json() == {"detail": "handle already taken"}


async def test_change_handle_invalid_returns_400(client):
    await _register(client, "kate", "01000001045")
    token = await _login(client, "kate")
    resp = await client.patch(
        "/me/handle",
        json={"handle": "Bad Handle!"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 400
    assert "허용" in resp.json()["detail"] or "1~30자" in resp.json()["detail"]


async def test_change_handle_requires_bearer(client):
    resp = await client.patch("/me/handle", json={"handle": "x"})
    assert resp.status_code == 401


# --------------------------------------------------------------------------- #
# PATCH /me/nickname
# --------------------------------------------------------------------------- #


async def test_change_nickname_success(client):
    await _register(client, "leon", "01000001051")
    token = await _login(client, "leon")
    resp = await client.patch(
        "/me/nickname",
        json={"nickname": "사자"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    assert resp.json() == {"nickname": "사자"}


async def test_change_nickname_trims_whitespace(client):
    await _register(client, "maya", "01000001052")
    token = await _login(client, "maya")
    resp = await client.patch(
        "/me/nickname",
        json={"nickname": "   Mia   "},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    assert resp.json() == {"nickname": "Mia"}


async def test_change_nickname_empty_returns_400(client):
    await _register(client, "nina", "01000001053")
    token = await _login(client, "nina")
    resp = await client.patch(
        "/me/nickname",
        json={"nickname": ""},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 400


@pytest.mark.parametrize("blank", ["", "   "])
async def test_change_nickname_whitespace_only_returns_400(client, blank):
    await _verify_phone(client, "01000001054")
    await client.post(
        "/register",
        json={
            "username": f"omar{len(blank)}",
            "password": "pw",
            "phone": "01000001054",
            "nickname": "Omar",
        },
    )
    token = await _login(client, f"omar{len(blank)}")
    resp = await client.patch(
        "/me/nickname",
        json={"nickname": blank},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 400


async def test_change_nickname_too_long_returns_400(client):
    await _register(client, "paige", "01000001055")
    token = await _login(client, "paige")
    resp = await client.patch(
        "/me/nickname",
        json={"nickname": "x" * 31},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 400


# --------------------------------------------------------------------------- #
# friend 응답에 handle 포함
# --------------------------------------------------------------------------- #


async def test_friends_response_includes_handle(client):
    # 두 사용자가 서로 친구가 된 뒤 /friends 응답에 상대의 handle 이 노출돼야 한다.
    await _register(client, "rory", "01000001061", handle="rory_h")
    await _register(client, "sara", "01000001062", handle="sara_h")
    rory_token = await _login(client, "rory")
    sara_token = await _login(client, "sara")

    # rory → sara 친구요청
    await client.post(
        "/friends/requests",
        json={"target_username": "sara"},
        headers={"Authorization": f"Bearer {rory_token}"},
    )
    # sara 이 수락 (request_id 패턴: follow-rory-sara)
    accept = await client.post(
        "/friends/requests/follow-rory-sara/accept",
        headers={"Authorization": f"Bearer {sara_token}"},
    )
    assert accept.status_code == 200, accept.text

    resp = await client.get("/friends", headers={"Authorization": f"Bearer {rory_token}"})
    assert resp.status_code == 200
    items = resp.json()
    assert len(items) == 1
    assert items[0]["username"] == "sara"
    assert items[0]["handle"] == "sara_h"


async def test_friend_requests_include_bio(client):
    # 앱의 Contact Request 모달이 요청자의 상태메시지를 카드에 그린다.
    await _register(client, "vera", "01000001065", handle="vera_h")
    await _register(client, "walt", "01000001066", handle="walt_h")
    vera_token = await _login(client, "vera")
    walt_token = await _login(client, "walt")
    await client.post(
        "/friends/requests",
        json={"target_username": "walt"},
        headers={"Authorization": f"Bearer {vera_token}"},
    )
    resp = await client.get("/friends/requests", headers={"Authorization": f"Bearer {walt_token}"})
    assert resp.status_code == 200
    items = resp.json()
    assert len(items) == 1
    assert items[0]["username"] == "vera"
    assert "bio" in items[0]


# --------------------------------------------------------------------------- #
# GET /handle/check — 사전 중복확인 (Bearer 필수 · 소유자 정보 무포함)
# --------------------------------------------------------------------------- #


async def test_handle_check_requires_bearer(client):
    """인증 없이 열면 핸들 공간을 무제한으로 훑을 수 있다 — 열거 방어의 1차선."""
    resp = await client.get("/handle/check", params={"handle": "anything"})
    assert resp.status_code == 401, resp.text


async def test_handle_check_reports_free_handle(client):
    await _register(client, "alice", "01000002001")
    token = await _login(client, "alice")
    resp = await client.get(
        "/handle/check",
        params={"handle": "totally.free_1"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["available"] is True
    assert body["reason"] is None


async def test_handle_check_reports_taken_without_leaking_owner(client):
    """핸들 하나로 '그게 누구인지' 를 캐낼 수 있으면 이 엔드포인트가 곧 열거 수단이 된다."""
    bob = await _register(client, "bobby", "01000002002", handle="bobs_handle")
    await _register(client, "alice", "01000002003")
    token = await _login(client, "alice")

    resp = await client.get(
        "/handle/check",
        params={"handle": bob["handle"]},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["available"] is False
    assert body["reason"] == "TAKEN"
    # 소유자를 짐작할 수 있는 값이 하나도 없어야 한다.
    assert set(body.keys()) == {"available", "reason", "message"}
    assert "bobby" not in resp.text


async def test_handle_check_treats_my_own_handle_as_usable(client):
    """내가 이미 쓰는 핸들은 '사용 중' 이 아니라 '그대로 두면 된다' 다."""
    alice = await _register(client, "alice", "01000002004", handle="alice.tag")
    token = await _login(client, "alice")
    resp = await client.get(
        "/handle/check",
        params={"handle": alice["handle"]},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["available"] is True
    assert body["reason"] == "SELF"


async def test_handle_check_rejects_invalid_shape_with_reason(client):
    await _register(client, "alice", "01000002005")
    token = await _login(client, "alice")
    resp = await client.get(
        "/handle/check",
        params={"handle": "BADCAPS"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["available"] is False
    assert body["reason"] == "INVALID"
    assert body["message"]
