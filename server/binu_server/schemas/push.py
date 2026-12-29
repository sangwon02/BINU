"""FCM 푸시 토큰 등록/해제 스키마 — /push/register, /push/unregister (Issue #34)."""

from typing import Literal

from pydantic import Field, field_validator
from sqlmodel import SQLModel

PUSH_LANGUAGES = ("en", "ko")
# 알림음 (2026-10-30) — 앱 `APP_SOUND_IDS` 와 같다(설정에서 고르는 1번 ~ 6번).
PUSH_NOTIFY_SOUNDS = ("1", "2", "3", "4", "5", "6")


class PushTokenRegisterReq(SQLModel):
    # FCM 등록 토큰. 길이 상한이 규정돼 있지 않아 넉넉히 잡는다.
    token: str = Field(min_length=1, max_length=4096)
    platform: Literal["android", "ios"]
    # 앱 SecureStore 의 설치 단위 고유값(RN getOrCreateDeviceId). username 과 함께 upsert 키.
    device_id: str = Field(min_length=1, max_length=64)
    # 알림 문구 언어 (2026-10-24) — 앱 설정의 표시 언어. 옛 앱은 보내지 않는다(None = 한국어).
    language: Literal["en", "ko"] | None = None

    # 알림음 (2026-10-30 · "1" ~ "6") — 그 소리 · 그 소리의 안드로이드 채널로 보낸다. 옛 앱은 보내지
    # 않는다(None = 예전 채널 · 기본음).
    notify_sound: Literal["1", "2", "3", "4", "5", "6"] | None = None

    @field_validator("language", mode="before")
    @classmethod
    def _unknown_language_is_none(cls, value: object) -> object:
        """모르는 값은 422 가 아니라 None(한국어) — 토큰 등록 자체가 실패하면 알림이 끊긴다."""
        return value if value in PUSH_LANGUAGES else None

    @field_validator("notify_sound", mode="before")
    @classmethod
    def _unknown_sound_is_none(cls, value: object) -> object:
        """모르는 값도 None(기본음) — 위 언어와 같은 이유로 422 를 내지 않는다."""
        return value if value in PUSH_NOTIFY_SOUNDS else None


class PushTokenUnregisterReq(SQLModel):
    device_id: str = Field(min_length=1, max_length=64)


class PushBadgeReq(SQLModel):
    """앱이 지금 아이콘에 띄운 안읽음 수 (2026-10-20). 비밀채팅은 빼고 센다."""

    device_id: str = Field(min_length=1, max_length=64)
    count: int = Field(ge=0, le=99_999)


class LiveActivityTokenReq(SQLModel):
    """아이폰 Live Activity 토큰 (2026-10-23).

    ``activity_id`` 가 없으면 push-to-start 토큰, 있으면 그 편지 Live Activity 의 update 토큰.
    토큰은 APNs 가 준 바이트를 16진수로 바꾼 문자열이다.
    """

    device_id: str = Field(min_length=1, max_length=64)
    token: str = Field(min_length=1, max_length=4096)
    activity_id: str | None = Field(default=None, min_length=1, max_length=100)


class LiveActivitySyncReq(SQLModel):
    """이 기기에 지금 떠 있는 편지 Live Activity 들 — 목록에 없는 것은 서버가 잊는다."""

    device_id: str = Field(min_length=1, max_length=64)
    active_ids: list[str] = Field(default_factory=list, max_length=64)
