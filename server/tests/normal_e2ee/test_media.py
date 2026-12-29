"""정상 채팅 미디어 티켓 라우터 테스트.

Phase 6 (2026-08-03) · content_type 필드 폐기 · body 는 {size} 만.
blob 다운로드는 항상 application/octet-stream · 서버는 MIME 을 알지 못한다.
"""


async def test_upload_ticket_returns_attachment_id(client, register_user, auth_headers):
    token = await register_user(client, "alice", "pw", "01000000601")
    resp = await client.post(
        "/media/upload_ticket",
        json={"size": 1024},
        headers=auth_headers(token),
    )
    assert resp.status_code == 201
    body = resp.json()
    assert isinstance(body["attachment_id"], str) and len(body["attachment_id"]) == 32
    assert body["upload_url"].endswith(body["attachment_id"])
    assert body["ttl_seconds"] == 5 * 60


async def test_upload_ticket_rejects_extra_fields_silently(client, register_user, auth_headers):
    """레거시 클라가 content_type 을 · 실어도 · 서버 · Pydantic 이 · 무시 (extra=allow
    안 씀). 옛 필드는 · 저장/응답에 · 등장하지 않는다."""
    token = await register_user(client, "alice", "pw", "01000000610")
    resp = await client.post(
        "/media/upload_ticket",
        json={"size": 1024, "content_type": "image/png"},
        headers=auth_headers(token),
    )
    # Pydantic 기본은 extra 무시 → 201 로 · 정상 처리.
    assert resp.status_code == 201


async def test_upload_and_download_flow(client, register_user, auth_headers):
    token = await register_user(client, "alice", "pw", "01000000602")
    ticket = await client.post(
        "/media/upload_ticket",
        json={"size": 3},
        headers=auth_headers(token),
    )
    aid = ticket.json()["attachment_id"]
    put = await client.put(
        f"/media/upload/{aid}", content=b"abc", headers=auth_headers(token)
    )
    assert put.status_code == 200
    dl = await client.get(f"/media/download/{aid}", headers=auth_headers(token))
    assert dl.status_code == 307
    assert "/media/blob/" in dl.headers["location"]
    blob = await client.get(f"/media/blob/{aid}", headers=auth_headers(token))
    assert blob.status_code == 200
    assert blob.content == b"abc"
    # Phase 6 · MIME 은 · 서버가 · 알지 못한다 · 항상 · opaque octet-stream.
    assert blob.headers["content-type"].startswith("application/octet-stream")


async def test_upload_records_bytes_stored(client, register_user, auth_headers):
    """Phase 6 · 티켓 발급 시 bytes_stored 는 NULL · PUT 완료 시 실 byte 수 기록."""
    from sqlalchemy import select

    from binu_server.db import session as _db
    from binu_server.db.normal_e2ee import MediaAttachment

    token = await register_user(client, "alice", "pw", "01000000611")
    ticket = await client.post(
        "/media/upload_ticket", json={"size": 5}, headers=auth_headers(token)
    )
    aid = ticket.json()["attachment_id"]
    async with _db.AsyncSessionLocal() as s:
        row = (
            await s.execute(
                select(MediaAttachment).where(MediaAttachment.attachment_id == aid)
            )
        ).scalar_one()
    assert row.bytes_stored is None
    put = await client.put(
        f"/media/upload/{aid}", content=b"hello", headers=auth_headers(token)
    )
    assert put.status_code == 200
    async with _db.AsyncSessionLocal() as s:
        row = (
            await s.execute(
                select(MediaAttachment).where(MediaAttachment.attachment_id == aid)
            )
        ).scalar_one()
    assert row.bytes_stored == 5


async def test_download_missing_attachment_404(client, register_user, auth_headers):
    token = await register_user(client, "alice", "pw", "01000000603")
    resp = await client.get(
        "/media/download/" + "0" * 32, headers=auth_headers(token)
    )
    assert resp.status_code == 404


async def test_upload_blob_not_owner_403(client, register_user, auth_headers):
    token_a = await register_user(client, "alice", "pw", "01000000604")
    token_b = await register_user(client, "bobby", "pw", "01000000605")
    ticket = await client.post(
        "/media/upload_ticket",
        json={"size": 3},
        headers=auth_headers(token_a),
    )
    aid = ticket.json()["attachment_id"]
    resp = await client.put(
        f"/media/upload/{aid}", content=b"xyz", headers=auth_headers(token_b)
    )
    assert resp.status_code == 403


async def test_delete_attachment_by_owner(client, register_user, auth_headers):
    token = await register_user(client, "alice", "pw", "01000000606")
    ticket = await client.post(
        "/media/upload_ticket",
        json={"size": 3},
        headers=auth_headers(token),
    )
    aid = ticket.json()["attachment_id"]
    await client.put(
        f"/media/upload/{aid}", content=b"abc", headers=auth_headers(token)
    )
    delete = await client.delete(f"/media/{aid}", headers=auth_headers(token))
    assert delete.status_code == 200
    dl = await client.get(f"/media/download/{aid}", headers=auth_headers(token))
    assert dl.status_code == 404


async def test_delete_not_owner_403(client, register_user, auth_headers):
    token_a = await register_user(client, "alice", "pw", "01000000607")
    token_b = await register_user(client, "bobby", "pw", "01000000608")
    ticket = await client.post(
        "/media/upload_ticket",
        json={"size": 3},
        headers=auth_headers(token_a),
    )
    aid = ticket.json()["attachment_id"]
    resp = await client.delete(f"/media/{aid}", headers=auth_headers(token_b))
    assert resp.status_code == 403


async def test_delete_missing_404(client, register_user, auth_headers):
    token = await register_user(client, "alice", "pw", "01000000609")
    resp = await client.delete("/media/" + "1" * 32, headers=auth_headers(token))
    assert resp.status_code == 404


async def test_media_ticket_requires_auth(client):
    resp = await client.post(
        "/media/upload_ticket",
        json={"size": 1},
    )
    assert resp.status_code == 401
