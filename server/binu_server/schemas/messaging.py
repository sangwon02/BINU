"""메시지/시그널/읽음 영수증 스키마 — /messages, /signals, 읽음 처리."""

from datetime import datetime
from typing import Literal

from pydantic import Field, field_validator
from sqlmodel import SQLModel

# '작성 중' 요청 하나에 실을 수 있는 사람 수. 단톡은 1000명까지라 이보다 크다 — 앱이 이만큼씩 나눠
# 보낸다(2026-10-31 · 예전 주석 "단톡 인원 상한보다 넉넉히" 는 틀렸다). 서버는 받는 사람 묶음마다 따로
# 거른다(`relay_typing`).
TYPING_MAX_PEERS = 100


class ReadReceiptPayload(SQLModel):
    status: str = "read"
    read_at: datetime | None = None
    device_id: str | None = None


class SendMessagePayload(SQLModel):
    """`POST /messages` body · 정상 그룹 legacy 경로 전용.

    Phase 6 (2026-08-03) · media_url · thumbnail_url · mime_type · file_size ·
    view_once · requires_sender_approval · block_capture · block_download 폐기.
    정상채팅 미디어는 · Signal 봉투 (`/messages/send` · message_kind="media-ref")
    로만 · 전송한다. REST `/messages` 는 · 그룹 · text 도 · 400 이라 · 실질 · legacy
    · 방어만 남는다.
    """

    conversation_id: str
    kind: str
    local_id: str | None = None
    text: str | None = None
    ciphertext_body: str | None = None
    body_nonce: str | None = None
    room_key_version: int | None = None
    disappear_mode: str = "none"
    expire_after_sec: int | None = None
    reply_to_message_id: int | None = None


class EditMessagePayload(SQLModel):
    text: str


class PostSignalPayload(SQLModel):
    """`POST /signals` body.

    P2-CD 이후 · 1:1 (정상 · 비밀) · 서버 방 없음 · 따라서 · room 축 · signal · 만
    지원하면 · 1:1 · signal (delete · edit · read_cursor · 등) 이 · 403 (방 없음).
    peer 축을 · 추가로 · 지원한다 · 둘 중 하나 · 필수:
      - `room_id` 있으면 · 그룹 (정상/비밀 그룹) · axis · 기존 · _assert_room_member.
      - `peer_user_id` 있으면 · 1:1 · axis · 친구 검증 후 · peer · 한 명에게 · 전달.
    둘 다 없으면 · 422 (라우터 · post_signal · 에서 · 검증).
    """

    type: str
    local_message_id: str
    room_id: str | None = None
    peer_user_id: str | None = None
    payload: dict | None = None


class TypingPayload(SQLModel):
    """`POST /typing` body — '작성 중' 표시 (2026-10-30). 저장하지 않는 실시간 신호다.

    받는 사람은 앱이 정한다(1:1 은 상대 한 명, 단톡은 멤버 전원) — 서버 방이 없는 단톡(`g_` ·
    `sg_`)도 있어서 방 멤버를 서버가 펼치지 않는다. 관계 게이트는 사람마다 따로 본다.
    """

    peer_user_ids: list[str] = Field(min_length=1, max_length=TYPING_MAX_PEERS)
    # 받는 앱이 어느 방에 표시할지 — 단톡이면 방 id, 방장별 비밀 1:1 이면 방 id(`sd_…`). 일반 1:1 과
    # 옛 비밀 1:1(`sd_` 가 아닌 방)은 없다 — 받는 앱이 보낸 사람 축으로 둔다(보낸 사람이 곧 방이다).
    conversation_id: str | None = Field(default=None, max_length=80)
    # 비밀방 신호면 비밀 규칙(친구 또는 같은 방)으로 게이트를 본다.
    secret: bool = False
    state: Literal["start", "stop"] = "start"
    # 보낸 사람이 고른 마스티콘 — 받는 앱이 그 캐릭터를 작게 그린다. 모르는 값은 None(기본 캐릭터).
    masticon: str | None = None

    @field_validator("masticon", mode="before")
    @classmethod
    def _masticon_is_a_short_id(cls, value: object) -> object:
        """소문자 id(16자 이하)만 싣는다 — 다른 값은 422 가 아니라 None. 표시가 실패해도 신호는 간다."""
        if isinstance(value, str) and 0 < len(value) <= 16 and value.isascii() and value.isalpha():
            return value.lower()
        return None
