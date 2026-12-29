"""HTTP-level integration tests for /push/register + /push/unregister (Issue #34) + /push/badge.

대상:
  - 인증 없이 호출하면 401 (Bearer 필수)
  - 등록 → push_tokens 행 1개, 같은 device_id 재등록은 upsert
  - platform 화이트리스트(android|ios) 밖이면 422
  - language(알림 문구 언어, 선택)는 en|ko 만 저장하고 그 밖은 NULL(한국어) — 422 아님
  - 해제는 멱등이고, 남의 행을 건드리지 않는다 (username 은 Bearer 에서만 온다)

test_me_endpoints.py 와 동일하게 SMS 게이트를 먼저 통과시킨 뒤 가입/로그인한다.
"""

from sqlalchemy import select

from binu_server.db import models

_TOKEN = "fcm-token-aaaaaaaaaaaaaaaaaaaa"


async def _verify_phone(client, phone: str) -> None:
    req = await client.post("/auth/sms/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    ver = await client.post(
        "/auth/sms/verify", json={"phone": phone, "code": req.json()["dev_code"]}
    )
    assert ver.status_code == 200, ver.text


async def _register_user(client, username: str, phone: str) -> None:
    await _verify_phone(client, phone)
    resp = await client.post(
        "/register",
        json={"username": username, "password": "pw", "nickname": username, "phone": phone},
    )
    assert resp.status_code == 200, resp.text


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


async def _auth(client, username: str, phone: str) -> dict:
    await _register_user(client, username, phone)
    return {"Authorization": f"Bearer {await _login(client, username)}"}


async def _tokens(client) -> list[models.PushToken]:
    async with client.session_factory() as s:
        return list((await s.execute(select(models.PushToken))).scalars().all())


async def test_register_requires_bearer(client):
    resp = await client.post(
        "/push/register", json={"token": _TOKEN, "platform": "android", "device_id": "dev1"}
    )
    assert resp.status_code == 401


async def test_unregister_requires_bearer(client):
    resp = await client.post("/push/unregister", json={"device_id": "dev1"})
    assert resp.status_code == 401


async def test_register_then_upsert(client):
    headers = await _auth(client, "alice", "01011110001")
    body = {"token": _TOKEN, "platform": "android", "device_id": "dev1"}

    resp = await client.post("/push/register", json=body, headers=headers)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"status": "registered"}

    # 같은 기기, 새 토큰(FCM 로테이션) → 새 행이 아니라 갱신.
    resp = await client.post(
        "/push/register", json={**body, "token": _TOKEN + "-v2"}, headers=headers
    )
    assert resp.status_code == 200, resp.text

    rows = await _tokens(client)
    assert len(rows) == 1
    assert rows[0].token == _TOKEN + "-v2"
    assert rows[0].username == "alice"


async def test_register_rejects_unknown_platform(client):
    headers = await _auth(client, "bobby", "01011110002")
    resp = await client.post(
        "/push/register",
        json={"token": _TOKEN, "platform": "windows", "device_id": "dev1"},
        headers=headers,
    )
    assert resp.status_code == 422, resp.text


async def test_register_with_and_without_language(client):
    """알림 문구 언어 (2026-10-24). 옛 앱은 language 를 보내지 않는다 → NULL(한국어)."""
    headers = await _auth(client, "alice", "01011110021")
    base = {"token": _TOKEN, "platform": "android"}

    for device_id, extra in (
        ("dev-en", {"language": "en"}),
        ("dev-ko", {"language": "ko"}),
        ("dev-old", {}),
        ("dev-null", {"language": None}),
    ):
        resp = await client.post(
            "/push/register", json={**base, "device_id": device_id, **extra}, headers=headers
        )
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"status": "registered"}

    langs = {r.device_id: r.language for r in await _tokens(client)}
    assert langs == {"dev-en": "en", "dev-ko": "ko", "dev-old": None, "dev-null": None}


async def test_register_unknown_language_is_stored_as_null(client):
    """모르는 값은 422 가 아니라 NULL — 토큰 등록이 실패하면 알림이 끊긴다."""
    headers = await _auth(client, "alice", "01011110022")
    for i, value in enumerate(("ja", "EN", "", 5, ["en"], "x" * 500)):
        resp = await client.post(
            "/push/register",
            json={"token": _TOKEN, "platform": "ios", "device_id": f"dev{i}", "language": value},
            headers=headers,
        )
        assert resp.status_code == 200, resp.text
    assert {r.language for r in await _tokens(client)} == {None}


async def test_register_upsert_updates_language(client):
    headers = await _auth(client, "alice", "01011110023")
    body = {"token": _TOKEN, "platform": "ios", "device_id": "dev1"}
    for language in ("en", "ko", "en"):
        resp = await client.post(
            "/push/register", json={**body, "language": language}, headers=headers
        )
        assert resp.status_code == 200, resp.text
        rows = await _tokens(client)
        assert [(r.device_id, r.language) for r in rows] == [("dev1", language)]


async def test_unregister_is_idempotent_and_scoped_to_caller(client):
    alice = await _auth(client, "alice", "01011110003")
    bobby = await _auth(client, "bobby", "01011110004")
    # 두 사람이 같은 device_id 문자열을 쓰더라도 행은 (username, device_id) 로 갈린다.
    for headers, token in ((alice, "tok-alice"), (bobby, "tok-bobby")):
        resp = await client.post(
            "/push/register",
            json={"token": token, "platform": "android", "device_id": "shared"},
            headers=headers,
        )
        assert resp.status_code == 200, resp.text
    assert len(await _tokens(client)) == 2

    resp = await client.post("/push/unregister", json={"device_id": "shared"}, headers=bobby)
    assert resp.status_code == 200
    assert resp.json() == {"status": "unregistered"}
    # 멱등: 없는 행을 또 지워도 200. 로그아웃 흐름을 막으면 안 된다.
    resp = await client.post("/push/unregister", json={"device_id": "shared"}, headers=bobby)
    assert resp.status_code == 200

    rows = await _tokens(client)
    assert [r.username for r in rows] == ["alice"], "남의 토큰을 지우면 안 된다"


async def test_badge_requires_bearer(client):
    resp = await client.post("/push/badge", json={"device_id": "dev1", "count": 1})
    assert resp.status_code == 401


async def test_badge_report_updates_own_row(client):
    headers = await _auth(client, "alice", "01011110005")
    await client.post(
        "/push/register",
        json={"token": _TOKEN, "platform": "ios", "device_id": "dev1"},
        headers=headers,
    )

    resp = await client.post("/push/badge", json={"device_id": "dev1", "count": 4}, headers=headers)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"status": "ok", "updated": True}
    rows = await _tokens(client)
    assert (rows[0].badge_base, rows[0].badge_pushed) == (4, 0)


async def test_badge_rejects_negative_count(client):
    headers = await _auth(client, "bobby", "01011110006")
    resp = await client.post(
        "/push/badge", json={"device_id": "dev1", "count": -1}, headers=headers
    )
    assert resp.status_code == 422, resp.text


# ---------------------------------------------------------------------------
# /push/live-activity — 아이폰 다이내믹 아일랜드 토큰 (2026-10-23)
# ---------------------------------------------------------------------------
async def _la_rows(client) -> list[models.LiveActivityToken]:
    async with client.session_factory() as s:
        return list((await s.execute(select(models.LiveActivityToken))).scalars().all())


async def test_live_activity_requires_bearer(client):
    resp = await client.post("/push/live-activity", json={"device_id": "dev1", "token": "la"})
    assert resp.status_code == 401
    resp = await client.post("/push/live-activity/sync", json={"device_id": "dev1"})
    assert resp.status_code == 401


async def test_live_activity_tokens_upsert_and_sync(client):
    headers = await _auth(client, "alice", "01011110011")

    for body in (
        {"device_id": "dev1", "token": "start1"},
        {"device_id": "dev1", "token": "start2"},
        {"device_id": "dev1", "token": "upd", "activity_id": "bob"},
    ):
        resp = await client.post("/push/live-activity", json=body, headers=headers)
        assert resp.status_code == 200, resp.text

    rows = {(r.activity_id, r.token) for r in await _la_rows(client)}
    assert rows == {("", "start2"), ("bob", "upd")}

    resp = await client.post(
        "/push/live-activity/sync", json={"device_id": "dev1", "active_ids": []}, headers=headers
    )
    assert resp.status_code == 200, resp.text
    assert [(r.activity_id, r.token) for r in await _la_rows(client)] == [("", "start2")]


async def test_live_activity_rejects_empty_token(client):
    headers = await _auth(client, "alice", "01011110012")
    resp = await client.post(
        "/push/live-activity", json={"device_id": "dev1", "token": ""}, headers=headers
    )
    assert resp.status_code == 422
