import asyncio
import hashlib
import json
import secrets
import shutil
from contextlib import asynccontextmanager
from pathlib import Path

import anyio
import httpx
from cryptography.exceptions import InvalidTag
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from .auth import USERNAME, BinuAuth, Identity
from .config import Settings
from .crypto import CHUNK, decrypt, encrypt
from .formats import OFFICE_KINDS, SUPPORTED_KINDS
from .http_utils import BodyLimit, TemporaryFileResponse, receive_file
from .page_crypto import parse_viewer_key, seal_page
from .runtime import Runtime

RAW_FILE_BODY = {
    "requestBody": {
        "required": True,
        "content": {
            "application/octet-stream": {
                "schema": {"type": "string", "format": "binary"}
            }
        },
    }
}


def create_app(settings=None, *, auth_transport=None, processor=None):
    config = settings or Settings()

    @asynccontextmanager
    async def lifespan(application):
        config.validate()
        async with httpx.AsyncClient(
            timeout=5,
            trust_env=False,
            transport=auth_transport,
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        ) as client:
            state = Runtime(config, BinuAuth(config.binu_base_url, client), processor)
            application.state.runtime = state

            async def janitor():
                while True:
                    await asyncio.sleep(10)
                    await run_in_threadpool(state.cleanup)

            task = asyncio.create_task(janitor())
            try:
                yield
            finally:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
                await run_in_threadpool(state.close)

    application = FastAPI(
        title="BINU DRM API",
        version="0.1.0",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url="/openapi.json",
    )
    application.add_middleware(BodyLimit, max_upload=config.max_upload)

    @application.middleware("http")
    async def security_headers(request, call_next):
        if (
            request.method not in ("GET", "HEAD", "OPTIONS")
            and request.headers.get("x-drm-request") != "1"
        ):
            response = JSONResponse({"detail": "X-DRM-Request: 1 required"}, 403)
        elif request.headers.get("sec-fetch-site") == "cross-site":
            response = JSONResponse({"detail": "Cross-site access denied"}, 403)
        else:
            response = await call_next(request)
        response.headers.update(
            {
                "Cache-Control": "no-store",
                "Pragma": "no-cache",
                "X-Content-Type-Options": "nosniff",
                "X-Frame-Options": "DENY",
                "Referrer-Policy": "no-referrer",
                "Cross-Origin-Resource-Policy": "same-origin",
                "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; "
                "connect-src 'self'; img-src 'none'; object-src 'none'; base-uri 'none'; "
                "frame-ancestors 'none'; form-action 'none'",
                "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
            }
        )
        if not config.allow_http:
            response.headers["Strict-Transport-Security"] = "max-age=31536000"
        return response

    def runtime(request: Request):
        return request.app.state.runtime

    async def identity(request: Request, state=Depends(runtime)):
        return await state.auth.authenticate(request.headers.get("authorization"))

    async def revalidate_viewer(state, identifier):
        viewer = state.lookup(identifier)
        try:
            current = await state.auth.authenticate("Bearer " + viewer["binu_token"])
            if current.username != viewer["username"]:
                raise HTTPException(401, "BINU identity changed")
            return state.lookup(identifier)
        except HTTPException:
            # Fail closed on revocation and upstream outages. Reopen through the app.
            await run_in_threadpool(state.remove_viewer, identifier)
            raise

    @application.get("/healthz")
    def health():
        return {"status": "ok", "service": "binu-drm"}

    @application.get("/v1/me")
    def me(user=Depends(identity)):
        return {
            "username": user.username,
            "formats": SUPPORTED_KINDS,
            "max_upload_bytes": config.max_upload,
            "viewer_ttl_seconds": config.viewer_ttl,
        }

    @application.post(
        "/v1/files",
        response_class=Response,
        openapi_extra=RAW_FILE_BODY,
        responses={
            200: {
                "content": {"application/octet-stream": {}},
                "headers": {"X-Document-ID": {"schema": {"type": "string"}}},
            }
        },
    )
    async def protect(
        request: Request,
        filename: str = Query(min_length=1, max_length=200),
        user: Identity = Depends(identity),
        state=Depends(runtime),
    ):
        """Raw file body → encrypted .binu. Retain the returned bytes in the app/storage."""
        name = filename.replace("\\", "/").split("/")[-1]
        if not name or any(ord(c) < 32 or ord(c) == 127 for c in name):
            raise HTTPException(422, "Invalid filename")
        kind = Path(name).suffix.lower().lstrip(".")
        if kind not in SUPPORTED_KINDS:
            raise HTTPException(415, "Unsupported DRM format; use the encrypted media attachment path")
        raw_readers = request.headers.get("x-drm-readers", "[]")
        try:
            if len(raw_readers) > 7000:
                raise ValueError()
            readers = json.loads(raw_readers)
            if (
                not isinstance(readers, list)
                or len(readers) > 100
                or any(
                    not isinstance(reader, str) or not USERNAME.fullmatch(reader)
                    for reader in readers
                )
            ):
                raise ValueError()
            readers = sorted(set([user.username, *readers]))
        except (ValueError, TypeError):
            raise HTTPException(422, "Invalid DRM readers") from None
        directory = state.job_directory()
        handed_off = False
        try:
            source = directory / ("original." + kind)
            size = await receive_file(request, source, config.max_upload)
            preview, pages = await run_in_threadpool(
                state.processor.prepare, source, kind
            )
            doc_id = secrets.token_hex(16)
            header = {
                "id": doc_id,
                "readers": readers,
                "pages": pages,
                "name": name,
                "kind": kind,
                "original_size": size,
                "preview_size": preview.stat().st_size if preview else 0,
            }
            target = directory / "package.binu"
            await run_in_threadpool(
                encrypt, state.store.master, header, source, preview, target
            )
            # Conversion can take a minute: do not publish under a superseded session.
            await state.auth.authenticate("Bearer " + user.token)
            source.unlink()
            if preview:
                preview.unlink(missing_ok=True)
            response = TemporaryFileResponse(
                target,
                media_type="application/octet-stream",
                filename=name + ".binu",
                headers={"X-Document-ID": doc_id, "X-DRM-Format": "binu-file-v2"},
                cleanup=lambda: state.finish_job(directory),
            )
            handed_off = True
            return response
        finally:
            if not handed_off:
                with anyio.CancelScope(shield=True):
                    await run_in_threadpool(state.finish_job, directory)

    def unlock(package, directory, user, state):
        try:
            payload = directory / "payload"
            # Authenticate the complete package before trusting its embedded readers.
            header = decrypt(state.store.master, package, payload, config.max_upload)
            if user.username not in header["readers"]:
                raise HTTPException(403, "File access denied")
            has_preview = header["kind"] in OFFICE_KINDS
            if has_preview != (header["preview_size"] > 0):
                raise ValueError("Preview mismatch")
            kind = "pdf" if has_preview else header["kind"]
            preview = directory / ("view." + kind)
            if has_preview:
                with payload.open("rb") as source, preview.open("wb") as target:
                    source.seek(header["original_size"])
                    shutil.copyfileobj(source, target, CHUNK)
                payload.unlink()
            else:
                payload.rename(preview)
            package.unlink()
            return header, preview, kind
        except (ValueError, TypeError, KeyError, InvalidTag, UnicodeError):
            raise HTTPException(422, "Invalid or damaged BINU DRM package") from None

    def package_hash(package):
        with package.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest()

    @application.post("/v1/viewers", openapi_extra=RAW_FILE_BODY)
    async def open_viewer(
        request: Request, user=Depends(identity), state=Depends(runtime)
    ):
        """Raw .binu bytes → viewer bound to a native P-256 public key."""
        viewer_key = parse_viewer_key(request.headers.get("x-drm-viewer-key"))
        directory = state.job_directory()
        try:
            package = directory / "upload.binu"
            await receive_file(request, package, config.max_upload * 2 + 16384)
            digest = await run_in_threadpool(package_hash, package)
            document, _, _ = await run_in_threadpool(
                unlock, package, directory, user, state
            )
            await state.auth.authenticate("Bearer " + user.token)
            return await run_in_threadpool(state.register, document, digest, user, viewer_key)
        finally:
            with anyio.CancelScope(shield=True):
                await run_in_threadpool(state.finish_job, directory)

    @application.delete("/v1/viewers/{identifier}", status_code=204)
    def close_native(identifier: str, user=Depends(identity), state=Depends(runtime)):
        viewer = state.viewers.get(identifier)
        if viewer and viewer["session"] != user.session:
            raise HTTPException(404, "Viewer not found")
        state.remove_viewer(identifier)
        return Response(status_code=204)

    def render_page(identifier, page, package, directory, state):
        viewer = state.lookup(identifier)
        if not secrets.compare_digest(package_hash(package), viewer["package_hash"]):
            raise HTTPException(422, "Viewer package mismatch")
        # Full GCM authentication and embedded-reader validation on EVERY request.
        user = Identity(viewer["username"], viewer["binu_token"])
        _, preview, kind = unlock(package, directory, user, state)
        output = directory / "page.jpg"
        state.processor.render(preview, kind, page, output)
        state.lookup(identifier)
        return output.read_bytes()

    async def uploaded_page(request, page, identifier, state):
        viewer = state.lookup(identifier)
        if not 1 <= page <= viewer["pages"]:
            raise HTTPException(404, "Page not found")
        directory = state.job_directory()
        try:
            package = directory / "upload.binu"
            await receive_file(request, package, config.max_upload * 2 + 16384)
            def encrypted_page():
                pixels = render_page(identifier, page, package, directory, state)
                return seal_page(pixels, viewer["viewer_key"], identifier, page)

            encrypted = await run_in_threadpool(encrypted_page)
            # Session closure/supersession during upload or rendering must not return pixels.
            await revalidate_viewer(state, identifier)
            return Response(encrypted, media_type="application/vnd.binu.drm-page")
        finally:
            with anyio.CancelScope(shield=True):
                await run_in_threadpool(state.finish_job, directory)

    @application.post(
        "/v1/viewers/{identifier}/pages/{page}", openapi_extra=RAW_FILE_BODY
    )
    async def native_page_image(
        request: Request,
        identifier: str,
        page: int,
        user=Depends(identity),
        state=Depends(runtime),
    ):
        viewer = state.lookup(identifier)
        if viewer["session"] != user.session or viewer["username"] != user.username:
            raise HTTPException(404, "Viewer not found")
        await revalidate_viewer(state, identifier)
        return await uploaded_page(request, page, identifier, state)

    return application


app = create_app()
