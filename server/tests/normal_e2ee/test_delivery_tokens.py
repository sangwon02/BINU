"""Delivery Token 라우터 테스트."""


async def test_issue_token(client, register_user, auth_headers):
    token = await register_user(client, "bobby", "pw", "01000000501")
    resp = await client.post(
        "/delivery_tokens/issue",
        json={"for_user": "bobby"},
        headers=auth_headers(token),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["for_user"] == "bobby"
    assert isinstance(body["token"], str) and len(body["token"]) == 64


async def test_issue_for_other_user_forbidden(client, register_user, auth_headers):
    token = await register_user(client, "alice", "pw", "01000000502")
    resp = await client.post(
        "/delivery_tokens/issue",
        json={"for_user": "bobby"},
        headers=auth_headers(token),
    )
    assert resp.status_code == 403


async def test_revoke_token(client, register_user, auth_headers):
    token = await register_user(client, "bobby", "pw", "01000000503")
    issue = await client.post(
        "/delivery_tokens/issue",
        json={"for_user": "bobby"},
        headers=auth_headers(token),
    )
    tok = issue.json()["token"]
    resp = await client.post(
        "/delivery_tokens/revoke",
        json={"token": tok},
        headers=auth_headers(token),
    )
    assert resp.status_code == 200


async def test_revoke_missing_token_404(client, register_user, auth_headers):
    token = await register_user(client, "bobby", "pw", "01000000504")
    resp = await client.post(
        "/delivery_tokens/revoke",
        json={"token": "aa" * 32},
        headers=auth_headers(token),
    )
    assert resp.status_code == 404


async def test_revoke_not_owner_403(client, register_user, auth_headers):
    tok_b = await register_user(client, "bobby", "pw", "01000000505")
    tok_a = await register_user(client, "alice", "pw", "01000000506")
    issue = await client.post(
        "/delivery_tokens/issue",
        json={"for_user": "bobby"},
        headers=auth_headers(tok_b),
    )
    tok = issue.json()["token"]
    resp = await client.post(
        "/delivery_tokens/revoke",
        json={"token": tok},
        headers=auth_headers(tok_a),
    )
    assert resp.status_code == 403


async def test_revoked_token_blocks_send(client, register_user, auth_headers, b64):
    tok_b = await register_user(client, "bobby", "pw", "01000000507")
    tok_a = await register_user(client, "alice", "pw", "01000000508")
    issue = await client.post(
        "/delivery_tokens/issue",
        json={"for_user": "bobby"},
        headers=auth_headers(tok_b),
    )
    tok = issue.json()["token"]
    await client.post(
        "/delivery_tokens/revoke",
        json={"token": tok},
        headers=auth_headers(tok_b),
    )
    resp = await client.post(
        "/messages/send",
        json={
            "recipient_id": "bobby",
            "envelope_base64": b64(b"x"),
            "delivery_token": tok,
        },
        headers=auth_headers(tok_a),
    )
    assert resp.status_code == 403


async def test_issue_requires_auth(client):
    resp = await client.post("/delivery_tokens/issue", json={"for_user": "bobby"})
    assert resp.status_code == 401


async def test_revoke_requires_auth(client):
    resp = await client.post(
        "/delivery_tokens/revoke", json={"token": "aa" * 32}
    )
    assert resp.status_code == 401
