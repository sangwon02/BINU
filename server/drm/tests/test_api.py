import asyncio
import base64
import hashlib
import json
import threading
import time
from io import BytesIO
from urllib.parse import unquote

import pytest
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from fastapi import HTTPException
from PIL import Image, UnidentifiedImageError

from binu_drm.http_utils import acquire_slot

_viewer_keys = {}


def viewer_public_key():
    key = ec.generate_private_key(ec.SECP256R1())
    pub = key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    return key, base64.urlsafe_b64encode(pub).decode().rstrip("=")


def open_page(response, viewer, page):
    envelope = response.content
    assert response.headers["content-type"] == "application/vnd.binu.drm-page"
    assert envelope[:8] == b"BINUPG01" and envelope[:2] != b"\xff\xd8"
    private = _viewer_keys[viewer["viewer_id"]]
    pub = private.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    server_pub = envelope[8:73]
    secret = private.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), server_pub))
    binding = viewer["viewer_id"].encode() + page.to_bytes(4, "big")
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=hashlib.sha256(b"binu-drm-page-v1" + binding).digest(), info=b"binu-drm-page-v1" + pub + server_pub).derive(secret)
    return AESGCM(key).decrypt(envelope[73:85], envelope[85:], b"BINUPG01" + binding)


def protect(client, content, filename="sample.png"):
    response = client.post("/v1/files", params={"filename": filename}, content=content)
    assert response.status_code == 200, response.text
    assert response.content.startswith(b"BINU\x00\x00\x00\x02")
    assert response.headers["x-drm-format"] == "binu-file-v2"
    assert response.headers["content-disposition"].startswith("attachment;")
    assert filename + ".binu" in unquote(response.headers["content-disposition"])
    return response


def launch(client, package):
    key, encoded = viewer_public_key()
    response = client.post("/v1/viewers", content=package, headers={"X-DRM-Viewer-Key": encoded})
    assert response.status_code == 200, response.text
    result = response.json()
    _viewer_keys[result["viewer_id"]] = key
    return result


@pytest.mark.parametrize("kind", ["png", "pdf"])
def test_roundtrip_no_original_or_key_api(client, image_bytes, pdf_bytes, kind):
    package = protect(
        client, image_bytes if kind == "png" else pdf_bytes, f"비밀문서.{kind}"
    )
    state = client.app.state.runtime
    assert not list(state.settings.tmp.iterdir())
    viewer = launch(client, package.content)
    assert not list(state.settings.tmp.iterdir())
    assert not {"directory", "path", "kind"} & state.viewers[viewer["viewer_id"]].keys()
    assert viewer["pages"] == (1 if kind == "png" else 2)
    assert "alice-token" not in str(viewer)
    for page in range(1, viewer["pages"] + 1):
        response = client.post(
            f"/v1/viewers/{viewer['viewer_id']}/pages/{page}", content=package.content
        )
        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "no-store"
        with pytest.raises(UnidentifiedImageError), Image.open(BytesIO(response.content)):
            pass
        with Image.open(BytesIO(open_page(response, viewer, page))) as pixels:
            assert max(pixels.size) <= 1600
        assert not list(state.settings.tmp.iterdir())
    assert client.post(f"/v1/viewers/{viewer['viewer_id']}/pages/0").status_code == 404
    assert client.post(f"/v1/viewers/{viewer['viewer_id']}/pages/999").status_code == 404
    assert client.get(f"/v1/viewers/{viewer['viewer_id']}/pages/1").status_code == 405
    for path in (
        "/",
        "/login",
        "/docs",
        "/admin",
        "/api/download/original",
        "/data/master.key",
    ):
        assert client.get(path).status_code == 404
    assert client.delete(f"/v1/viewers/{viewer['viewer_id']}").status_code == 204
    assert not state.viewers and not list(state.settings.tmp.iterdir())


@pytest.mark.parametrize("kind", ["webp", "bmp"])
def test_additional_image_formats_render_as_encrypted_jpeg(client, kind):
    output = BytesIO()
    Image.new("RGB", (24, 24), "blue").save(output, kind.upper())
    package = protect(client, output.getvalue(), f"sample.{kind}")
    viewer = launch(client, package.content)
    response = client.post(
        f"/v1/viewers/{viewer['viewer_id']}/pages/1", content=package.content
    )
    assert response.status_code == 200
    with Image.open(BytesIO(open_page(response, viewer, 1))) as page:
        assert page.format == "JPEG"


def test_large_jpeg_below_pixel_limit_can_be_protected_and_viewed(client):
    image = Image.new("RGB", (3213, 5712), "white")
    output = BytesIO()
    image.save(output, "JPEG", quality=80)
    image.close()

    package = protect(client, output.getvalue(), "large.jpg")
    viewer = launch(client, package.content)
    response = client.post(
        f"/v1/viewers/{viewer['viewer_id']}/pages/1", content=package.content
    )
    assert response.status_code == 200, response.text
    with Image.open(BytesIO(open_page(response, viewer, 1))) as page:
        assert page.format == "JPEG"
        assert max(page.size) <= 1600


def test_image_over_pixel_limit_is_rejected(client):
    image = Image.new("1", (8000, 4001), 1)
    output = BytesIO()
    image.save(output, "PNG")
    image.close()

    response = client.post("/v1/files", params={"filename": "too-large.png"}, content=output.getvalue())
    assert response.status_code == 413


def test_corrupt_jpeg_is_not_reported_as_too_large(client):
    response = client.post(
        "/v1/files", params={"filename": "damaged.jpg"}, content=b"\xff\xd8\xffbad"
    )
    assert response.status_code == 422


def test_binu_auth_and_fail_closed_outage(client, auth_backend):
    assert client.get("/v1/me").json()["username"] == "alice"
    for token in ("", "Bearer bogus", "Basic alice-token"):
        assert client.get("/v1/me", headers={"Authorization": token}).status_code == 401
    auth_backend[0]["unavailable"] = True
    assert client.get("/v1/me").status_code == 503


def test_native_pages_require_package_each_time_and_leave_no_files(
    client, pdf_bytes, monkeypatch
):
    from binu_drm import app as app_module

    package = protect(client, pdf_bytes, "two.pdf").content
    viewer = launch(client, package)
    assert viewer["page_transport"] == "native-encrypted-v1"
    state = client.app.state.runtime
    decrypt_calls = []
    original = app_module.decrypt

    def counted(*args):
        decrypt_calls.append(1)
        return original(*args)

    monkeypatch.setattr(app_module, "decrypt", counted)
    url = f"/v1/viewers/{viewer['viewer_id']}/pages/"
    assert client.post(url + "1").status_code == 422
    for page in [1, 2, 1]:
        response = client.post(url + str(page), content=package)
        assert response.status_code == 200, response.text
        assert open_page(response, viewer, page).startswith(b"\xff\xd8")
        assert not list(state.settings.tmp.iterdir())
    assert len(decrypt_calls) == 3
    for token in ["bob-token", "alice-new-login"]:
        assert (
            client.post(
                url + "1", content=package, headers={"Authorization": "Bearer " + token}
            ).status_code
            == 404
        )
    assert not list(state.settings.tmp.iterdir())


def test_page_rejects_other_or_tampered_package_and_cleans_failures(
    client, image_bytes, monkeypatch
):
    from fastapi import HTTPException

    state = client.app.state.runtime
    package = protect(client, image_bytes).content
    other = protect(client, image_bytes).content
    viewer = launch(client, package)
    url = f"/v1/viewers/{viewer['viewer_id']}/pages/1"
    for body in [
        other,
        package[:-1] + bytes([package[-1] ^ 1]),
        b"",
        b"x" * (state.settings.max_upload * 2 + 16385),
    ]:
        assert client.post(url, content=body).status_code in (422, 413)
        assert not list(state.settings.tmp.iterdir())

    def fail(*args):
        raise HTTPException(503, "renderer failed")

    monkeypatch.setattr(state.processor, "render", fail)
    assert client.post(url, content=package).status_code == 503
    assert not list(state.settings.tmp.iterdir())
    # Failed requests keep failing the same way and leave no work files behind.
    for _ in range(3):
        assert client.post(url, content=package).status_code == 503
        assert not list(state.settings.tmp.iterdir())


def test_close_during_render_discards_result_without_retaining_preview(
    client, image_bytes, monkeypatch
):
    state = client.app.state.runtime
    package = protect(client, image_bytes).content
    viewer = launch(client, package)
    original = state.processor.render

    def close_during_render(*args):
        original(*args)
        state.remove_viewer(viewer["viewer_id"])

    monkeypatch.setattr(state.processor, "render", close_during_render)
    response = client.post(
        f"/v1/viewers/{viewer['viewer_id']}/pages/1", content=package
    )
    assert response.status_code == 404
    assert not list(state.settings.tmp.iterdir())


def test_embedded_readers_without_document_database(client, image_bytes):
    bob = {"Authorization": "Bearer bob-token"}
    private = protect(client, image_bytes)
    _, public = viewer_public_key()
    assert client.post("/v1/viewers", content=private.content, headers={**bob, "X-DRM-Viewer-Key": public}).status_code == 403
    shared = client.post(
        "/v1/files?filename=shared.png",
        content=image_bytes,
        headers={"X-DRM-Readers": json.dumps(["bob"])},
    )
    assert shared.status_code == 200
    assert (
        client.post("/v1/viewers", content=shared.content, headers={**bob, "X-DRM-Viewer-Key": public}).status_code
        == 200
    )
    data = client.app.state.runtime.settings.data_dir
    assert not list(data.glob("*.sqlite3*"))
    doc = shared.headers["x-document-id"]
    assert client.get("/v1/files").status_code == 405
    assert client.get(f"/v1/files/{doc}").status_code == 404
    assert client.put(f"/v1/files/{doc}/readers/other").status_code == 404
    assert client.delete(f"/v1/files/{doc}/readers/bob").status_code == 404
    assert client.post(f"/v1/files/{doc}/revoke").status_code == 404


@pytest.mark.parametrize(
    "readers", ["not-json", "{}", "[1]", '["../bob"]', json.dumps(["bob"] * 101)]
)
def test_invalid_embedded_readers_rejected(client, image_bytes, readers):
    result = client.post(
        "/v1/files?filename=a.png",
        content=image_bytes,
        headers={"X-DRM-Readers": readers},
    )
    assert result.status_code == 422
    assert not list(client.app.state.runtime.settings.tmp.iterdir())


def test_reader_header_tampering_fails_authentication(client, image_bytes):
    import struct

    raw = protect(client, image_bytes).content
    size = struct.unpack(">I", raw[8:12])[0]
    header = json.loads(raw[12 : 12 + size])
    header["readers"] = ["bob"]
    changed = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode()
    altered = raw[:8] + struct.pack(">I", len(changed)) + changed + raw[12 + size :]
    result = client.post(
        "/v1/viewers", content=altered, headers={"Authorization": "Bearer bob-token", "X-DRM-Viewer-Key": viewer_public_key()[1]}
    )
    assert result.status_code == 422
    assert not list(client.app.state.runtime.settings.tmp.iterdir())


def test_restart_with_only_master_key_can_open_without_document_records(
    client, image_bytes, settings, auth_backend, tmp_path
):
    import dataclasses
    import struct

    from conftest import LocalProcessor
    from fastapi.testclient import TestClient

    from binu_drm.app import create_app

    package = protect(client, image_bytes)
    length = struct.unpack(">I", package.content[8:12])[0]
    header = json.loads(package.content[12 : 12 + length])
    assert "expires" not in header and "revoked" not in header
    fresh = tmp_path / "fresh"
    fresh.mkdir()
    config = dataclasses.replace(settings, data_dir=fresh)
    app = create_app(
        config, auth_transport=auth_backend[1], processor=LocalProcessor(config)
    )
    with TestClient(app) as restarted:
        result = restarted.post(
            "/v1/viewers",
            content=package.content,
            headers={"Authorization": "Bearer alice-token", "X-DRM-Request": "1", "X-DRM-Viewer-Key": viewer_public_key()[1]},
        )
        assert result.status_code == 200, result.text
    assert not list(fresh.glob("*.sqlite3*"))
    assert not list(config.tmp.iterdir())


def test_native_session_binding(client, image_bytes):
    viewer = launch(client, protect(client, image_bytes).content)
    assert "viewer_url" not in viewer and "viewer_body" not in viewer
    assert (
        client.delete(
            f"/v1/viewers/{viewer['viewer_id']}",
            headers={"Authorization": "Bearer alice-new-login"},
        ).status_code
        == 404
    )
    assert client.delete(f"/v1/viewers/{viewer['viewer_id']}").status_code == 204


@pytest.mark.parametrize("cause", ["superseded", "outage"])
def test_existing_viewer_rechecks_binu_session(
    client, image_bytes, auth_backend, cause
):
    viewer = launch(client, protect(client, image_bytes).content)
    package = protect(client, image_bytes).content
    if cause == "superseded":
        del auth_backend[0]["alice-token"]
    else:
        auth_backend[0]["unavailable"] = True
    assert client.post(f"/v1/viewers/{viewer['viewer_id']}/pages/1", content=package).status_code == (
        401 if cause == "superseded" else 503
    )
    # Authentication fails before entering the page handler; the RAM-only session
    # is swept at its normal TTL and cannot release a page meanwhile.
    assert viewer["viewer_id"] in client.app.state.runtime.viewers
    assert not list(client.app.state.runtime.settings.tmp.iterdir())


def test_access_rechecked_after_render(client, image_bytes, auth_backend, monkeypatch):
    package = protect(client, image_bytes).content
    viewer = launch(client, package)
    processor = client.app.state.runtime.processor
    original = processor.render

    def render_then_revoke(*args):
        original(*args)
        del auth_backend[0]["alice-token"]

    monkeypatch.setattr(processor, "render", render_then_revoke)
    result = client.post(f"/v1/viewers/{viewer['viewer_id']}/pages/1", content=package)
    assert result.status_code == 401
    assert not result.headers["content-type"].startswith("image/")


def test_expiry_cleanup(client, image_bytes):
    package = protect(client, image_bytes)
    viewer = launch(client, package.content)
    state = client.app.state.runtime
    state.viewers[viewer["viewer_id"]]["expires"] = time.time() - 1
    assert client.post(f"/v1/viewers/{viewer['viewer_id']}/pages/1", content=package.content).status_code == 410
    state.cleanup()
    assert not state.viewers
    # Only a RAM viewer session expires, never the document itself.
    assert launch(client, package.content)["viewer_id"]


def test_file_validation_and_oversize_cleanup(client, image_bytes):
    for name, body, expected in [
        ("bad.exe", b"x", 415),
        ("bad.pdf", image_bytes, 422),
        ("empty.png", b"", 422),
        ("bad.pptx", b"not a zip", 422),
    ]:
        assert (
            client.post(
                "/v1/files", params={"filename": name}, content=body
            ).status_code
            == expected
        )
    assert client.post("/v1/viewers", content=b"invalid DRM").status_code == 422
    assert (
        client.post(
            "/v1/files?filename=big.png", content=b"x" * (2 * 1024**2 + 1)
        ).status_code
        == 413
    )
    assert client.post("/viewer", content=b"x" * 9000).status_code == 413
    assert not list(client.app.state.runtime.settings.tmp.iterdir())


def test_tampered_package_not_rendered(client, image_bytes):
    package = bytearray(protect(client, image_bytes).content)
    package[-1] ^= 1
    assert client.post("/v1/viewers", content=bytes(package)).status_code == 422
    assert not client.app.state.runtime.viewers
    assert not list(client.app.state.runtime.settings.tmp.iterdir())


def test_capacity_and_csrf(client, image_bytes):
    state = client.app.state.runtime
    # Below the per-user cap, so alice alone fills the shared capacity.
    state.settings.max_viewers = 2
    package = protect(client, image_bytes)
    for _ in range(state.settings.max_viewers):
        launch(client, package.content)
    assert client.post("/v1/viewers", content=package.content, headers={"X-DRM-Viewer-Key": viewer_public_key()[1]}).status_code == 429
    assert not list(state.settings.tmp.iterdir())
    assert (
        client.post(
            "/v1/files?filename=a.png",
            content=image_bytes,
            headers={"X-DRM-Request": ""},
        ).status_code
        == 403
    )
    assert (
        client.get("/v1/me", headers={"Sec-Fetch-Site": "cross-site"}).status_code
        == 403
    )


def test_one_user_cannot_hold_every_viewer(client, image_bytes):
    state = client.app.state.runtime
    state.settings.max_viewers, state.settings.max_viewers_per_user = 3, 2
    package = client.post(
        "/v1/files",
        params={"filename": "shared.png"},
        content=image_bytes,
        headers={"X-DRM-Readers": json.dumps(["bob", "other"])},
    ).content
    first, second, third = (launch(client, package) for _ in range(3))
    # alice's oldest viewer gives way instead of alice getting 429.
    assert set(state.viewers) == {second["viewer_id"], third["viewer_id"]}
    url = f"/v1/viewers/{first['viewer_id']}/pages/1"
    assert client.post(url, content=package).status_code == 404

    def open_as(token):
        return client.post(
            "/v1/viewers",
            content=package,
            headers={
                "Authorization": f"Bearer {token}",
                "X-DRM-Viewer-Key": viewer_public_key()[1],
            },
        )

    assert open_as("bob-token").status_code == 200
    full = open_as("other-token")
    assert full.status_code == 429 and full.headers["retry-after"] == "5"
    assert not list(state.settings.tmp.iterdir())


def test_slot_wait_times_out_with_429():
    slots = threading.BoundedSemaphore(1)
    slots.acquire()
    with pytest.raises(HTTPException) as error:
        asyncio.run(acquire_slot(slots, 0.3, "busy"))
    assert error.value.status_code == 429
    threading.Timer(0.2, slots.release).start()
    asyncio.run(acquire_slot(slots, 5, "busy"))


def test_no_plaintext_web_viewer_routes(client, image_bytes):
    assert client.get("/viewer").status_code == 404
    assert client.head("/viewer").status_code == 404
    assert client.post("/viewer", headers={"X-DRM-Request": "1"}).status_code == 404
    assert client.post("/v1/viewer/pages/1", headers={"X-DRM-Request": "1"}).status_code == 404
    assert client.get("/static/viewer.html").status_code == 404
    assert client.get("/templates/viewer.html").status_code == 404
    assert client.get("/static/viewer.mjs").status_code == 404
    assert client.get("/static/canvas-page.mjs").status_code == 404


def test_encrypted_page_rejects_wrong_key_and_wrong_page_binding(client, image_bytes):
    package = protect(client, image_bytes).content
    viewer = launch(client, package)
    response = client.post(
        f"/v1/viewers/{viewer['viewer_id']}/pages/1", content=package
    )
    assert response.status_code == 200
    assert response.content[:8] == b"BINUPG01"
    with pytest.raises(InvalidTag):
        open_page(response, viewer, 2)
    original = _viewer_keys[viewer["viewer_id"]]
    _viewer_keys[viewer["viewer_id"]] = ec.generate_private_key(ec.SECP256R1())
    try:
        with pytest.raises(InvalidTag):
            open_page(response, viewer, 1)
    finally:
        _viewer_keys[viewer["viewer_id"]] = original
    assert client.get("/openapi.json").status_code == 200


def test_viewer_requires_p256_key(client, image_bytes):
    package = protect(client, image_bytes).content
    assert client.post("/v1/viewers", content=package).status_code == 422
    assert client.post("/v1/viewers", content=package, headers={"X-DRM-Viewer-Key": "x" * 87}).status_code == 422


def test_legacy_bdrm_rejected_even_if_renamed_binu(client, image_bytes, monkeypatch):
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    from binu_drm import crypto

    # Produce a genuine previous-format envelope under the same master/policy DB.
    with monkeypatch.context() as legacy:
        legacy.setattr(crypto, "MAGIC", b"BDRM\x00\x00\x00\x01")
        legacy.setattr(
            crypto,
            "key_for",
            lambda master, doc_id: HKDF(
                algorithm=hashes.SHA256(),
                length=32,
                salt=bytes.fromhex(doc_id),
                info=b"binu-drm-envelope-v1",
            ).derive(master),
        )
        old = client.post("/v1/files?filename=legacy.png", content=image_bytes)
        assert old.status_code == 200
        assert old.content.startswith(b"BDRM")
    # Upload API accepts raw bytes, so filenames cannot bypass the format restriction.
    assert client.post("/v1/viewers", content=old.content).status_code == 422
    assert (
        client.post("/v1/viewers", content=b"BINU" + old.content[4:]).status_code == 422
    )
    assert not client.app.state.runtime.viewers
    assert not list(client.app.state.runtime.settings.tmp.iterdir())
