from pathlib import Path

import httpx
from fastapi import HTTPException

from .crypto import CHUNK


class RenderClient:
    def __init__(self, config):
        self.config = config

    def request(self, source: Path, output: Path, **params) -> tuple[int, int]:
        def chunks():
            with source.open("rb") as stream:
                while chunk := stream.read(CHUNK):
                    yield chunk

        try:
            with (
                httpx.Client(
                    # The renderer may queue the request before converting it.
                    timeout=httpx.Timeout(
                        max(self.config.queue_timeout, self.config.convert_queue_timeout)
                        + self.config.convert_timeout
                        + 30,
                        connect=5,
                    ),
                    trust_env=False,
                ) as client,
                client.stream(
                    "POST",
                    self.config.renderer_url.rstrip("/") + "/process",
                    params=params,
                    headers={
                        "Authorization": "Bearer " + self.config.renderer_token,
                        "Content-Type": "application/octet-stream",
                    },
                    content=chunks(),
                ) as response,
            ):
                if response.status_code not in (200, 204):
                    code = (
                        response.status_code
                        if response.status_code in (413, 415, 422, 429)
                        else 503
                    )
                    raise HTTPException(
                        code, "Document renderer rejected the request or is unavailable"
                    )
                pages = int(response.headers.get("x-page-count", "1"))
                if not 1 <= pages <= 300:
                    raise ValueError("Invalid page count")
                size = 0
                with output.open("wb") as target:
                    for chunk in response.iter_bytes(CHUNK):
                        size += len(chunk)
                        if size > self.config.max_upload:
                            raise HTTPException(413, "Rendered file too large")
                        target.write(chunk)
                return response.status_code, pages
        except (httpx.HTTPError, ValueError):
            raise HTTPException(503, "Document renderer unavailable") from None

    def prepare(self, source: Path, kind: str):
        preview = source.parent / "preview.pdf"
        status, pages = self.request(source, preview, operation="prepare", kind=kind)
        if status == 204:
            preview.unlink(missing_ok=True)
            return None, pages
        return preview, pages

    def render(self, source: Path, kind: str, page: int, output: Path):
        self.request(source, output, operation="render", kind=kind, page=page)
