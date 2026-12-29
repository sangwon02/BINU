"""친구 요청 · 차단 · 신고 스키마 — /friends/requests, /blocks, /reports."""

from typing import Annotated, Literal

from pydantic import Field, StringConstraints
from sqlmodel import SQLModel

from binu_server.schemas.ai_reports import ReportText

# 연락처 번호 한 개의 길이 상한 (2026-10-31). 번호 정리(`normalize_phone`)는 하루 한도를 보기 전에
# 돈다 — 아주 긴 값 2000개로 그 앞에서 CPU 를 쓰게 하지 못하게 서비스에 닿기 전에 422 로 막는다.
# 하이픈 · 공백 · +82 가 붙은 휴대폰 번호는 20자를 넘지 않는다.
CONTACT_PHONE_MAX_LENGTH = 32


class AddFriendRequestPayload(SQLModel):
    target_username: str


class ContactsSyncReq(SQLModel):
    """`POST /friends/contacts/sync` (2026-10-30) — 기기 연락처의 휴대폰 번호. 저장하지 않는다."""

    phones: list[Annotated[str, StringConstraints(max_length=CONTACT_PHONE_MAX_LENGTH)]] = Field(
        max_length=2_000
    )


class BlockUserPayload(SQLModel):
    # 차단할 사람 — username 또는 @핸들(대소문자 무시). 친구 요청과 같은 규칙.
    target_username: str


class ReportUserPayload(SQLModel):
    """`POST /reports` (2026-12-10) — 신고할 사람의 username(정확히) · 이유 · 선택 설명."""

    target_username: str = Field(max_length=100)
    reason: Literal["spam", "abuse", "inappropriate", "impersonation", "other"]
    detail: Annotated[ReportText, Field(max_length=300)] | None = None
