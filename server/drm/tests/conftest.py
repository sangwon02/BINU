import hashlib
import shutil
from io import BytesIO

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from binu_drm.app import create_app
from binu_drm.config import Settings
from binu_drm.documents import DocumentProcessor


class LocalProcessor(DocumentProcessor):
    """Exercise real parsers in tests; deployed API always uses the isolated renderer."""

    def render(self, source, kind, page, output):
        return self.run("render", source, kind, page - 1, output)


@pytest.fixture
def settings(tmp_path):
    return Settings(
        data_dir=tmp_path / "data",
        public_url="https://drm.test",
        binu_base_url="https://binu.test",
        renderer_token="test-only-render-token-" * 3,
        max_upload=2 * 1024**2,
        soffice=shutil.which("soffice") or "soffice",
        master_key_hex="ab" * 32,
        master_fingerprint_hex=hashlib.sha256(bytes.fromhex("ab" * 32)).hexdigest(),
    )


@pytest.fixture
def auth_backend():
    # A mock of the BINU /me contract, never an authentication mode in deployed code.
    state = {
        "alice-token": "alice",
        "bob-token": "bob",
        "other-token": "other",
        "alice-new-login": "alice",
        "unavailable": False,
        "calls": [],
    }

    def respond(request):
        assert str(request.url) == "https://binu.test/me"
        state["calls"].append(request.headers.get("authorization"))
        if state["unavailable"]:
            return httpx.Response(503)
        token = request.headers.get("authorization", "").removeprefix("Bearer ")
        username = state.get(token)
        return httpx.Response(200, json={"username": username}) if username else httpx.Response(401)

    return state, httpx.MockTransport(respond)


@pytest.fixture
def client(settings, auth_backend):
    app = create_app(settings, auth_transport=auth_backend[1], processor=LocalProcessor(settings))
    with TestClient(app) as client:
        client.headers.update({"X-DRM-Request": "1", "Authorization": "Bearer alice-token"})
        yield client


@pytest.fixture
def image_bytes():
    image = Image.new("RGB", (640, 480), "white")
    ImageDraw.Draw(image).text((30, 70), "BINU protected document", fill="black", font_size=25)
    output = BytesIO()
    image.save(output, "PNG")
    return output.getvalue()


@pytest.fixture
def pdf_bytes():
    pages = [Image.new("RGB", (640, 480), color) for color in ("white", "lightblue")]
    output = BytesIO()
    pages[0].save(output, "PDF", save_all=True, append_images=pages[1:])
    return output.getvalue()
