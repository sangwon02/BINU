"""HTTP-level tests for the large-media presigned-upload path (비밀채팅 대용량 동영상).

Flow under test (local backend — presign 대신 서버 중계 ``/content`` 라우트):
  - ``POST /media/uploads``                     예약 → media_id + 업로드 목적지
  - ``PUT  /media/uploads/{id}/content``        암호문 바디 업로드 (로컬 중계)
  - ``POST /media/uploads/{id}/complete``       크기 일치 검증 → ready
  - ``GET  /media/uploads/{id}/download-url``   room 멤버만
  - ``GET  /media/uploads/{id}/content``        바이트 라운드트립

서버는 blob 을 불투명 암호문으로만 다루므로 테스트 바디는 임의 바이트면 충분하다.
Storage 는 ``BINU_MEDIA_ROOT`` 로 per-test 임시 디렉터리를 가리킨다(대용량 경로는
그 아래 ``large/`` 를 쓴다 — 일반 미디어와 프리픽스 분리).
"""

import secrets

import pytest

from binu_server.db import models
from binu_server.services.media_uploads import LARGE_MEDIA_MAX_BYTES


def _make_group_id() -> str:
    """Signal Groups V2 정합 · 256-bit hex · 서버 형식 검증만 목적."""
    return f"g_{secrets.token_hex(32)}"

CIPHERTEXT = b"\x93encrypted-chunk" * 64  # 1,024 bytes of opaque "ciphertext"


@pytest.fixture(autouse=True)
def _media_root(tmp_path, monkeypatch):
    monkeypatch.setenv("BINU_MEDIA_BACKEND", "local")
    monkeypatch.setenv("BINU_MEDIA_ROOT", str(tmp_path / "media"))


# --------------------------------------------------------------------------- #
# Helpers (mirrors tests/integration/test_media.py)
# --------------------------------------------------------------------------- #


async def _verify_phone(client, phone):
    req = await client.post("/auth/sms/request", json={"phone": phone})
    code = req.json()["dev_code"]
    await client.post("/auth/sms/verify", json={"phone": phone, "code": code})


async def _register(client, username, phone):
    await _verify_phone(client, phone)
    await client.post(
        "/register",
        json={"username": username, "password": "Test1234!", "nickname": username, "phone": phone},
    )


async def _login(client, username):
    """로그인 3-콜 — /login 은 티켓만 주고, 전화번호 인증을 마쳐야 토큰이 나온다."""
    start = await client.post("/login", json={"username": username, "password": "Test1234!"})
    assert start.status_code == 200, start.text
    ticket = start.json()["ticket"]
    req = await client.post("/login/sms/request", json={"ticket": ticket})
    assert req.status_code == 200, req.text
    done = await client.post(
        "/login/verify", json={"ticket": ticket, "code": req.json()["dev_code"]}
    )
    assert done.status_code == 200, done.text
    return done.json()["access_token"]


def _bearer(token):
    return {"Authorization": f"Bearer {token}"}


async def _setup_room(client):
    """Register A and B · open a group room · return (room_id, tok_a, tok_b).

    P2-CD Step 1 이후 · 1:1 (`POST /conversations/direct`) 는 410. 미디어 업로드
    프로토콜은 방 멤버십만 확인하므로 그룹 방으로 대체한다.
    """
    await _register(client, "alice", "01000000001")
    await _register(client, "bobby", "01000000002")
    tok_a = await _login(client, "alice")
    tok_b = await _login(client, "bobby")
    # 단톡 직접 초대는 서로 추가한 친구만 된다 (2026-10-27).
    async with client.session_factory() as s:
        s.add_all(
            [
                models.Follow(follower_username="alice", followee_username="bobby"),
                models.Follow(follower_username="bobby", followee_username="alice"),
            ]
        )
        await s.commit()
    resp = await client.post(
        "/conversations/group",
        json={"id": _make_group_id(), "title": "media-test", "member_usernames": ["bobby"]},
        headers=_bearer(tok_a),
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["conversation_id"], tok_a, tok_b


async def _create_upload(client, token, room_id, file_size):
    return await client.post(
        "/media/uploads",
        json={"conversation_id": room_id, "file_size": file_size},
        headers=_bearer(token),
    )


async def _put_content(client, token, media_id, body):
    return await client.put(
        f"/media/uploads/{media_id}/content",
        content=body,
        headers={**_bearer(token), "Content-Type": "application/octet-stream"},
    )


async def _uploaded_media_id(client, token, room_id, body=CIPHERTEXT):
    """예약 → 업로드 → complete 까지 끝난 ready 상태의 media_id."""
    media_id = (await _create_upload(client, token, room_id, len(body))).json()["media_id"]
    assert (await _put_content(client, token, media_id, body)).status_code == 200
    resp = await client.post(f"/media/uploads/{media_id}/complete", headers=_bearer(token))
    assert resp.status_code == 200, resp.text
    return media_id


# --------------------------------------------------------------------------- #
# Route surface
# --------------------------------------------------------------------------- #


def test_app_exposes_media_upload_routes():
    from binu_server import app

    paths = {getattr(r, "path", None) for r in app.routes}
    assert "/media/uploads" in paths
    assert "/media/uploads/{media_id}/content" in paths
    assert "/media/uploads/{media_id}/complete" in paths
    assert "/media/uploads/{media_id}/download-url" in paths


# --------------------------------------------------------------------------- #
# Create (reserve)
# --------------------------------------------------------------------------- #


async def test_create_requires_auth(client):
    resp = await client.post("/media/uploads", json={"conversation_id": "r", "file_size": 1})
    assert resp.status_code == 401


async def test_create_returns_local_relay_destination(client):
    room_id, tok_a, _ = await _setup_room(client)
    resp = await _create_upload(client, tok_a, room_id, len(CIPHERTEXT))
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["upload"]["url"] == f"/media/uploads/{body['media_id']}/content"
    assert body["upload"]["requires_auth"] is True
    assert body["expires_in"] > 0


async def test_create_rejects_non_member(client):
    room_id, _, _ = await _setup_room(client)
    await _register(client, "carol", "01000000003")
    tok_c = await _login(client, "carol")
    resp = await _create_upload(client, tok_c, room_id, len(CIPHERTEXT))
    assert resp.status_code == 403


async def test_create_rejects_oversize_and_nonpositive(client):
    room_id, tok_a, _ = await _setup_room(client)
    over = LARGE_MEDIA_MAX_BYTES + 1
    assert (await _create_upload(client, tok_a, room_id, over)).status_code == 413
    assert (await _create_upload(client, tok_a, room_id, 0)).status_code == 400


async def test_create_accepts_the_five_gib_ceiling(client):
    """암호문 5GiB 정확히는 통과해야 한다 — 이게 5GB 동영상이 실제로 지나는 값이다.

    ⚠️ 이 상한은 임의로 올릴 수 없다. presign 은 **단일 PUT** 하나만 발급하는데
    단일 PUT 객체 상한이 정확히 5GiB 다. 더 키우려면 멀티파트 업로드로 바꿔야 한다.
    숫자만 올리면 여기가 아니라 사용자의 업로드 마지막 순간이 깨진다.
    """
    room_id, tok_a, _ = await _setup_room(client)
    assert LARGE_MEDIA_MAX_BYTES == 5 * 1024**3
    resp = await _create_upload(client, tok_a, room_id, LARGE_MEDIA_MAX_BYTES)
    assert resp.status_code == 201, resp.text
    # declared_size 는 BigInteger 여야 한다 — Integer 였다면 2^31-1 에서 터진다.
    assert resp.json()["media_id"]


# --------------------------------------------------------------------------- #
# Upload content + complete
# --------------------------------------------------------------------------- #


async def test_full_roundtrip_bytes_survive(client):
    room_id, tok_a, tok_b = await _setup_room(client)
    media_id = await _uploaded_media_id(client, tok_a, room_id)

    url_resp = await client.get(f"/media/uploads/{media_id}/download-url", headers=_bearer(tok_b))
    assert url_resp.status_code == 200, url_resp.text
    body = url_resp.json()
    assert body["download_url"] == f"/media/uploads/{media_id}/content"
    assert body["requires_auth"] is True
    assert body["file_size"] == len(CIPHERTEXT)

    dl = await client.get(body["download_url"], headers=_bearer(tok_b))
    assert dl.status_code == 200
    assert dl.content == CIPHERTEXT
    assert dl.headers["content-type"].startswith("application/octet-stream")


async def test_content_put_rejects_non_owner(client):
    room_id, tok_a, tok_b = await _setup_room(client)
    media_id = (await _create_upload(client, tok_a, room_id, len(CIPHERTEXT))).json()["media_id"]
    resp = await _put_content(client, tok_b, media_id, CIPHERTEXT)
    assert resp.status_code == 403


async def test_content_put_rejects_body_over_declared(client):
    room_id, tok_a, _ = await _setup_room(client)
    media_id = (await _create_upload(client, tok_a, room_id, 10)).json()["media_id"]
    resp = await _put_content(client, tok_a, media_id, b"x" * 11)
    assert resp.status_code == 413


async def test_complete_before_upload_is_409(client):
    room_id, tok_a, _ = await _setup_room(client)
    media_id = (await _create_upload(client, tok_a, room_id, len(CIPHERTEXT))).json()["media_id"]
    resp = await client.post(f"/media/uploads/{media_id}/complete", headers=_bearer(tok_a))
    assert resp.status_code == 409


async def test_complete_rejects_size_mismatch_and_drops_blob(client):
    room_id, tok_a, _ = await _setup_room(client)
    media_id = (await _create_upload(client, tok_a, room_id, len(CIPHERTEXT))).json()["media_id"]
    # 선언보다 짧은 바디 → complete 시 409 + blob 폐기(재-complete 도 409 유지).
    assert (await _put_content(client, tok_a, media_id, CIPHERTEXT[:10])).status_code == 200
    resp = await client.post(f"/media/uploads/{media_id}/complete", headers=_bearer(tok_a))
    assert resp.status_code == 409
    resp = await client.post(f"/media/uploads/{media_id}/complete", headers=_bearer(tok_a))
    assert resp.status_code == 409


async def test_complete_is_idempotent(client):
    room_id, tok_a, _ = await _setup_room(client)
    media_id = await _uploaded_media_id(client, tok_a, room_id)
    resp = await client.post(f"/media/uploads/{media_id}/complete", headers=_bearer(tok_a))
    assert resp.status_code == 200
    assert resp.json()["status"] == "ready"


# --------------------------------------------------------------------------- #
# Download authorization
# --------------------------------------------------------------------------- #


async def test_download_url_requires_room_membership(client):
    room_id, tok_a, _ = await _setup_room(client)
    media_id = await _uploaded_media_id(client, tok_a, room_id)
    await _register(client, "carol", "01000000003")
    tok_c = await _login(client, "carol")
    resp = await client.get(f"/media/uploads/{media_id}/download-url", headers=_bearer(tok_c))
    assert resp.status_code == 403
    resp = await client.get(f"/media/uploads/{media_id}/content", headers=_bearer(tok_c))
    assert resp.status_code == 403


async def test_download_url_404_before_complete(client):
    room_id, tok_a, _ = await _setup_room(client)
    media_id = (await _create_upload(client, tok_a, room_id, len(CIPHERTEXT))).json()["media_id"]
    await _put_content(client, tok_a, media_id, CIPHERTEXT)
    resp = await client.get(f"/media/uploads/{media_id}/download-url", headers=_bearer(tok_a))
    assert resp.status_code == 404


async def test_download_url_404_for_unknown_id(client):
    _, tok_a, _ = await _setup_room(client)
    resp = await client.get(
        "/media/uploads/00000000000000000000000000000000/download-url",
        headers=_bearer(tok_a),
    )
    assert resp.status_code == 404


# --------------------------------------------------------------------------- #
# Peer axis (P2-CD 이후 1:1 · 서버 방 없음 · conversation_id = 상대 username)
# --------------------------------------------------------------------------- #


async def _setup_friends(client):
    """dave ↔ erin 상호 친구 · return (tok_d, tok_e)."""
    await _register(client, "dave", "01000000011")
    await _register(client, "erin", "01000000012")
    tok_d = await _login(client, "dave")
    tok_e = await _login(client, "erin")
    resp = await client.post(
        "/friends/requests",
        json={"target_username": "erin"},
        headers=_bearer(tok_d),
    )
    assert resp.status_code == 200, resp.text
    resp = await client.post(
        "/friends/requests/follow-dave-erin/accept",
        headers=_bearer(tok_e),
    )
    assert resp.status_code == 200, resp.text
    return tok_d, tok_e


async def test_peer_axis_upload_and_peer_download(client):
    """친구 1:1 · conversation_id = 상대 username · 업로드 성공 · 상대만 다운로드."""
    tok_d, tok_e = await _setup_friends(client)
    media_id = await _uploaded_media_id(client, tok_d, "erin")

    # 수신자(erin) — row.room_id 가 자기 username 이라 다운로드 허용.
    resp = await client.get(f"/media/uploads/{media_id}/download-url", headers=_bearer(tok_e))
    assert resp.status_code == 200, resp.text
    resp = await client.get(f"/media/uploads/{media_id}/content", headers=_bearer(tok_e))
    assert resp.status_code == 200
    assert resp.content == CIPHERTEXT

    # 업로더 본인(dave) 도 허용 (재다운로드 · 자기 캐시 복구).
    resp = await client.get(f"/media/uploads/{media_id}/download-url", headers=_bearer(tok_d))
    assert resp.status_code == 200


async def test_peer_axis_upload_follows_the_normal_message_rule(client):
    """peer 축은 일반 1:1 을 보낼 수 있을 때만 (2026-10-27 · `can_send_normal`).

    예전에는 친구(양방향 follow)만이었다 — 글은 가는데 동영상만 403 이었다. 이제 공개 계정에는
    된다. 비공개 계정에게 승인받지 않은 사람 · 차단한 쌍 · 없는 이름 · 나 자신은 여전히 403.
    """
    await _register(client, "frank", "01000000013")
    await _register(client, "grace", "01000000014")
    tok_f = await _login(client, "frank")
    tok_g = await _login(client, "grace")

    # 공개 계정 grace — 아무 관계가 없어도 된다(메시지와 같은 규칙).
    resp = await _create_upload(client, tok_f, "grace", 128)
    assert resp.status_code == 201, resp.text

    # grace 가 비공개가 되면 승인(grace → frank 추가) 전에는 403.
    resp = await client.patch("/me/privacy", json={"is_private": True}, headers=_bearer(tok_g))
    assert resp.status_code == 200, resp.text
    resp = await _create_upload(client, tok_f, "grace", 128)
    assert resp.status_code == 403
    assert resp.json()["detail"] == "Peer relation not established"
    async with client.session_factory() as s:
        s.add(models.Follow(follower_username="grace", followee_username="frank"))
        await s.commit()
    resp = await _create_upload(client, tok_f, "grace", 128)
    assert resp.status_code == 201, resp.text

    # 존재하지 않는 대상 이름도 403 (방도 아니고 사용자도 아님).
    resp = await _create_upload(client, tok_f, "no_such_user_xyz", 128)
    assert resp.status_code == 403
    # 나 자신 앞으로도 예전처럼 403.
    resp = await _create_upload(client, tok_f, "frank", 128)
    assert resp.status_code == 403


@pytest.mark.parametrize("blocker", ["frank", "grace"])
async def test_peer_axis_upload_is_403_for_a_blocked_pair(client, blocker):
    """어느 쪽이 막았든 403 — 친구였어도(차단이 Follow 를 지운다)."""
    await _register(client, "frank", "01000000016")
    await _register(client, "grace", "01000000017")
    tok_f = await _login(client, "frank")
    tok_g = await _login(client, "grace")
    blocked = "grace" if blocker == "frank" else "frank"
    resp = await client.post(
        "/blocks",
        json={"target_username": blocked},
        headers=_bearer(tok_f if blocker == "frank" else tok_g),
    )
    assert resp.status_code == 200, resp.text

    resp = await _create_upload(client, tok_f, "grace", 128)
    assert resp.status_code == 403


async def test_peer_axis_third_party_cannot_download(client):
    """제3자는 peer 축 blob 에 접근 불가."""
    tok_d, _tok_e = await _setup_friends(client)
    media_id = await _uploaded_media_id(client, tok_d, "erin")
    await _register(client, "henry", "01000000015")
    tok_h = await _login(client, "henry")
    resp = await client.get(f"/media/uploads/{media_id}/download-url", headers=_bearer(tok_h))
    assert resp.status_code == 403
    resp = await client.get(f"/media/uploads/{media_id}/content", headers=_bearer(tok_h))
    assert resp.status_code == 403
