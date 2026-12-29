"""정상 채팅 identity 라우터 테스트."""


async def test_register_identity_creates_row(client, register_user, auth_headers, b64):
    token = await register_user(client, "alice", "pw", "01000000101")
    identity = b64(b"identity_pub_alice_32_bytes_XXXXX")
    resp = await client.post(
        "/identity/register",
        json={"user_id": "alice", "identity_pub_base64": identity},
        headers=auth_headers(token),
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["status"] == "ok"


async def test_get_identity_returns_stored_pub(client, register_user, auth_headers, b64):
    token = await register_user(client, "alice", "pw", "01000000102")
    identity = b64(b"identity_pub_alice_32_bytes_XXXXX")
    await client.post(
        "/identity/register",
        json={"user_id": "alice", "identity_pub_base64": identity},
        headers=auth_headers(token),
    )
    resp = await client.get("/identity/alice", headers=auth_headers(token))
    assert resp.status_code == 200
    assert resp.json() == {"user_id": "alice", "identity_pub_base64": identity}


async def test_register_identity_is_idempotent(client, register_user, auth_headers, b64):
    token = await register_user(client, "alice", "pw", "01000000103")
    id1 = b64(b"identity_pub_alice_32_bytes_XXXXX")
    id2 = b64(b"identity_pub_alice_rekey_32b_YY_YY")
    r1 = await client.post(
        "/identity/register",
        json={"user_id": "alice", "identity_pub_base64": id1},
        headers=auth_headers(token),
    )
    r2 = await client.post(
        "/identity/register",
        json={"user_id": "alice", "identity_pub_base64": id2},
        headers=auth_headers(token),
    )
    assert r1.status_code == 201
    assert r2.status_code == 201
    got = await client.get("/identity/alice", headers=auth_headers(token))
    assert got.json()["identity_pub_base64"] == id2


async def test_get_identity_missing_returns_404(client, register_user, auth_headers):
    token = await register_user(client, "alice", "pw", "01000000104")
    resp = await client.get("/identity/ghost", headers=auth_headers(token))
    assert resp.status_code == 404


async def test_register_identity_requires_auth(client, b64):
    identity = b64(b"identity_pub_alice_32_bytes_XXXXX")
    resp = await client.post(
        "/identity/register",
        json={"user_id": "alice", "identity_pub_base64": identity},
    )
    assert resp.status_code == 401


async def test_get_identity_requires_auth(client):
    resp = await client.get("/identity/alice")
    assert resp.status_code == 401


async def test_register_identity_rejects_other_user_id(client, register_user, auth_headers, b64):
    """자기 것만 등록할 수 있다 — body 의 user_id 가 Bearer subject 와 다르면 403.

    두 사고를 한 번에 막는다. (1) 앱이 로그인 도중 자리표시자(전화번호)를 user_id 로
    보내 전화번호 키의 쓰레기 행을 만들고, 진짜 id 로는 identity 가 없어 prekey 업로드가
    404 를 영원히 맞던 것. (2) 인증만 됐으면 남의 identity_pub 을 덮어써 그 사람의
    prekey 를 cascade wipe 시킬 수 있던 것 (2026-09-16).
    """
    token = await register_user(client, "alice", "pw", "01000000105")
    identity = b64(b"identity_pub_alice_32_bytes_XXXXX")

    # 남의 id
    resp = await client.post(
        "/identity/register",
        json={"user_id": "bob", "identity_pub_base64": identity},
        headers=auth_headers(token),
    )
    assert resp.status_code == 403, resp.text
    # 행이 만들어지지 않았다
    resp = await client.get("/identity/bob", headers=auth_headers(token))
    assert resp.status_code == 404

    # 로그인 중 자리표시자(전화번호) — 실제로 앱이 보냈던 모양
    resp = await client.post(
        "/identity/register",
        json={"user_id": "01000000105", "identity_pub_base64": identity},
        headers=auth_headers(token),
    )
    assert resp.status_code == 403, resp.text
    resp = await client.get("/identity/01000000105", headers=auth_headers(token))
    assert resp.status_code == 404

    # 자기 id 는 그대로 된다
    resp = await client.post(
        "/identity/register",
        json={"user_id": "alice", "identity_pub_base64": identity},
        headers=auth_headers(token),
    )
    assert resp.status_code == 201, resp.text


# 운영 DB 초기화 대비 (2026-11-10): 토큰은 살아 있어도 계정 행이 지워졌으면 신원 키를 받지 않는다 —
# 앱이 켜지며 지워진 계정의 키를 다시 올려 쓰레기 행을 만들지 않게.
async def test_register_identity_refuses_deleted_account(client, register_user, auth_headers, b64):
    from sqlalchemy import delete, select

    from binu_server.db import session as _db
    from binu_server.db.models import User
    from binu_server.db.normal_e2ee import NormalIdentity

    token = await register_user(client, "alice", "pw", "01000000109")
    async with _db.AsyncSessionLocal() as s:
        await s.execute(delete(User).where(User.username == "alice"))
        await s.commit()

    resp = await client.post(
        "/identity/register",
        json={"user_id": "alice", "identity_pub_base64": b64(b"identity_pub_alice_32_bytes_XXXXX")},
        headers=auth_headers(token),
    )

    assert resp.status_code == 404, resp.text
    async with _db.AsyncSessionLocal() as s:
        rows = (
            await s.execute(select(NormalIdentity).where(NormalIdentity.user_id == "alice"))
        ).all()
    assert rows == []
