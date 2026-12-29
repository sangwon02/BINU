"""주변 친구 찾기 스키마 — /nearby/code, /nearby/resolve (2026-10-30)."""

from pydantic import Field
from sqlmodel import SQLModel

from binu_server.services.nearby_codes import MAX_RESOLVE


class NearbyResolveReq(SQLModel):
    # 블루투스로 들은 임시 코드들(`~` + 7자). 코드가 아닌 값은 서버가 조용히 무시한다.
    codes: list[str] = Field(min_length=1, max_length=MAX_RESOLVE)
