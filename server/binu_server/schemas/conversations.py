"""대화/방 스키마 — 정책, 그룹 CRUD.

P2-CD Step 2 · 비밀 1:1 (SecretConversationKeyPayload · PerSenderKeyPutPayload)
과 1:1 DM 생성 (CreateDirectConversationPayload · CopresencePayload) 스키마는
폐기됐다. K_author 는 peer 축으로 재설계 · Step 3 에서 신 스키마를 도입한다.
"""

from pydantic import Field
from sqlmodel import SQLModel


class ConversationPolicyPayload(SQLModel):
    disappearing_enabled: bool = False
    default_disappear_after_sec: int | None = Field(default=None, ge=1)
    read_receipt_enabled: bool = True
    tap_to_reveal_enabled: bool = False
    screen_lock_required: bool = False
    block_capture: bool = False
    block_download: bool = False


# ---------------------------------------------------------------------------
# 그룹방 (conversation_type == "group") payloads
# ---------------------------------------------------------------------------


class CreateGroupConversationPayload(SQLModel):
    # Group ID · 클라이언트 발급 · 시그널 Groups V2 정합 (2026-08-05):
    #   - 256-bit (32B · hex 64자) · groupMasterKey 로부터 HKDF-SHA256 파생
    #   - 서버는 · master key 절대 안 봄 · Group ID · 저장만
    #   - 계약: docs/GROUP_ID_SIGNAL_PARITY.md
    # 형식: `g_<64 hex>` (정상 그룹 · 66자) · `sg_<64 hex>` (비밀 그룹 · 67자).
    # P2-E · 비밀 그룹 · 정상 그룹 흐름 재사용 · prefix 만 · sg_.
    # 서버 발급 (_gen_room_id) 은 폐기됨. 앱이 · pre-generated · id 제공.
    id: str = Field(
        min_length=66,
        max_length=69,
        pattern=r"^(?:g|sg|sg_e)_[0-9a-f]{64}$",
    )
    title: str = Field(min_length=1, max_length=255)
    # 생성 시 함께 초대할 username 목록. 비워두면 생성자 단독 방.
    member_usernames: list[str] = Field(default_factory=list)
    max_members: int | None = Field(default=None, ge=2, le=1000)


class AddMembersPayload(SQLModel):
    usernames: list[str] = Field(min_length=1)


class TransferOwnerPayload(SQLModel):
    new_owner_username: str = Field(min_length=1, max_length=100)


class GrantAdminsPayload(SQLModel):
    usernames: list[str] = Field(min_length=1)


class UpdateNoticePayload(SQLModel):
    notice: str | None = None


class UpdateGroupInfoPayload(SQLModel):
    title: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=2000)
    image_url: str | None = Field(default=None, max_length=500)


class UpdateGroupSettingsPayload(SQLModel):
    is_owner_only_post: bool | None = None
    max_members: int | None = Field(default=None, ge=2, le=1000)


class CreateInvitePayload(SQLModel):
    # 기본 7일(604800초). None 으로 보내면 무기한.
    expires_in_seconds: int | None = Field(default=604800, ge=60)


class JoinByInvitePayload(SQLModel):
    invite_token: str = Field(min_length=1, max_length=64)
