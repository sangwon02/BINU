"""Media storage package — backend factory.

``get_media_storage()`` resolves the backend from the environment so deployments
can swap local-disk for S3/MinIO without code changes:

  - ``BINU_MEDIA_BACKEND``  (``local`` or ``s3``, default ``local``)
  - ``BINU_MEDIA_ROOT``     (local backend root, default ``./var/media``)
  - ``BINU_S3_BUCKET``      (s3 backend, required when backend is ``s3``)
  - ``BINU_S3_PREFIX``      (s3 backend, default ``media``)
  - ``BINU_S3_LARGE_PREFIX``(s3 backend, default ``media-large`` — large-media
                              blobs live under their OWN prefix so the 30-day
                              bucket lifecycle rule cannot touch normal media)
  - ``AWS_REGION``          (s3 backend, optional — falls back to the
                              instance/environment default if unset)

Env is read on every call (not cached) so tests can point each case at its own
temp dir via monkeypatch.
"""

import os
from pathlib import Path

from binu_server.storage.base import MediaStorage
from binu_server.storage.local import LocalFilesystemStorage
from binu_server.storage.s3 import S3Storage

__all__ = [
    "MediaStorage",
    "LocalFilesystemStorage",
    "S3Storage",
    "get_media_storage",
    "get_large_media_storage",
    "get_ai_model_storage",
]


def get_media_storage() -> MediaStorage:
    backend = os.getenv("BINU_MEDIA_BACKEND", "local").lower()
    if backend == "local":
        root = os.getenv("BINU_MEDIA_ROOT", "./var/media")
        return LocalFilesystemStorage(root=Path(root))
    if backend == "s3":
        bucket = os.getenv("BINU_S3_BUCKET")
        if not bucket:
            raise ValueError("BINU_S3_BUCKET must be set when BINU_MEDIA_BACKEND=s3")
        prefix = os.getenv("BINU_S3_PREFIX", "media")
        return S3Storage(bucket=bucket, prefix=prefix, region_name=os.getenv("AWS_REGION"))
    raise ValueError(f"Unsupported BINU_MEDIA_BACKEND: {backend!r}")


def get_large_media_storage() -> MediaStorage:
    """Backend for large-media blobs (비밀채팅 대용량 동영상 — E2E 암호문).

    일반 미디어와 반드시 다른 프리픽스/디렉터리를 쓴다: blob 은 30일 TTL 로
    정리되는데(S3 버킷 라이프사이클 규칙), 프리픽스를 공유하면 일반채팅 미디어까지
    같이 만료돼 버린다.
    """
    backend = os.getenv("BINU_MEDIA_BACKEND", "local").lower()
    if backend == "local":
        root = os.getenv("BINU_MEDIA_ROOT", "./var/media")
        return LocalFilesystemStorage(root=Path(root) / "large")
    if backend == "s3":
        bucket = os.getenv("BINU_S3_BUCKET")
        if not bucket:
            raise ValueError("BINU_S3_BUCKET must be set when BINU_MEDIA_BACKEND=s3")
        prefix = os.getenv("BINU_S3_LARGE_PREFIX", "media-large")
        return S3Storage(bucket=bucket, prefix=prefix, region_name=os.getenv("AWS_REGION"))
    raise ValueError(f"Unsupported BINU_MEDIA_BACKEND: {backend!r}")


def get_ai_model_storage() -> MediaStorage:
    """Backend for on-device AI model files (라임이 GGUF, 약 0.8GB).

    미디어와 다른 프리픽스를 쓴다 — 대용량 미디어 프리픽스에는 30일 만료 규칙이 걸려 있어
    모델이 사라진다. 키는 파일 md5(32 hex)라 같은 파일은 같은 자리에 한 번만 놓인다.
      - local: ``BINU_MEDIA_ROOT/ai-models``
      - s3:    ``BINU_S3_AI_PREFIX`` (default ``ai-models``)
    """
    backend = os.getenv("BINU_MEDIA_BACKEND", "local").lower()
    if backend == "local":
        root = os.getenv("BINU_MEDIA_ROOT", "./var/media")
        return LocalFilesystemStorage(root=Path(root) / "ai-models")
    if backend == "s3":
        bucket = os.getenv("BINU_S3_BUCKET")
        if not bucket:
            raise ValueError("BINU_S3_BUCKET must be set when BINU_MEDIA_BACKEND=s3")
        prefix = os.getenv("BINU_S3_AI_PREFIX", "ai-models")
        return S3Storage(bucket=bucket, prefix=prefix, region_name=os.getenv("AWS_REGION"))
    raise ValueError(f"Unsupported BINU_MEDIA_BACKEND: {backend!r}")
