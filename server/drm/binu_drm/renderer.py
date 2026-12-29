"""Private, network-isolated document parser. No BINU tokens, keys or policy volume."""

import secrets
import shutil
import tempfile
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

import anyio
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from .config import Settings
from .documents import DocumentProcessor
from .formats import IMAGE_KINDS, OFFICE_KINDS, SUPPORTED_KINDS
from .http_utils import BodyLimit, TemporaryFileResponse, acquire_slot, receive_file


def create_renderer(config: Settings | None = None):
    settings = config or Settings()
    processor = DocumentProcessor(settings)
    render_slots = threading.BoundedSemaphore(settings.render_slots)
    convert_slots = threading.BoundedSemaphore(settings.convert_slots)

    @asynccontextmanager
    async def lifespan(app):
        settings.validate(renderer=True)
        settings.tmp.mkdir(parents=True, exist_ok=True, mode=0o700)
        yield

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(BodyLimit, max_upload=settings.max_upload)

    @app.get("/healthz")
    def health():
        return {"status": "ok"}

    @app.post("/process")
    async def process(
        request: Request,
        operation: Literal["prepare", "render"],
        kind: str,
        page: int = Query(default=1, ge=1, le=300),
    ):
        if not secrets.compare_digest(
            request.headers.get("authorization", "").encode(),
            ("Bearer " + settings.renderer_token).encode(),
        ):
            raise HTTPException(401, "Renderer authorization required")
        if kind not in SUPPORTED_KINDS:
            raise HTTPException(415, "Unsupported format")
        if operation == "render" and kind not in ("pdf", *IMAGE_KINDS):
            raise HTTPException(415, "Render prepared documents only")
        # LibreOffice runs up to DRM_CONVERT_TIMEOUT; keep it off the page-render slots.
        if operation == "prepare" and kind in OFFICE_KINDS:
            slots, wait = convert_slots, settings.convert_queue_timeout
        else:
            slots, wait = render_slots, settings.queue_timeout
        await acquire_slot(slots, wait, "Renderer busy")
        directory = None
        handed_off = False

        def cleanup():
            if directory:
                shutil.rmtree(directory, ignore_errors=True)
            slots.release()

        try:
            directory = Path(tempfile.mkdtemp(prefix="render-", dir=settings.tmp))
            source = directory / ("source." + kind)
            await receive_file(request, source, settings.max_upload)
            if operation == "prepare":
                preview, pages = await run_in_threadpool(processor.prepare, source, kind)
                if preview is None:
                    return Response(headers={"X-Page-Count": str(pages)}, status_code=204)
                response = TemporaryFileResponse(
                    preview,
                    media_type="application/pdf",
                    headers={"X-Page-Count": str(pages)},
                    cleanup=cleanup,
                )
            else:
                output = directory / "page.jpg"
                await run_in_threadpool(processor.run, "render", source, kind, page - 1, output)
                response = TemporaryFileResponse(output, media_type="image/jpeg", cleanup=cleanup)
            handed_off = True
            return response
        finally:
            if not handed_off:
                with anyio.CancelScope(shield=True):
                    await run_in_threadpool(cleanup)

    return app


app = create_renderer()
