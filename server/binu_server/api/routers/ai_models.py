"""ai_models 라우터: 기기 안 AI 모델 파일(라임이 GGUF) 보관 · 발급.

앱(로그인한 사용자)은 ``GET /ai/model?id=…`` 로 받을 주소를 묻는다. 올리기(예약 · 중계 · 확정)는
허용된 계정만 한다(``services/ai_models.py``). ``/content`` 두 라우트는 presign 이 없는 로컬
백엔드(개발) 전용 중계다.

``/ai/model/current`` 는 지금 쓸 모델 — B200 이 서명한 봉투를 허용된 계정이 올리고, 앱이 받아 앱 안
공개키로 직접 검증한다(``services/ai_model_manifests.py``).
"""

from typing import Any

from fastapi import APIRouter, Body, Header, Query, Request, Response
from fastapi.responses import StreamingResponse

from binu_server.api.deps import get_current_username
from binu_server.schemas.ai_models import MODEL_ID_PATTERN, CreateAiModelUploadPayload
from binu_server.services import ai_model_manifests, ai_models

router = APIRouter()


@router.get("/ai/model")
async def get_ai_model(
    id: str = Query(pattern=MODEL_ID_PATTERN),
    authorization: str | None = Header(default=None),
):
    """앱이 받을 모델 — 크기 · md5 · 받을 주소. 준비된 모델만(없으면 404)."""
    await get_current_username(authorization)
    return await ai_models.get_model_manifest(id)


@router.get("/ai/model/current")
async def get_current_ai_model(
    response: Response,
    authorization: str | None = Header(default=None),
):
    """지금 모델 봉투 ``{v, kid, payload, sig}`` — 저장한 그대로. 앱이 직접 검증한다(없으면 404)."""
    await get_current_username(authorization)
    # 새 봉투를 올리면 바로 보이게 — 중간 캐시가 옛 봉투를 내주지 않게.
    response.headers["Cache-Control"] = "no-store"
    return await ai_model_manifests.current_manifest_envelope()


@router.post("/ai/model/current", status_code=201)
async def publish_current_ai_model(
    envelope: Any = Body(...),
    authorization: str | None = Header(default=None),
):
    """지금 모델 바꾸기(허용된 계정만) — 서명 · payload 를 검증하고, ``seq`` 가 지금보다 커야 한다(409).

    앞서 올린 같은 model id 는 같은 파일(크기 · md5 · sha256)이어야 하고, 가리키는 모델 파일이 ``ready`` 이고 크기 ·
    md5 가 같아야 한다(422). 바디를 직접 검사하려고 ``Any`` 로 받는다.
    """
    username = await get_current_username(authorization)
    return await ai_model_manifests.publish_manifest(username, envelope)


@router.post("/ai/models", status_code=201)
async def create_ai_model_upload(
    body: CreateAiModelUploadPayload,
    authorization: str | None = Header(default=None),
):
    """올리기 예약 → 올릴 곳(presigned PUT 또는 로컬 중계). 같은 파일이 이미 있으면 ``upload: null``."""
    username = await get_current_username(authorization)
    return await ai_models.create_model_upload(username, body)


@router.put("/ai/models/{model_id}/content")
async def upload_ai_model_content(
    model_id: str,
    request: Request,
    offset: int = Query(default=0, ge=0),
    authorization: str | None = Header(default=None),
):
    """로컬 백엔드 전용 중계 올리기 — 바디(raw octet-stream)를 ``offset`` 자리부터 이어 붙인다.

    앞단 nginx 가 요청 하나를 210MB 로 막으므로 업로드 스크립트는 64MB 조각으로 나눠 보낸다.
    """
    username = await get_current_username(authorization)
    return await ai_models.relay_model_upload(username, model_id, request.stream(), offset)


@router.post("/ai/models/{model_id}/complete")
async def complete_ai_model_upload(
    model_id: str,
    authorization: str | None = Header(default=None),
):
    """올리기 확정 — 실제 크기 · md5 가 선언과 같아야 ``ready``. 멱등."""
    username = await get_current_username(authorization)
    return await ai_models.complete_model_upload(username, model_id)


@router.get("/ai/models/{model_id}/content")
async def download_ai_model_content(
    model_id: str,
    authorization: str | None = Header(default=None),
    range_header: str | None = Header(default=None, alias="Range"),
):
    """로컬 백엔드 전용 중계 받기 — ``Range`` 를 받아 이어받기가 된다."""
    await get_current_username(authorization)
    stream, start, end, total, partial = await ai_models.open_model_content(model_id, range_header)
    # X-Accel-Buffering: nginx 가 0.8GB 응답을 디스크 임시 파일에 쌓지 않고 바로 흘려보내게.
    headers = {
        "Content-Length": str(end - start + 1),
        "Accept-Ranges": "bytes",
        "X-Accel-Buffering": "no",
    }
    if partial:
        headers["Content-Range"] = f"bytes {start}-{end}/{total}"
    return StreamingResponse(
        stream,
        status_code=206 if partial else 200,
        media_type="application/octet-stream",
        headers=headers,
    )
