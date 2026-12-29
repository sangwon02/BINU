"""media_uploads 라우터: 대용량 미디어 blob presigned 업로드/다운로드.

비밀채팅 대용량 동영상용. blob 은 클라이언트가 E2E 암호화해 presigned URL 로
스토리지에 직접 올린다 — 서버는 예약/확정/다운로드 URL 발급만 한다.
``/content`` 두 라우트는 presign 이 없는 로컬 백엔드(개발/테스트) 전용 중계다.

경로가 3세그먼트(``/media/uploads/{id}/…``)라 기존 ``/media/{media_id}``
(2세그먼트)와 충돌하지 않는다.
"""

from fastapi import APIRouter, Header, Request
from fastapi.responses import StreamingResponse

from binu_server.api.deps import manager
from binu_server.api.routers.normal_devices import me_or_pc
from binu_server.schemas import CreateMediaUploadPayload

router = APIRouter()


@router.post("/media/uploads", status_code=201)
async def create_media_upload(
    body: CreateMediaUploadPayload,
    authorization: str | None = Header(default=None),
):
    """대용량 blob 업로드 예약 → ``media_id`` + 업로드 목적지(presigned PUT) 반환.

    ``file_size`` 는 클라가 올릴 **암호문** 크기(bytes, ≤ 5GiB = S3 단일 PUT 천장). 인가는
    ``conversation_id`` 방 멤버십. 업로드 완료 후 ``…/complete`` 로 확정해야
    다운로드가 열린다.
    """
    username = await me_or_pc(authorization)
    return await manager.create_media_upload(username, body)


@router.put("/media/uploads/{media_id}/content")
async def upload_media_content(
    media_id: str,
    request: Request,
    authorization: str | None = Header(default=None),
):
    """로컬 백엔드 전용 중계 업로드 — 요청 바디(raw octet-stream)를 그대로 저장."""
    username = await me_or_pc(authorization)
    return await manager.relay_media_upload(username, media_id, request.stream())


@router.post("/media/uploads/{media_id}/complete")
async def complete_media_upload(
    media_id: str,
    authorization: str | None = Header(default=None),
):
    """업로드 확정 — 실제 저장 크기가 선언 크기와 일치해야 ``ready``. 멱등."""
    username = await me_or_pc(authorization)
    return await manager.complete_media_upload(username, media_id)


@router.get("/media/uploads/{media_id}/download-url")
async def get_media_download_url(
    media_id: str,
    authorization: str | None = Header(default=None),
):
    """다운로드 URL 발급 — 업로드 시 선언된 방의 멤버만. presigned GET(10분)."""
    username = await me_or_pc(authorization)
    return await manager.get_media_download_url(username, media_id)


@router.get("/media/uploads/{media_id}/content")
async def download_media_content(
    media_id: str,
    authorization: str | None = Header(default=None),
):
    """로컬 백엔드 전용 중계 다운로드 — blob 을 스트리밍으로 흘려보낸다."""
    username = await me_or_pc(authorization)
    stream, size = await manager.open_media_content(username, media_id)
    return StreamingResponse(
        stream,
        media_type="application/octet-stream",
        headers={"Content-Length": str(size)},
    )
