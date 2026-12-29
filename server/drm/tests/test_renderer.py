import threading
import time

from fastapi.testclient import TestClient

from binu_drm.renderer import create_renderer


def test_private_renderer_requires_separate_auth_and_cleans(settings, image_bytes):
    with TestClient(create_renderer(settings)) as client:
        params = {"operation": "prepare", "kind": "png"}
        assert client.post("/process", params=params, content=image_bytes).status_code == 401
        client.headers["Authorization"] = "Bearer " + settings.renderer_token
        response = client.post("/process", params=params, content=image_bytes)
        assert response.status_code == 204 and response.headers["x-page-count"] == "1"
        assert not list(settings.tmp.iterdir())
        params.update(operation="render", page=1)
        assert client.post("/process", params=params, content=image_bytes).status_code == 200
        assert not list(settings.tmp.iterdir())
        assert client.post("/process", params=params, content=b"broken").status_code == 422
        assert not list(settings.tmp.iterdir())
        assert not (settings.data_dir / "master.key").exists()


def test_office_conversion_does_not_hold_page_render_slots(settings, image_bytes, monkeypatch):
    created = []
    original = threading.BoundedSemaphore

    def record(value):
        created.append(original(value))
        return created[-1]

    with monkeypatch.context() as patch:
        patch.setattr(threading, "BoundedSemaphore", record)
        app = create_renderer(settings)
    render_slots, convert_slots = created
    settings.queue_timeout, settings.convert_queue_timeout = 0, 1
    with TestClient(app) as client:
        client.headers["Authorization"] = "Bearer " + settings.renderer_token
        render = {"operation": "render", "kind": "png", "page": 1}
        # Every LibreOffice slot is busy with a long conversion.
        for _ in range(settings.convert_slots):
            assert convert_slots.acquire(blocking=False)
        assert client.post("/process", params=render, content=image_bytes).status_code == 200
        office = {"operation": "prepare", "kind": "docx"}
        started = time.monotonic()
        assert client.post("/process", params=office, content=b"docx").status_code == 429
        # Office uploads wait on their own, longer timer before giving up.
        assert time.monotonic() - started >= 0.9
        for _ in range(settings.convert_slots):
            convert_slots.release()
        for _ in range(settings.render_slots):
            assert render_slots.acquire(blocking=False)
        busy = client.post("/process", params=render, content=image_bytes)
        assert busy.status_code == 429 and busy.headers["retry-after"] == "2"
        assert not list(settings.tmp.iterdir())
