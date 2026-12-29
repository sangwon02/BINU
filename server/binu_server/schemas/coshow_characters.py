"""CO-SHOW 캐릭터 보관함 (2026-11-12) — `/coshow/characters` 요청 body."""

from typing import Any

from pydantic import BaseModel, Field

# 원래 AI 그림 PNG(128x128) base64 의 상한. 보통 3~8KB 다.
COSHOW_PREVIEW_MAX = 64 * 1024


class CoshowCharacterIngestReq(BaseModel):
    """`POST /coshow/characters` — CO-SHOW 서버가 `@handle` 앞으로 캐릭터를 보낸다."""

    handle: str = Field(min_length=1, max_length=31)
    pack: dict[str, Any]
    preview_png: str | None = Field(default=None, max_length=COSHOW_PREVIEW_MAX)
