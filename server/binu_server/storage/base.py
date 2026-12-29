"""Media storage abstraction.

The upload/download endpoints depend only on this ``MediaStorage`` protocol, so
the concrete backend (local filesystem today; S3/MinIO later) can be swapped via
``BINU_MEDIA_BACKEND`` without touching the router or service layer.

``media_id`` is always a server-generated ``uuid4().hex`` — opaque, never
derived from a user-supplied filename — and backends MUST refuse any value that
is not exactly 32 lowercase hex chars (see ``LocalFilesystemStorage``).
"""

from typing import Protocol, runtime_checkable


@runtime_checkable
class MediaStorage(Protocol):
    async def save(self, media_id: str, data: bytes) -> None:
        """Persist ``data`` under ``media_id`` (overwrites if present)."""
        ...

    async def load(self, media_id: str) -> bytes:
        """Return the stored bytes, or raise ``KeyError`` if absent."""
        ...

    async def delete(self, media_id: str) -> None:
        """Best-effort delete; deleting an absent id must not raise."""
        ...

    async def exists(self, media_id: str) -> bool: ...
