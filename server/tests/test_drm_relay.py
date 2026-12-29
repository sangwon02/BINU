"""Relay contracts without a real database, network, token or original file on disk."""

import asyncio
import threading
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI, HTTPException

from binu_server.api.routers import drm


@pytest.fixture
def relay_setup(monkeypatch):
    app = FastAPI()
    app.include_router(drm.router)
    auth = AsyncMock(return_value="alice")
    monkeypatch.setattr(drm, "get_current_username", auth)
    monkeypatch.setenv("BINU_DRM_BASE_URL", "http://127.0.0.1:18080")
    requests = []
    options = []
    response = {
        "status": 200,
        "content": b"encrypted",
        "headers": {
            "x-document-id": "a" * 32,
            "x-drm-format": "binu-file-v2",
            "set-cookie": "must-not-leak=1",
            "content-type": "application/vnd.binu.drm",
        },
    }

    def upstream(request):
        requests.append(request)
        return httpx.Response(
            response["status"], content=response["content"], headers=response["headers"]
        )

    client_type = httpx.AsyncClient

    def factory(**kwargs):
        options.append(kwargs)
        return client_type(transport=httpx.MockTransport(upstream), **kwargs)

    client = client_type(
        transport=httpx.ASGITransport(app=app), base_url="http://binu.test"
    )
    monkeypatch.setattr(drm.httpx, "AsyncClient", factory)
    return client, auth, requests, options, response


async def test_protect_forwards_only_expected_contract(relay_setup):
    client, auth, requests, options, _ = relay_setup
    async with client:
        result = await client.post(
            "/drm/files",
            params={"filename": "한글.pdf"},
            content=b"original",
            headers={
                "Authorization": "Bearer test",
                "Cookie": "private=1",
                "X-DRM-Readers": '["bob"]',
            },
        )
    assert result.status_code == 200
    assert result.content == b"encrypted"
    assert result.headers["cache-control"] == "no-store"
    assert result.headers["x-document-id"] == "a" * 32
    assert "set-cookie" not in result.headers
    auth.assert_awaited_once_with("Bearer test")
    request = requests[0]
    assert request.url.host == "127.0.0.1"
    assert request.url.path == "/v1/files"
    assert request.url.params["filename"] == "한글.pdf"
    assert request.content == b"original"
    assert request.headers["content-length"] == "8"
    assert "transfer-encoding" not in request.headers
    assert request.headers["authorization"] == "Bearer test"
    assert request.headers["x-drm-request"] == "1"
    assert request.headers["x-drm-readers"] == '["bob"]'
    assert "cookie" not in request.headers
    assert options[0]["trust_env"] is False
    assert options[0]["follow_redirects"] is False


async def test_auth_rejected_before_body_read(relay_setup):
    client, auth, requests, _, _ = relay_setup
    auth.side_effect = HTTPException(401, "No session")

    async def body():
        raise AssertionError("unauthenticated body consumed")
        yield b"never"

    async with client:
        result = await client.post("/drm/files?filename=a.pdf", content=body())
    assert result.status_code == 401
    assert not requests


@pytest.mark.parametrize("size,status", [(0, 422), (4, 413)])
async def test_upload_limit(relay_setup, monkeypatch, size, status):
    client, _, requests, _, _ = relay_setup
    monkeypatch.setattr(drm, "MAX_ORIGINAL", 3)
    async with client:
        result = await client.post("/drm/files?filename=a.pdf", content=b"x" * size)
    assert result.status_code == status
    assert not requests


@pytest.mark.parametrize(
    "status,expected",
    [
        (403, 403),
        (404, 404),
        (413, 413),
        (415, 415),
        (422, 422),
        (429, 429),
        (302, 503),
        (500, 503),
    ],
)
async def test_safe_status_without_upstream_details(relay_setup, status, expected):
    client, _, _, _, response = relay_setup
    response.update(status=status, content=b"private upstream diagnostics")
    async with client:
        result = await client.post("/drm/files?filename=a.pdf", content=b"pdf")
    assert result.status_code == expected
    assert b"private upstream" not in result.content


@pytest.mark.parametrize(
    "url",
    [
        "http://remote.test",
        "https://user:pass@remote.test",
        "https://remote.test/path",
        "https://remote.test?other=1",
    ],
)
def test_origin_rejects_unsafe_config(monkeypatch, url):
    monkeypatch.setenv("BINU_DRM_BASE_URL", url)
    with pytest.raises(HTTPException):
        drm.drm_origin()


def test_origin_accepts_private_compose_gateway(monkeypatch):
    monkeypatch.setenv("BINU_DRM_BASE_URL", "http://drm-gateway:8080")
    assert drm.drm_origin() == "http://drm-gateway:8080"


@pytest.mark.parametrize(
    "url",
    [
        "http://drm-gateway:8000",
        "http://drm-gateway:8081",
        "http://drm-renderer:8001",
        "http://drm-gateway:8080/path",
    ],
)
def test_origin_rejects_other_private_targets(monkeypatch, url):
    monkeypatch.setenv("BINU_DRM_BASE_URL", url)
    with pytest.raises(HTTPException):
        drm.drm_origin()


async def test_viewer_acl_and_cleanup_routes(relay_setup):
    client, _, requests, _, response = relay_setup
    doc, viewer = "a" * 32, "V" * 32
    async with client:
        assert (await client.post("/drm/viewers", content=b"binu", headers={"X-DRM-Viewer-Key": "A" * 87})).status_code == 200
        response.update(status=204, content=b"")
        assert (await client.put(f"/drm/files/{doc}/readers/bob")).status_code == 404
        assert (await client.delete(f"/drm/files/{doc}/readers/bob")).status_code == 404
        assert (await client.post(f"/drm/files/{doc}/revoke")).status_code == 404
        assert (await client.delete(f"/drm/viewers/{viewer}")).status_code == 204
        assert (await client.delete("/drm/viewers/invalid")).status_code == 422
    assert [r.method for r in requests] == ["POST", "DELETE"]


async def test_upload_relays_wait_for_a_free_slot_then_429(relay_setup, monkeypatch):
    client, _, requests, _, response = relay_setup
    slots = threading.BoundedSemaphore(1)
    monkeypatch.setattr(drm, "UPLOAD_SLOTS", slots)
    monkeypatch.setattr(drm, "UPLOAD_SLOT_WAIT", 0.3)
    assert slots.acquire(blocking=False)
    async with client:
        busy = await client.post("/drm/files?filename=a.pdf", content=b"pdf")
        assert busy.status_code == 429 and busy.headers["retry-after"] == "2"
        assert not requests
        # Closing a viewer carries no body and never waits behind uploads.
        response.update(status=204, content=b"")
        assert (await client.delete("/drm/viewers/" + "V" * 32)).status_code == 204
        response.update(status=200, content=b"encrypted")
        monkeypatch.setattr(drm, "UPLOAD_SLOT_WAIT", 5)
        asyncio.get_running_loop().call_later(0.2, slots.release)
        assert (await client.post("/drm/files?filename=a.pdf", content=b"pdf")).status_code == 200
    # The relay gave its slot back.
    assert slots.acquire(blocking=False)


async def test_response_is_bounded(relay_setup, monkeypatch):
    client, _, _, _, _ = relay_setup
    monkeypatch.setattr(drm, "MAX_PACKAGE", 2)
    async with client:
        result = await client.post("/drm/files?filename=a.pdf", content=b"pdf")
    assert result.status_code == 502


async def test_pages_reupload_package_to_fixed_drm_origin(relay_setup):
    client, auth, requests, _, response = relay_setup
    response.update(content=b"BINUPG01" + b"x" * 94, headers={"content-type": "application/vnd.binu.drm-page"})
    path = "/drm/viewers/" + "v" * 32 + "/pages/2"
    async with client:
        result = await client.post(
            path, content=b"encrypted-binu", headers={"Authorization": "Bearer test"}
        )
        assert (await client.post(path, content=b"")).status_code == 422
        assert (
            await client.post(path[:-1] + "0", content=b"encrypted")
        ).status_code == 422
    assert result.status_code == 200
    assert result.headers["content-type"] == "application/vnd.binu.drm-page"
    assert result.headers["cache-control"] == "no-store"
    assert requests[0].url.path == path.replace("/drm/", "/v1/")
    assert requests[0].content == b"encrypted-binu"
    assert requests[0].headers["authorization"] == "Bearer test"
    assert len(requests) == 1


async def test_plain_jpeg_page_is_not_forwarded(relay_setup):
    client, _, _, _, response = relay_setup
    response.update(content=b"\xff\xd8jpeg", headers={"content-type": "image/jpeg"})
    async with client:
        result = await client.post("/drm/viewers/" + "v" * 32 + "/pages/1", content=b"package")
    assert result.status_code == 502
    assert b"jpeg" not in result.content


async def test_page_requires_auth_before_reading_package(relay_setup):
    client, auth, requests, _, _ = relay_setup
    auth.side_effect = HTTPException(401, "No session")

    async def body():
        raise AssertionError("unauthenticated page body consumed")
        yield b"never"

    async with client:
        result = await client.post(
            "/drm/viewers/" + "v" * 32 + "/pages/1", content=body()
        )
    assert result.status_code == 401
    assert not requests
