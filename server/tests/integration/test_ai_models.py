"""HTTP-level tests for the on-device AI model file path (라임이 GGUF).

  - ``POST /ai/models``                    올리기 예약 (허용된 계정만)
  - ``PUT  /ai/models/{id}/content?offset=`` 로컬 중계 올리기 (조각으로 이어 붙이기 — nginx 210MB 제한)
  - ``POST /ai/models/{id}/complete``      크기 · md5 확인 → ready
  - ``GET  /ai/model?id=…``                앱이 받을 주소 (로그인 사용자)
  - ``GET  /ai/models/{id}/content``       로컬 중계 받기 (Range → 이어받기)

S3 경로는 가짜 저장소(presign · head_etag)로 확인한다.
"""

import hashlib

import pytest

import binu_server.services.ai_models as ai_models_service

MODEL = b"GGUF" + bytes(range(256)) * 40  # 10,244 bytes
MD5 = hashlib.md5(MODEL).hexdigest()  # noqa: S324
MODEL_ID = "qwen3.5-0.8b-q8_0"


@pytest.fixture(autouse=True)
def _env(tmp_path, monkeypatch):
    monkeypatch.setenv("BINU_MEDIA_BACKEND", "local")
    monkeypatch.setenv("BINU_MEDIA_ROOT", str(tmp_path / "media"))
    monkeypatch.setenv("BINU_AI_MODEL_UPLOADERS", "alice")


async def _verify_phone(client, phone):
    req = await client.post("/auth/sms/request", json={"phone": phone})
    await client.post("/auth/sms/verify", json={"phone": phone, "code": req.json()["dev_code"]})


async def _account(client, username, phone):
    await _verify_phone(client, phone)
    await client.post(
        "/register",
        json={"username": username, "password": "Test1234!", "nickname": username, "phone": phone},
    )
    start = await client.post("/login", json={"username": username, "password": "Test1234!"})
    ticket = start.json()["ticket"]
    req = await client.post("/login/sms/request", json={"ticket": ticket})
    done = await client.post(
        "/login/verify", json={"ticket": ticket, "code": req.json()["dev_code"]}
    )
    return {"Authorization": f"Bearer {done.json()['access_token']}"}


async def _reserve(client, auth, body=MODEL, md5=MD5, model_id=MODEL_ID):
    return await client.post(
        "/ai/models", json={"id": model_id, "size_bytes": len(body), "md5": md5}, headers=auth
    )


async def _put(client, auth, body=MODEL, model_id=MODEL_ID, offset=0):
    return await client.put(
        f"/ai/models/{model_id}/content?offset={offset}",
        content=body,
        headers={**auth, "Content-Type": "application/octet-stream"},
    )


async def test_local_upload_then_app_downloads_with_resume(client):
    alice = await _account(client, "alice", "01000000001")
    bobby = await _account(client, "bobby", "01000000002")

    # 아직 없다.
    assert (await client.get(f"/ai/model?id={MODEL_ID}", headers=bobby)).status_code == 404

    reserved = await _reserve(client, alice)
    assert reserved.status_code == 201, reserved.text
    upload = reserved.json()["upload"]
    assert upload["url"] == f"/ai/models/{MODEL_ID}/content"
    assert upload["requires_auth"] is True

    # 두 조각으로 이어 올린다. 어긋난 자리면 409 와 지금까지 받은 크기.
    half = len(MODEL) // 2
    first = await _put(client, alice, body=MODEL[:half])
    assert first.status_code == 200 and first.json()["received"] == half
    wrong = await _put(client, alice, body=MODEL[half:], offset=0)
    assert wrong.status_code == 409
    assert wrong.json()["detail"]["received"] == half
    rest = await _put(client, alice, body=MODEL[half:], offset=half)
    assert rest.status_code == 200 and rest.json()["received"] == len(MODEL)
    # 확정 전에는 앱에 내주지 않는다.
    assert (await client.get(f"/ai/model?id={MODEL_ID}", headers=bobby)).status_code == 404
    done = await client.post(f"/ai/models/{MODEL_ID}/complete", headers=alice)
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "ready"

    manifest = (await client.get(f"/ai/model?id={MODEL_ID}", headers=bobby)).json()
    assert manifest == {
        "id": MODEL_ID,
        "bytes": len(MODEL),
        "md5": MD5,
        "url": f"/ai/models/{MODEL_ID}/content",
        "requires_auth": True,
        "expires_in": ai_models_service.DOWNLOAD_URL_TTL_SEC,
    }

    full = await client.get(manifest["url"], headers=bobby)
    assert full.status_code == 200
    assert full.content == MODEL
    assert full.headers["accept-ranges"] == "bytes"
    # nginx 가 0.8GB 응답을 디스크에 쌓지 않게.
    assert full.headers["x-accel-buffering"] == "no"

    part = await client.get(manifest["url"], headers={**bobby, "Range": "bytes=4000-"})
    assert part.status_code == 206
    assert part.content == MODEL[4000:]
    assert part.headers["content-range"] == f"bytes 4000-{len(MODEL) - 1}/{len(MODEL)}"

    assert (
        await client.get(manifest["url"], headers={**bobby, "Range": f"bytes={len(MODEL)}-"})
    ).status_code == 416

    # 같은 파일을 다시 예약하면 올릴 것이 없다. 확정도 멱등.
    again = (await _reserve(client, alice)).json()
    assert again["status"] == "ready" and again["upload"] is None
    assert (await client.post(f"/ai/models/{MODEL_ID}/complete", headers=alice)).status_code == 200


def test_default_uploader_is_the_model_upload_account(monkeypatch):
    monkeypatch.delenv("BINU_AI_MODEL_UPLOADERS", raising=False)
    assert ai_models_service.ai_model_uploaders() == frozenset(
        {"lime_model_uploader", "uq2vrdxw5vh8v"}
    )
    monkeypatch.setenv("BINU_AI_MODEL_UPLOADERS", " a , b ,")
    assert ai_models_service.ai_model_uploaders() == frozenset({"a", "b"})


async def test_only_allowed_accounts_upload_and_login_is_required(client):
    bobby = await _account(client, "bobby", "01000000002")
    assert (await _reserve(client, bobby)).status_code == 403
    assert (await client.get(f"/ai/model?id={MODEL_ID}")).status_code == 401
    # id 는 좁은 모양만 — 경로로 빠져나가지 못한다.
    assert (await client.get("/ai/model?id=../etc", headers=bobby)).status_code == 422


async def test_md5_or_size_mismatch_is_not_published(client):
    alice = await _account(client, "alice", "01000000001")
    await _reserve(client, alice, md5="0" * 32)
    await _put(client, alice)
    bad = await client.post(f"/ai/models/{MODEL_ID}/complete", headers=alice)
    assert bad.status_code == 422
    assert (await client.get(f"/ai/model?id={MODEL_ID}", headers=alice)).status_code == 404

    other = "other-model"
    await _reserve(client, alice, model_id=other)
    too_big = await _put(client, alice, body=MODEL + b"x", model_id=other)
    assert too_big.status_code == 413


async def test_s3_backend_uses_presigned_urls_and_checks_etag(client, monkeypatch):
    class FakeS3:
        objects: dict[str, tuple[int, str]] = {}

        async def presign_put(self, media_id, *, expires_in):
            return f"https://s3.example/ai-models/{media_id}?put", {
                "Content-Type": "application/octet-stream"
            }

        async def presign_get(self, media_id, *, expires_in):
            return f"https://s3.example/ai-models/{media_id}?get"

        async def head_etag(self, media_id):
            return self.objects.get(media_id)

    fake = FakeS3()
    monkeypatch.setattr(ai_models_service, "get_ai_model_storage", lambda: fake)
    alice = await _account(client, "alice", "01000000001")

    upload = (await _reserve(client, alice)).json()["upload"]
    assert upload == {
        "method": "PUT",
        "url": f"https://s3.example/ai-models/{MD5}?put",
        "headers": {"Content-Type": "application/octet-stream"},
        "requires_auth": False,
    }
    # 아직 안 올라갔다.
    assert (await client.post(f"/ai/models/{MODEL_ID}/complete", headers=alice)).status_code == 409
    # 다른 내용(ETag 가 다른 md5)이면 거부.
    fake.objects[MD5] = (len(MODEL), "f" * 32)
    assert (await client.post(f"/ai/models/{MODEL_ID}/complete", headers=alice)).status_code == 422
    fake.objects[MD5] = (len(MODEL), MD5)
    assert (await client.post(f"/ai/models/{MODEL_ID}/complete", headers=alice)).status_code == 200

    manifest = (await client.get(f"/ai/model?id={MODEL_ID}", headers=alice)).json()
    assert manifest["url"] == f"https://s3.example/ai-models/{MD5}?get"
    assert manifest["requires_auth"] is False
