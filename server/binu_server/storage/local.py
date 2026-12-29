"""Local-filesystem ``MediaStorage`` backend.

Blobs are stored at ``<root>/<id[:2]>/<id>`` (a 2-char shard dir keeps any one
directory from growing unbounded). All disk I/O runs in a worker thread so the
async event loop is never blocked.

The directory is created lazily on first write — NOT in an ASGI startup hook,
because the test harness drives the app via ASGITransport which never fires
lifespan events.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import AsyncIterator
from pathlib import Path

# media_id is always uuid4().hex (32 lowercase hex). Anything else is an attempt
# to break out of the storage root and is refused before any path is built.
_MEDIA_ID_RE = re.compile(r"^[0-9a-f]{32}$")


def _validate(media_id: str) -> None:
    if not _MEDIA_ID_RE.fullmatch(media_id):
        raise ValueError(f"invalid media_id: {media_id!r}")


class LocalFilesystemStorage:
    def __init__(self, root: str | Path) -> None:
        self._root = Path(root)

    def _path_for(self, media_id: str) -> Path:
        _validate(media_id)
        return self._root / media_id[:2] / media_id

    async def save(self, media_id: str, data: bytes) -> None:
        path = self._path_for(media_id)
        await asyncio.to_thread(self._write, path, data)

    @staticmethod
    def _write(path: Path, data: bytes) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    async def load(self, media_id: str) -> bytes:
        path = self._path_for(media_id)
        try:
            return await asyncio.to_thread(path.read_bytes)
        except FileNotFoundError as exc:
            raise KeyError(media_id) from exc

    async def delete(self, media_id: str) -> None:
        path = self._path_for(media_id)
        await asyncio.to_thread(self._unlink, path)

    @staticmethod
    def _unlink(path: Path) -> None:
        try:
            path.unlink()
        except FileNotFoundError:
            pass

    async def exists(self, media_id: str) -> bool:
        path = self._path_for(media_id)
        return await asyncio.to_thread(path.exists)

    async def head_size(self, media_id: str) -> int | None:
        """Stored blob size in bytes, or ``None`` if absent."""
        path = self._path_for(media_id)

        def _size() -> int | None:
            try:
                return path.stat().st_size
            except FileNotFoundError:
                return None

        return await asyncio.to_thread(_size)

    # ---- streaming I/O (large-media relay path; presign 없는 로컬 대체) ---------
    #
    # 대용량 blob 은 bytes 로 통째 적재하면 안 된다. save_stream/stream 은 요청
    # 바디 → 디스크, 디스크 → 응답을 청크 단위로 옮긴다(운영은 S3 presign 이라
    # 이 경로는 로컬 개발/테스트 전용).

    async def save_stream(self, media_id: str, chunks: AsyncIterator[bytes]) -> int:
        """Write an async byte-chunk stream to the blob path. Returns total bytes."""
        path = self._path_for(media_id)
        await asyncio.to_thread(path.parent.mkdir, parents=True, exist_ok=True)
        handle = await asyncio.to_thread(path.open, "wb")
        total = 0
        try:
            async for chunk in chunks:
                if not chunk:
                    continue
                await asyncio.to_thread(handle.write, chunk)
                total += len(chunk)
        finally:
            await asyncio.to_thread(handle.close)
        return total

    async def append_stream(self, media_id: str, chunks: AsyncIterator[bytes]) -> int:
        """Append an async byte-chunk stream to the blob (creating it). Returns bytes written.

        조각 이어 올리기(AI 모델 파일)용 — 앞단 nginx 가 요청 하나의 크기를 막아도 나눠 올린다.
        """
        path = self._path_for(media_id)
        await asyncio.to_thread(path.parent.mkdir, parents=True, exist_ok=True)
        handle = await asyncio.to_thread(path.open, "ab")
        total = 0
        try:
            async for chunk in chunks:
                if not chunk:
                    continue
                await asyncio.to_thread(handle.write, chunk)
                total += len(chunk)
        finally:
            await asyncio.to_thread(handle.close)
        return total

    async def stream_range(
        self, media_id: str, start: int, end: int, chunk_size: int = 1024 * 1024
    ) -> AsyncIterator[bytes]:
        """Yield bytes ``start..end`` (inclusive) — HTTP Range 응답(이어받기)용. ``KeyError`` if absent."""
        path = self._path_for(media_id)
        try:
            handle = await asyncio.to_thread(path.open, "rb")
        except FileNotFoundError as exc:
            raise KeyError(media_id) from exc
        try:
            await asyncio.to_thread(handle.seek, start)
            left = end - start + 1
            while left > 0:
                chunk = await asyncio.to_thread(handle.read, min(chunk_size, left))
                if not chunk:
                    return
                left -= len(chunk)
                yield chunk
        finally:
            await asyncio.to_thread(handle.close)

    async def stream(self, media_id: str, chunk_size: int = 1024 * 1024) -> AsyncIterator[bytes]:
        """Yield the stored blob in ``chunk_size`` pieces. ``KeyError`` if absent."""
        path = self._path_for(media_id)
        try:
            handle = await asyncio.to_thread(path.open, "rb")
        except FileNotFoundError as exc:
            raise KeyError(media_id) from exc
        try:
            while True:
                chunk = await asyncio.to_thread(handle.read, chunk_size)
                if not chunk:
                    return
                yield chunk
        finally:
            await asyncio.to_thread(handle.close)
