"""기기 안 AI 모델 파일 스키마 — /ai/models, /ai/model."""

from pydantic import BaseModel, Field

# 앱 레지스트리의 모델 id(예: ``qwen3.5-0.8b-q8_0``). 경로 · 키에 그대로 쓰이므로 좁게.
MODEL_ID_PATTERN = r"^[a-z0-9][a-z0-9._-]{0,63}$"
MD5_PATTERN = r"^[0-9a-f]{32}$"
# S3 단일 PUT 천장(5GiB)보다 낮게 — 이 앱의 모델은 1~2GB 대다.
AI_MODEL_MAX_BYTES = 4 * 1024**3


class CreateAiModelUploadPayload(BaseModel):
    """모델 파일 올리기 예약. 크기 · md5 는 올릴 파일 그대로(완료 때 서버가 맞춰 본다)."""

    id: str = Field(pattern=MODEL_ID_PATTERN)
    size_bytes: int = Field(gt=0, le=AI_MODEL_MAX_BYTES)
    md5: str = Field(pattern=MD5_PATTERN)
