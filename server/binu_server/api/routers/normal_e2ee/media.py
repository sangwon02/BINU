"""정상 채팅 첨부 CDN 티켓 (`/media/*`) — Phase 1 M8.

- POST /media/upload_ticket: attachment_id + upload_url(TTL 5분) 발급.
  local backend 는 `/media/upload/{attachment_id}` PUT 경로를 그대로 쓴다
  (서명 URL 시늉만 하는 개발용). s3 backend 는 boto3 presign 을 쓴다.
- PUT  /media/upload/{attachment_id}: local backend 전용 raw bytes 수신.
- GET  /media/download/{attachment_id}: 307 로 CDN 다운로드 URL 로 리디렉트.
- DELETE /media/{attachment_id}: 소유자만 삭제.
"""

import os
import time
import uuid

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import RedirectResponse
from sqlalchemy import select

from binu_server.api.routers.normal_devices import me_or_pc
from binu_server.db import session as _db_session
from binu_server.db.normal_e2ee import MediaAttachment
from binu_server.helpers import now_utc
from binu_server.schemas.normal_e2ee import MediaUploadTicketReq
from binu_server.storage import get_media_storage

router = APIRouter()

_UPLOAD_TTL_SEC = 5 * 60  # 5분


def _presign_download(attachment_id: str) -> str:
    """스토리지 백엔드에 맞춰 signed download URL 발급 시늉.

    local: 서버 라우터가 처리하는 상대 경로. s3: boto3 presign — 실 구현은
    운영 시 `BINU_S3_BUCKET` 를 세팅한 뒤 활성.
    """
    backend = os.getenv("BINU_MEDIA_BACKEND", "local").lower()
    if backend == "s3":
        try:
            import boto3  # type: ignore
        except Exception:  # noqa: BLE001
            return f"/media/download/{attachment_id}?fallback=1"
        bucket = os.getenv("BINU_S3_BUCKET")
        prefix = os.getenv("BINU_S3_PREFIX", "media")
        if not bucket:
            return f"/media/download/{attachment_id}?fallback=1"
        client = boto3.client("s3", region_name=os.getenv("AWS_REGION"))
        return client.generate_presigned_url(
            "get_object",
            Params={"Bucket": bucket, "Key": f"{prefix}/{attachment_id}"},
            ExpiresIn=_UPLOAD_TTL_SEC,
        )
    # local 백엔드: 상대 경로 반환. `ts` 는 만료 힌트(실제 서명 없음 — 개발용).
    return f"/media/blob/{attachment_id}?ts={int(time.time()) + _UPLOAD_TTL_SEC}"


def _presign_upload(attachment_id: str) -> str:
    backend = os.getenv("BINU_MEDIA_BACKEND", "local").lower()
    if backend == "s3":
        try:
            import boto3  # type: ignore
        except Exception:  # noqa: BLE001
            return f"/media/upload/{attachment_id}"
        bucket = os.getenv("BINU_S3_BUCKET")
        prefix = os.getenv("BINU_S3_PREFIX", "media")
        if not bucket:
            return f"/media/upload/{attachment_id}"
        client = boto3.client("s3", region_name=os.getenv("AWS_REGION"))
        return client.generate_presigned_url(
            "put_object",
            Params={"Bucket": bucket, "Key": f"{prefix}/{attachment_id}"},
            ExpiresIn=_UPLOAD_TTL_SEC,
        )
    return f"/media/upload/{attachment_id}"


@router.post("/media/upload_ticket", status_code=201)
async def upload_ticket(
    body: MediaUploadTicketReq, authorization: str | None = Header(default=None)
):
    """Phase 6 (2026-08-03) · body 축소 · size 만 · content_type 제거.

    티켓은 storage_key + presigned URL 만 발급. 실제 저장된 byte 수는 PUT
    (upload_blob) 이 확정하면 `bytes_stored` 로 기록.
    """
    caller = await me_or_pc(authorization)
    # size 는 · Pydantic 이 · 이미 · MEDIA_MAX_TOTAL_BYTES gate · 검증 · 서버는 · 저장하지 않는다
    # (클라 선언 · 검증 · 후 · 폐기). 실 저장 byte 수는 · PUT 확정 시 · 기록.
    _ = body.size
    attachment_id = uuid.uuid4().hex
    storage_key = attachment_id
    async with _db_session.AsyncSessionLocal() as session:
        session.add(
            MediaAttachment(
                attachment_id=attachment_id,
                owner_user_id=caller,
                storage_key=storage_key,
                created_at=now_utc(),
            )
        )
        await session.commit()
    return {
        "attachment_id": attachment_id,
        "upload_url": _presign_upload(attachment_id),
        "ttl_seconds": _UPLOAD_TTL_SEC,
    }


@router.put("/media/upload/{attachment_id}")
async def upload_blob(
    attachment_id: str,
    request: Request,
    authorization: str | None = Header(default=None),
):
    """local backend 용 raw bytes 업로드 (S3 presign 을 대신).

    Phase 6 (2026-08-03) · 저장 완료 시 실제 byte 수를 `bytes_stored` 에 기록.
    감사 · TTL 정리 루프의 정합 판단에 쓴다. MIME/원본크기는 여전히 서버 미보유.
    """
    caller = await me_or_pc(authorization)
    async with _db_session.AsyncSessionLocal() as session:
        row = (
            await session.execute(
                select(MediaAttachment).where(MediaAttachment.attachment_id == attachment_id)
            )
        ).scalar_one_or_none()
        if row is None:
            raise HTTPException(status_code=404, detail="ticket not found")
        if row.owner_user_id != caller:
            raise HTTPException(status_code=403, detail="not owner")
    body = await request.body()
    storage = get_media_storage()
    await storage.save(attachment_id, body)
    # bytes_stored · 저장 성공 후 · 갱신. commit 실패해도 · blob 은 남지만 · 이후
    # TTL 루프가 · created_at 기준 · 정리한다 (best-effort · 정합 보조 필드).
    async with _db_session.AsyncSessionLocal() as session:
        row = (
            await session.execute(
                select(MediaAttachment).where(MediaAttachment.attachment_id == attachment_id)
            )
        ).scalar_one_or_none()
        if row is not None:
            row.bytes_stored = len(body)
            await session.commit()
    return {"status": "ok", "bytes": len(body)}


@router.get("/media/download/{attachment_id}")
async def download_redirect(
    attachment_id: str, authorization: str | None = Header(default=None)
):
    await me_or_pc(authorization)
    async with _db_session.AsyncSessionLocal() as session:
        row = (
            await session.execute(
                select(MediaAttachment).where(MediaAttachment.attachment_id == attachment_id)
            )
        ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="attachment not found")
    return RedirectResponse(
        url=_presign_download(attachment_id), status_code=307
    )


@router.get("/media/blob/{attachment_id}")
async def download_blob(
    attachment_id: str, authorization: str | None = Header(default=None)
):
    """local backend fallback — 실제 blob 을 스트리밍한다.

    Phase 6 (2026-08-03) · 서버가 MIME 을 · 알지 못한다 (content_type 폐기). blob
    은 항상 opaque 봉인 봉투 (application/octet-stream) 로 · 내려간다. 클라가
    · 봉투 안의 · MediaBody 에서 · 실제 MIME 을 · 복원.
    """
    await me_or_pc(authorization)
    storage = get_media_storage()
    try:
        data = await storage.load(attachment_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="blob not stored") from exc
    from fastapi.responses import Response

    return Response(content=data, media_type="application/octet-stream")


@router.delete("/media/{attachment_id}")
async def delete_attachment(
    attachment_id: str, authorization: str | None = Header(default=None)
):
    caller = await me_or_pc(authorization)
    async with _db_session.AsyncSessionLocal() as session:
        row = (
            await session.execute(
                select(MediaAttachment).where(MediaAttachment.attachment_id == attachment_id)
            )
        ).scalar_one_or_none()
        if row is None:
            raise HTTPException(status_code=404, detail="attachment not found")
        if row.owner_user_id != caller:
            raise HTTPException(status_code=403, detail="not owner")
        await session.delete(row)
        await session.commit()
    storage = get_media_storage()
    try:
        await storage.delete(attachment_id)
    except Exception:  # noqa: BLE001
        # best-effort — 스토리지가 이미 지웠거나 없어도 삭제 flow 는 성공.
        pass
    return {"status": "ok"}
