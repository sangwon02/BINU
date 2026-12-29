"""PC 비누 · 연결 기기 API 요청 본문."""

from pydantic import BaseModel, Field

# 기존 정상 채팅 스키마와 같은 상한 — base64 공개키는 수십 자지만 여유를 둔다.
_KEY_MAX = 2048


class PhoneDeviceRegisterReq(BaseModel):
    """신형 휴대폰이 "나는 기기별 주소를 안다(normal_md_v2)" 고 등록한다.

    identity 는 이미 `/identity/register` 로 올린 값과 같아야 한다 — 다르면 앱의 신원 키가
    아직 서버와 맞지 않은 상태라 등록을 받지 않는다.
    """

    identity_pub_base64: str = Field(min_length=1, max_length=_KEY_MAX)


class DeviceListsReq(BaseModel):
    """단톡 발송 전에 멤버들의 기기 목록을 한 번에 받는다."""

    user_ids: list[str] = Field(min_length=1, max_length=64)


class PcPairingStartReq(BaseModel):
    """PC 가 QR 을 띄우기 전에 부른다. 공개키 두 개(신원 · 연결용 임시 키)와 PC 이름."""

    pc_identity_pub_base64: str = Field(min_length=1, max_length=_KEY_MAX)
    pc_pairing_pub_base64: str = Field(min_length=1, max_length=_KEY_MAX)
    label: str = Field(default="", max_length=64)


class PcPairingApproveReq(BaseModel):
    """휴대폰이 QR 을 읽고 사용자가 승인했을 때. 인증서는 휴대폰 신원 키 서명(base64)."""

    phone_pairing_pub_base64: str = Field(min_length=1, max_length=_KEY_MAX)
    approval_capsule: str = Field(min_length=1, max_length=4096)
    device_certificate: str = Field(min_length=1, max_length=_KEY_MAX)


class PcPairingClaimReq(BaseModel):
    claim_secret: str = Field(min_length=1, max_length=128)


class DeviceEnvelope(BaseModel):
    recipient_user_id: str = Field(min_length=1, max_length=100)
    recipient_device_id: str = Field(min_length=1, max_length=64)
    client_envelope_id: str = Field(min_length=1, max_length=64)
    route: str = Field(pattern="^(direct|group|own)$")
    # 일반 단톡 id 는 g_ + 64자(66자) — 큐 표의 같은 이름 열(64자)에는 넣지 않는다(봉투 안에 방 id 가 있다).
    group_id: str | None = Field(default=None, max_length=67)
    envelope_base64: str = Field(min_length=1, max_length=1024 * 128)  # 기존 봉투와 같은 상한


class DeviceEnvelopeBatchReq(BaseModel):
    """한 메시지를 받는 기기들 몫 봉투 묶음. 받는 사람마다 보낼 때 본 기기 목록 etag 를 같이 낸다 —
    그 사이 PC 가 연결 · 해제됐으면 409 devices_changed 로 돌려보내 새 목록으로 다시 만들게 한다."""

    device_set_etags: dict[str, str] = Field(max_length=65)
    envelopes: list[DeviceEnvelope] = Field(min_length=1, max_length=32)
