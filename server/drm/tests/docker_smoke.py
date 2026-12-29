"""Run from server/: docker compose exec -T drm-api python - < drm/tests/docker_smoke.py

TestClient is an in-process test app with a fake /me transport, NOT the running API.
The actual Docker renderer service and real Linux PDF/image parsers are exercised.
No real credentials or permanent policies are created.
"""

import base64
import hashlib
import os
import tempfile
from io import BytesIO
from pathlib import Path
from urllib.parse import unquote

import httpx
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from fastapi.testclient import TestClient
from PIL import Image

from binu_drm.app import create_app
from binu_drm.config import Settings


def main():
    with tempfile.TemporaryDirectory(
        prefix="binu-smoke-", dir="/data/tmp"
    ) as directory:
        config = Settings(data_dir=Path(directory))
        config.binu_base_url = "https://binu-test.invalid"
        calls = []

        def auth(request):
            calls.append(request.url.path)
            if request.headers.get("authorization") == "Bearer smoke-owner":
                return httpx.Response(200, json={"username": "smoke_owner"})
            return httpx.Response(401)

        image = Image.new("RGB", (640, 480), "white")
        inputs = []
        for kind in ("PNG", "PDF"):
            stream = BytesIO()
            image.save(stream, kind)
            inputs.append(("sample." + kind.lower(), stream.getvalue()))
        # Optional synthetic Office samples staged by the host; never user documents.
        for kind in ("doc", "docx", "odt", "rtf", "ppt", "pptx", "pps", "ppsx", "odp", "xls", "xlsx", "ods"):
            fixture = Path(os.getenv("DRM_SMOKE_FIXTURE_DIR", "/tmp")) / (
                "binu-smoke." + kind
            )
            if fixture.is_file():
                inputs.append((fixture.name, fixture.read_bytes()))
        with TestClient(
            create_app(config, auth_transport=httpx.MockTransport(auth))
        ) as client:
            assert not (config.data_dir / "master.key").exists()
            assert not (config.data_dir / "master.fingerprint").exists()
            client.headers.update(
                {"Authorization": "Bearer smoke-owner", "X-DRM-Request": "1"}
            )
            assert client.get("/viewer").status_code == 404
            assert client.get("/static/viewer.html").status_code == 404
            for filename, content in inputs:
                encrypted = client.post(
                    "/v1/files", params={"filename": filename}, content=content
                )
                assert encrypted.status_code == 200, encrypted.text
                assert encrypted.content.startswith(b"BINU\x00\x00\x00\x02")
                assert filename + ".binu" in unquote(
                    encrypted.headers["content-disposition"]
                )
                assert not list(config.tmp.iterdir())
                private = ec.generate_private_key(ec.SECP256R1())
                public = private.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
                encoded = base64.urlsafe_b64encode(public).decode().rstrip("=")
                opened = client.post("/v1/viewers", content=encrypted.content, headers={"X-DRM-Viewer-Key": encoded})
                assert opened.status_code == 200, opened.text
                viewer = opened.json()
                assert not list(config.tmp.iterdir())
                page = client.post(
                    f"/v1/viewers/{viewer['viewer_id']}/pages/1", content=encrypted.content
                )
                assert page.status_code == 200, page.text
                assert page.headers["content-type"] == "application/vnd.binu.drm-page"
                assert page.content.startswith(b"BINUPG01")
                assert not list(config.tmp.iterdir())
                server_pub = page.content[8:73]
                binding = viewer["viewer_id"].encode() + (1).to_bytes(4, "big")
                shared = private.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), server_pub))
                key = HKDF(algorithm=hashes.SHA256(), length=32, salt=hashlib.sha256(b"binu-drm-page-v1" + binding).digest(), info=b"binu-drm-page-v1" + public + server_pub).derive(shared)
                jpeg = AESGCM(key).decrypt(page.content[73:85], page.content[85:], b"BINUPG01" + binding)
                with Image.open(BytesIO(jpeg)) as rendered:
                    assert rendered.format == "JPEG"
                assert (
                    client.delete(f"/v1/viewers/{viewer['viewer_id']}").status_code
                    == 204
                )
                assert client.post(f"/v1/viewers/{viewer['viewer_id']}/pages/1", content=encrypted.content).status_code == 404
                assert not list(config.tmp.iterdir())
                assert not list(config.data_dir.glob("*.sqlite3*"))
                print(
                    filename
                    + ": stateless encrypt → isolated renderer → viewer → close → cleanup PASS"
                )
        assert calls and set(calls) == {"/me"}
    print("Docker smoke PASS; no real account credentials or persistent policies used")


if __name__ == "__main__":
    main()
