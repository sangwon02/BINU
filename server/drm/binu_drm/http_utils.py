import asyncio

import anyio
from fastapi import HTTPException
from fastapi.responses import FileResponse, JSONResponse
from starlette.concurrency import run_in_threadpool


async def acquire_slot(slots, timeout: float, detail: str):
    """Wait up to `timeout` seconds for a threading semaphore, then 429.

    Slots are released from threadpool cleanups, so an asyncio primitive cannot hold
    them. Polling keeps waiters off the threadpool that the slot holders still need.
    """
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while not slots.acquire(blocking=False):
        if loop.time() >= deadline:
            raise HTTPException(429, detail, headers={"Retry-After": "2"})
        await asyncio.sleep(0.1)


class BodyLimit:
    def __init__(self, app, max_upload: int):
        self.app, self.max_upload = app, max_upload

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path = scope.get("path", "")
        limit = (
            self.max_upload * 2 + 16384
            if path == "/v1/viewers"
            or (path.startswith("/v1/viewers/") and "/pages/" in path)
            else self.max_upload if path in ("/v1/files", "/process") else 8192
        )
        try:
            size = int(dict(scope["headers"]).get(b"content-length", b"0"))
        except ValueError:
            return await JSONResponse({"detail": "Invalid Content-Length"}, 400)(
                scope, receive, send
            )
        if size < 0 or size > limit:
            return await JSONResponse({"detail": "Request too large"}, 413)(
                scope, receive, send
            )
        total = 0

        async def limited():
            nonlocal total
            message = await receive()
            if message["type"] == "http.request":
                total += len(message.get("body", b""))
                if total > limit:
                    raise HTTPException(413, "Request too large")
            return message

        await self.app(scope, limited, send)


async def receive_file(request, path, limit):
    size = 0
    try:
        async with asyncio.timeout(120):
            async with await anyio.open_file(path, "wb") as output:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > limit:
                        raise HTTPException(413, "File too large")
                    await output.write(chunk)
    except TimeoutError:
        raise HTTPException(408, "Upload timeout") from None
    if not size:
        raise HTTPException(422, "Empty file")
    return size


class TemporaryFileResponse(FileResponse):
    def __init__(self, *args, cleanup, **kwargs):
        super().__init__(*args, **kwargs)
        self.cleanup = cleanup

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            with anyio.CancelScope(shield=True):
                await run_in_threadpool(self.cleanup)
