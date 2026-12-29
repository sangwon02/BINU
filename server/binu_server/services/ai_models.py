"""기기 안 AI 모델 파일(라임이 GGUF) — 보관 · 발급.

앱은 AI 를 처음 켤 때 `GET /ai/model?id=…` 로 크기 · md5 · 받을 주소를 묻고, 파일을 한 번 받아
기기 안에서만 돌린다. 서버는 파일을 보관하고 주소를 줄 뿐 모델을 돌리지 않는다.

  - S3 백엔드: 받기 · 올리기 모두 presigned URL(서버가 트래픽을 중계하지 않는다).
  - 로컬 백엔드(개발 서버): 서버가 중계한다. 올리기는 조각으로 이어 올리고(``?offset=`` — 앞단 nginx 가
    요청 하나를 210MB 로 막는다), 받기는 HTTP Range 를 받아 이어받기가 된다.

올리기는 허용된 계정만 — ``BINU_AI_MODEL_UPLOADERS``(쉼표로 구분한 username)가 있으면 그 목록,
없으면 ``DEFAULT_AI_MODEL_UPLOADERS``. 완료 때 실제 크기 · md5 가 선언과 같아야 ``ready`` 가 된다.
앱은 받은 파일을 앱 안 레지스트리의 크기 · md5 로 한 번 더 확인한다.
"""

import hashlib
import os
from collections.abc import AsyncIterator

from fastapi import HTTPException
from sqlalchemy import select

from binu_server.db.models import AiModel, now_utc
from binu_server.db.session import get_db
from binu_server.schemas.ai_models import CreateAiModelUploadPayload
from binu_server.storage import get_ai_model_storage

# 코드에 박아 두는 기본 허용 목록 — 배포 .env 를 고치지 않고도 올릴 수 있게. env 가 있으면 그것이 이긴다.
# lime_model_uploader: 개발 서버의 모델 올리기 전용 계정(B200 업로드 스크립트가 쓴다). username 은 비밀이 아니다.
# uq2vrdxw5vh8v: 개발 서버 @sjpark — 개발 서버가 실제 문자(SMS_MODE=live)로 바뀐 뒤(2026-11-03) 올리기 전용 계정은
# 가입 때 지은 번호라 인증문자를 받을 수 없어, 본인 번호로 로그인하는 계정을 함께 둔다.
DEFAULT_AI_MODEL_UPLOADERS: frozenset[str] = frozenset({"lime_model_uploader", "uq2vrdxw5vh8v"})

# presigned PUT 수명 — B200 → S3 로 0.8~2GB 를 올리기에 충분히.
UPLOAD_URL_TTL_SEC = 6 * 3600
# presigned GET 수명 — 느린 회선에서 끝까지 받고, 끊기면 이어받기(앱이 만료되면 새 주소를 묻는다).
DOWNLOAD_URL_TTL_SEC = 6 * 3600


class _BodyTooLarge(Exception):
    """중계 업로드 바디가 선언 크기를 넘었다 — 스트림 소비 중단용."""


def ai_model_uploaders() -> frozenset[str]:
    raw = os.getenv("BINU_AI_MODEL_UPLOADERS")
    names = raw.split(",") if raw is not None else DEFAULT_AI_MODEL_UPLOADERS
    return frozenset(n.strip() for n in names if n.strip())


def _assert_uploader(username: str) -> None:
    if username not in ai_model_uploaders():
        raise HTTPException(status_code=403, detail="Not allowed to upload AI models")


async def _get_row(model_id: str) -> AiModel | None:
    async with get_db() as db:
        return (
            await db.execute(select(AiModel).where(AiModel.id == model_id))
        ).scalar_one_or_none()


async def get_model_manifest(model_id: str) -> dict:
    """앱이 받을 모델 — 준비된 것만. 로컬 백엔드는 서버 중계 주소 + 인증 필요."""
    row = await _get_row(model_id)
    if row is None or row.status != "ready":
        raise HTTPException(status_code=404, detail="AI model not available")
    storage = get_ai_model_storage()
    presign_get = getattr(storage, "presign_get", None)
    if presign_get is not None:
        url = await presign_get(row.md5, expires_in=DOWNLOAD_URL_TTL_SEC)
        requires_auth = False
    else:
        url = f"/ai/models/{row.id}/content"
        requires_auth = True
    return {
        "id": row.id,
        "bytes": row.size_bytes,
        "md5": row.md5,
        "url": url,
        "requires_auth": requires_auth,
        "expires_in": DOWNLOAD_URL_TTL_SEC,
    }


async def create_model_upload(username: str, payload: CreateAiModelUploadPayload) -> dict:
    """올리기 예약 — 같은 파일(md5)이 이미 준비돼 있으면 올릴 것이 없다."""
    _assert_uploader(username)
    async with get_db() as db:
        row = (
            await db.execute(select(AiModel).where(AiModel.id == payload.id))
        ).scalar_one_or_none()
        if row is not None and row.status == "ready" and row.md5 == payload.md5:
            return {"id": row.id, "status": "ready", "upload": None}
        if row is None:
            row = AiModel(
                id=payload.id,
                md5=payload.md5,
                size_bytes=payload.size_bytes,
                uploaded_by=username,
            )
            db.add(row)
        else:
            # 다른 파일로 바꾼다 — 완료할 때까지 앱에는 내주지 않는다.
            row.md5 = payload.md5
            row.size_bytes = payload.size_bytes
            row.status = "pending"
            row.uploaded_by = username
            row.received_md5 = None
            row.ready_at = None

    storage = get_ai_model_storage()
    presign_put = getattr(storage, "presign_put", None)
    if presign_put is not None:
        url, headers = await presign_put(payload.md5, expires_in=UPLOAD_URL_TTL_SEC)
        upload = {"method": "PUT", "url": url, "headers": headers, "requires_auth": False}
    else:
        upload = {
            "method": "PUT",
            "url": f"/ai/models/{payload.id}/content",
            "headers": {"Content-Type": "application/octet-stream"},
            "requires_auth": True,
        }
    return {
        "id": payload.id,
        "status": "pending",
        "upload": upload,
        "expires_in": UPLOAD_URL_TTL_SEC,
    }


async def relay_model_upload(
    username: str, model_id: str, stream: AsyncIterator[bytes], offset: int = 0
) -> dict:
    """로컬 백엔드 전용: 요청 바디를 ``offset`` 자리부터 이어 붙인다.

    ``offset`` 은 지금까지 받은 크기와 같아야 한다(다르면 409 + ``received`` — 그 자리부터 다시 보내면 된다).
    md5 는 확정 때 파일을 읽어 확인한다.
    """
    _assert_uploader(username)
    row = await _get_row(model_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Upload not found")
    if row.status != "pending":
        raise HTTPException(status_code=409, detail="Upload already completed")
    storage = get_ai_model_storage()
    if getattr(storage, "presign_put", None) is not None:
        raise HTTPException(
            status_code=400, detail="Direct content upload is only available on the local backend"
        )

    received = await storage.head_size(row.md5) or 0
    if offset != received:
        raise HTTPException(
            status_code=409,
            detail={"message": "offset does not match received bytes", "received": received},
        )
    limit = row.size_bytes - offset
    total = 0

    async def _limited() -> AsyncIterator[bytes]:
        nonlocal total
        async for chunk in stream:
            total += len(chunk)
            if total > limit:
                raise _BodyTooLarge()
            yield chunk

    try:
        await storage.append_stream(row.md5, _limited())
    except _BodyTooLarge:
        # 어디까지 붙었는지 믿을 수 없다 — 처음부터 다시 받는다.
        await storage.delete(row.md5)
        raise HTTPException(status_code=413, detail="Body exceeds declared size") from None
    return {"id": model_id, "received": offset + total}


async def _local_md5(storage, key: str) -> str:
    digest = hashlib.md5()  # noqa: S324 — 무결성 확인용(보안 해시 아님), 앱 · S3 ETag 와 같은 값
    async for chunk in storage.stream(key):
        digest.update(chunk)
    return digest.hexdigest()


async def complete_model_upload(username: str, model_id: str) -> dict:
    """확정 — 실제 크기 · md5 가 선언과 같아야 ``ready``. 멱등."""
    _assert_uploader(username)
    row = await _get_row(model_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Upload not found")
    if row.status == "ready":
        return {"id": model_id, "status": "ready", "md5": row.md5, "size_bytes": row.size_bytes}

    storage = get_ai_model_storage()
    head_etag = getattr(storage, "head_etag", None)
    if head_etag is not None:
        head = await head_etag(row.md5)
        if head is None:
            raise HTTPException(status_code=409, detail="Upload not received yet")
        size, etag = head
        # 단일 PUT 의 ETag 는 md5 다. 멀티파트(`…-N`) · KMS 암호화면 md5 가 아니어서 크기만 본다.
        md5_ok = len(etag) != 32 or etag.lower() == row.md5
    else:
        size = await storage.head_size(row.md5)
        if size is None:
            raise HTTPException(status_code=409, detail="Upload not received yet")
        md5_ok = size == row.size_bytes and await _local_md5(storage, row.md5) == row.md5
    if size != row.size_bytes or not md5_ok:
        raise HTTPException(status_code=422, detail="Uploaded file does not match size/md5")

    async with get_db() as db:
        fresh = (await db.execute(select(AiModel).where(AiModel.id == model_id))).scalar_one()
        fresh.status = "ready"
        fresh.ready_at = now_utc()
    return {"id": model_id, "status": "ready", "md5": row.md5, "size_bytes": row.size_bytes}


async def open_model_content(
    model_id: str, range_header: str | None
) -> tuple[AsyncIterator[bytes], int, int, int, bool]:
    """로컬 백엔드 전용 받기 — (스트림, 시작, 끝, 전체, 부분 응답인가). ``Range: bytes=a-b`` 를 받는다."""
    row = await _get_row(model_id)
    if row is None or row.status != "ready":
        raise HTTPException(status_code=404, detail="AI model not available")
    storage = get_ai_model_storage()
    if getattr(storage, "presign_get", None) is not None:
        raise HTTPException(
            status_code=400, detail="Direct content download is only available on the local backend"
        )
    total = row.size_bytes
    start, end, partial = 0, total - 1, False
    if range_header:
        spec = range_header.strip().lower()
        if not spec.startswith("bytes=") or "," in spec:
            raise HTTPException(status_code=416, detail="Unsupported range")
        first, _, last = spec[len("bytes=") :].partition("-")
        try:
            if first == "":  # 끝에서 N 바이트
                start = max(0, total - int(last))
            else:
                start = int(first)
                end = min(int(last), total - 1) if last else total - 1
        except ValueError:
            raise HTTPException(status_code=416, detail="Unsupported range") from None
        if start > end or start >= total:
            raise HTTPException(status_code=416, detail="Range not satisfiable")
        partial = True
    stream = storage.stream_range(row.md5, start, end)
    return stream, start, end, total, partial
