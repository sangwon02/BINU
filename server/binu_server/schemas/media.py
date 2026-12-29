"""대용량 미디어 presigned 업로드 스키마 — /media/uploads.

Phase 6 (2026-08-03) · 보호 미디어 승인 스키마 (`MediaAccessRequestPayload` ·
`MediaAccessDecisionPayload`) 폐기 · 관련 라우터 · 서비스 · 모델과 · 함께 삭제.
"""

from sqlmodel import SQLModel


class CreateMediaUploadPayload(SQLModel):
    """대용량 blob 업로드 예약. file_size 는 클라가 올릴 **암호문** 크기(bytes)."""

    conversation_id: str
    file_size: int
