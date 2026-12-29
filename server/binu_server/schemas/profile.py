"""내 프로필 스키마 — /me, /me/handle, /me/nickname, /handle/suggest."""

from sqlmodel import SQLModel


class ChangeHandleReq(SQLModel):
    handle: str


class ChangeNicknameReq(SQLModel):
    nickname: str


class ChangeBioReq(SQLModel):
    # 빈 문자열을 보내면 bio 삭제(NULL 저장).
    bio: str | None = ""


class ChangePrivacyReq(SQLModel):
    # 비공개 계정 (2026-10-27) — True 면 나를 추가할 때 내 승인(맞추가)이 필요하다.
    is_private: bool


class ModuleSeenReq(SQLModel):
    attached: bool
