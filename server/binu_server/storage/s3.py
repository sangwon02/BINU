"""S3-backed ``MediaStorage`` backend.

Blobs are stored at ``<prefix>/<id[:2]>/<id>`` inside the configured bucket —
the same shard-by-prefix layout as ``LocalFilesystemStorage``, translated to
an S3 key. boto3 calls are synchronous, so each one runs in a worker thread to
keep the async event loop free.

Credentials are never read from config here: in production the 서버 instance
profile (IAM role) supplies them via the default boto3 credential chain, so
there is nothing secret to put in ``.env``.
"""

from __future__ import annotations

import asyncio
import re

import boto3
from botocore.exceptions import ClientError

# media_id is always uuid4().hex (32 lowercase hex). Anything else is an
# attempt to break out of the configured prefix and is refused up front.
_MEDIA_ID_RE = re.compile(r"^[0-9a-f]{32}$")

_NOT_FOUND_CODES = {"NoSuchKey", "404"}


def _validate(media_id: str) -> None:
    if not _MEDIA_ID_RE.fullmatch(media_id):
        raise ValueError(f"invalid media_id: {media_id!r}")


def _is_not_found(exc: ClientError) -> bool:
    return exc.response.get("Error", {}).get("Code") in _NOT_FOUND_CODES


class S3Storage:
    def __init__(self, bucket: str, prefix: str = "media", region_name: str | None = None) -> None:
        self._bucket = bucket
        self._prefix = prefix.strip("/")
        self._client = boto3.client("s3", region_name=region_name)

    def _key_for(self, media_id: str) -> str:
        _validate(media_id)
        return f"{self._prefix}/{media_id[:2]}/{media_id}"

    async def save(self, media_id: str, data: bytes) -> None:
        key = self._key_for(media_id)
        await asyncio.to_thread(self._client.put_object, Bucket=self._bucket, Key=key, Body=data)

    async def load(self, media_id: str) -> bytes:
        key = self._key_for(media_id)
        try:
            obj = await asyncio.to_thread(self._client.get_object, Bucket=self._bucket, Key=key)
        except ClientError as exc:
            if _is_not_found(exc):
                raise KeyError(media_id) from exc
            raise
        return await asyncio.to_thread(obj["Body"].read)

    async def delete(self, media_id: str) -> None:
        key = self._key_for(media_id)
        # S3 DeleteObject is idempotent — deleting a missing key is not an
        # error — so this already satisfies the best-effort-delete contract.
        await asyncio.to_thread(self._client.delete_object, Bucket=self._bucket, Key=key)

    async def exists(self, media_id: str) -> bool:
        return await self.head_size(media_id) is not None

    async def head_size(self, media_id: str) -> int | None:
        """Stored object size in bytes, or ``None`` if absent."""
        key = self._key_for(media_id)
        try:
            resp = await asyncio.to_thread(self._client.head_object, Bucket=self._bucket, Key=key)
        except ClientError as exc:
            if _is_not_found(exc):
                return None
            raise
        return int(resp["ContentLength"])

    async def head_etag(self, media_id: str) -> tuple[int, str] | None:
        """(크기, ETag) — 없으면 ``None``. 단일 PUT 객체의 ETag 는 내용 md5(따옴표 벗김)다."""
        key = self._key_for(media_id)
        try:
            resp = await asyncio.to_thread(self._client.head_object, Bucket=self._bucket, Key=key)
        except ClientError as exc:
            if _is_not_found(exc):
                return None
            raise
        return int(resp["ContentLength"]), str(resp.get("ETag", "")).strip('"')

    # ---- presigned URLs (large-media direct upload/download) -------------------
    #
    # ``generate_presigned_url`` is pure local computation (SigV4 signing, no
    # network round-trip), but it is kept async-shaped to match the rest of the
    # backend surface. ContentType is INCLUDED in the PUT signature, so the
    # client MUST send the exact header returned alongside the URL — an unsigned
    # mismatching Content-Type would fail SignatureDoesNotMatch on some setups.

    _PUT_CONTENT_TYPE = "application/octet-stream"

    async def presign_put(self, media_id: str, *, expires_in: int) -> tuple[str, dict[str, str]]:
        """Presigned PUT URL + the headers the uploader must send with it."""
        key = self._key_for(media_id)
        url = await asyncio.to_thread(
            self._client.generate_presigned_url,
            "put_object",
            Params={"Bucket": self._bucket, "Key": key, "ContentType": self._PUT_CONTENT_TYPE},
            ExpiresIn=expires_in,
        )
        return url, {"Content-Type": self._PUT_CONTENT_TYPE}

    async def presign_get(self, media_id: str, *, expires_in: int) -> str:
        key = self._key_for(media_id)
        return await asyncio.to_thread(
            self._client.generate_presigned_url,
            "get_object",
            Params={"Bucket": self._bucket, "Key": key},
            ExpiresIn=expires_in,
        )
