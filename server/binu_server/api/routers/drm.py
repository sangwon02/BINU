"""Authenticated, bounded DRM relay. Original files are never persisted here.

Only the configured DRM origin receives the BINU token. The DRM service checks
/me itself and owns document ACLs, encryption and short-lived viewer sessions.
"""

import asyncio
import os
import threading
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, Header, HTTPException, Path, Query, Request, Response

from binu_server.api.deps import get_current_username

router = APIRouter(prefix="/drm", tags=["DRM"])
MAX_ORIGINAL = 25 * 1024 * 1024
MAX_PACKAGE = MAX_ORIGINAL * 2 + 16384
VIEWER_ID = r"^[A-Za-z0-9_-]{32}$"
CHUNK = 1024 * 1024
# Upload, relay wait (30s), renderer wait (Office: 90s), a minute-long conversion and
# the page count check, all in one call.
RELAY_TIMEOUT = 300
# Each upload relay holds its whole body in this process, which also serves chat.
# Bound how many do so at once; the rest wait here before reading their body.
UPLOAD_SLOTS = threading.BoundedSemaphore(int(os.getenv("BINU_DRM_MAX_RELAYS", "16")))
UPLOAD_SLOT_WAIT = 30


def drm_origin() -> str:
    origin = os.getenv("BINU_DRM_BASE_URL", "http://127.0.0.1:18080").rstrip("/")
    try:
        url = urlsplit(origin)
        valid = (
            url.hostname
            and (
                url.scheme == "https"
                or (
                    url.scheme == "http"
                    and (
                        url.hostname in {"127.0.0.1", "localhost", "::1"}
                        or (url.hostname == "drm-gateway" and url.port == 8080)
                    )
                )
            )
            and not (
                url.username or url.password or url.path or url.query or url.fragment
            )
        )
        _ = url.port
    except ValueError:
        valid = False
    if not valid:
        raise HTTPException(503, "DRM origin is not configured safely")
    return origin


async def acquire_upload_slot() -> None:
    # Polled threading semaphore rather than asyncio.Semaphore, which binds to the
    # first event loop that waits on it.
    loop = asyncio.get_running_loop()
    deadline = loop.time() + UPLOAD_SLOT_WAIT
    while not UPLOAD_SLOTS.acquire(blocking=False):
        if loop.time() >= deadline:
            raise HTTPException(429, "DRM relay busy", headers={"Retry-After": "2"})
        await asyncio.sleep(0.1)


async def stream_body(body: bytearray):
    # Forward in chunks instead of bytes(body), which would hold a second full copy.
    for start in range(0, len(body), CHUNK):
        yield bytes(body[start : start + CHUNK])


async def relay(
    request: Request,
    authorization: str | None,
    path: str,
    *,
    limit: int = 0,
    params: dict[str, str] | None = None,
    readers: str | None = None,
    viewer_key: str | None = None,
) -> Response:
    # Reject unauthenticated callers before allocating memory for their upload.
    await get_current_username(authorization)
    origin = drm_origin()
    body = bytearray()
    holds_slot = False
    try:
        async with asyncio.timeout(RELAY_TIMEOUT):
            if limit:
                await acquire_upload_slot()
                holds_slot = True
            async for chunk in request.stream():
                if len(body) + len(chunk) > limit:
                    raise HTTPException(413, "DRM upload too large")
                body.extend(chunk)
            if limit and not body:
                raise HTTPException(422, "Empty DRM upload")
            async with httpx.AsyncClient(
                timeout=RELAY_TIMEOUT, trust_env=False, follow_redirects=False
            ) as client:
                async with client.stream(
                    request.method,
                    origin + path,
                    params=params,
                    headers={
                        "Authorization": authorization or "",
                        "Content-Type": "application/octet-stream",
                        "Content-Length": str(len(body)),
                        "X-DRM-Request": "1",
                        **({"X-DRM-Readers": readers} if readers is not None else {}),
                        **({"X-DRM-Viewer-Key": viewer_key} if viewer_key is not None else {}),
                    },
                    content=stream_body(body),
                ) as upstream:
                    status = upstream.status_code
                    if status not in (200, 204):
                        safe_status = (
                            status
                            if status in (401, 403, 404, 409, 410, 413, 415, 422, 429)
                            else 503
                        )
                        raise HTTPException(
                            safe_status, "DRM request rejected or unavailable"
                        )
                    result = bytearray()
                    async for chunk in upstream.aiter_bytes():
                        if len(result) + len(chunk) > MAX_PACKAGE:
                            raise HTTPException(502, "Invalid DRM response size")
                        result.extend(chunk)
                    if "/pages/" in path and (
                        upstream.headers.get("content-type", "").split(";", 1)[0]
                        != "application/vnd.binu.drm-page"
                        or len(result) < 102
                        or not result.startswith(b"BINUPG01")
                    ):
                        raise HTTPException(502, "Invalid encrypted DRM page")
                    headers = {
                        name: upstream.headers[name]
                        for name in (
                            "content-type",
                            "content-disposition",
                            "x-document-id",
                            "x-drm-format",
                        )
                        if name in upstream.headers
                    }
                    headers["Cache-Control"] = "no-store"
                    return Response(bytes(result), status_code=status, headers=headers)
    except (httpx.HTTPError, TimeoutError):
        raise HTTPException(503, "DRM service unavailable") from None
    finally:
        if holds_slot:
            UPLOAD_SLOTS.release()
        body[:] = b"\x00" * len(body)


@router.post("/files")
async def protect_file(
    request: Request,
    filename: str = Query(min_length=1, max_length=200),
    x_drm_readers: str = Header(default="[]", max_length=7000),
    authorization: str | None = Header(default=None),
):
    return await relay(
        request,
        authorization,
        "/v1/files",
        limit=MAX_ORIGINAL,
        params={"filename": filename},
        readers=x_drm_readers,
    )


@router.post("/viewers")
async def open_viewer(
    request: Request,
    authorization: str | None = Header(default=None),
    x_drm_viewer_key: str = Header(min_length=87, max_length=87),
):
    return await relay(
        request,
        authorization,
        "/v1/viewers",
        limit=MAX_PACKAGE,
        viewer_key=x_drm_viewer_key,
    )


@router.delete("/viewers/{viewer_id}")
async def close_viewer(
    request: Request,
    viewer_id: str = Path(pattern=VIEWER_ID),
    authorization: str | None = Header(default=None),
):
    return await relay(request, authorization, f"/v1/viewers/{viewer_id}")


@router.post("/viewers/{viewer_id}/pages/{page}")
async def render_viewer_page(
    request: Request,
    viewer_id: str = Path(pattern=VIEWER_ID),
    page: int = Path(ge=1, le=10000),
    authorization: str | None = Header(default=None),
):
    """Re-upload .binu per page; no server-side document/preview cache."""
    return await relay(
        request,
        authorization,
        f"/v1/viewers/{viewer_id}/pages/{page}",
        limit=MAX_PACKAGE,
    )
