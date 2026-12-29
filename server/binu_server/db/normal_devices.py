"""PC 비누 — 한 계정의 연결 기기(휴대폰 + PC 최대 3대) 데이터. 2026-11-24 신설.

기존 정상 채팅 테이블(`normal_identities` · `normal_signed_prekeys` · `normal_one_time_prekeys` ·
`normal_message_queue`)은 **그대로 둔다.** 구형 앱은 지금처럼 계정당 휴대폰 한 대만 안다.
신형 앱과 PC 는 아래 새 테이블로 기기별 주소(user_id, device_id)를 쓴다.

- 휴대폰은 `device_id="phone"` 한 자리다. 신원 키와 prekey 는 기존 테이블 것을 그대로 쓰고,
  여기에는 "이 휴대폰은 신형(normal_md_v2)이다" 라는 등록만 남긴다.
- PC 는 자기 신원 키 · prekey 를 아래 device 테이블에 둔다. 개인키 · 세션 · 본문은 서버에 없다.

전부 create_all 로 새로 만드는 테이블이라 기존 행은 건드리지 않는다.
"""

from datetime import datetime

from sqlalchemy import BigInteger, DateTime, Index, Text, UniqueConstraint
from sqlmodel import Field, SQLModel

from binu_server.helpers import now_utc

PHONE_DEVICE_ID = "phone"


class NormalDevice(SQLModel, table=True):
    __tablename__ = "normal_devices"

    user_id: str = Field(max_length=100, primary_key=True)
    device_id: str = Field(max_length=64, primary_key=True)
    kind: str = Field(max_length=16)  # "phone" | "pc"
    # PC 만. 휴대폰은 normal_identities 의 값을 쓴다.
    identity_pub_base64: str | None = Field(default=None, sa_type=Text)
    # PC 를 승인한 휴대폰 신원 키. 휴대폰 신원이 바뀌면 그 PC 는 더 이상 유효하지 않다.
    approved_by_identity_base64: str | None = Field(default=None, sa_type=Text)
    # 휴대폰 신원 키로 서명한 기기 인증서(base64). 서버는 보관 · 전달만 한다.
    device_certificate: str | None = Field(default=None, sa_type=Text)
    # 인증서에 서명된 만료 시각(ms). 상대가 인증서를 다시 계산해 검증할 때 쓴다.
    certificate_expires_ms: int | None = Field(default=None, sa_type=BigInteger)
    label: str = Field(default="", max_length=64)
    # 등록 · 승인 당시 users.session_epoch. 다른 휴대폰 로그인으로 세대가 바뀌면 무효.
    bound_session_epoch: int = Field(default=0)
    token_hash: str | None = Field(default=None, max_length=64, unique=True)
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    expires_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    revoked_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    last_seen_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))


class DeviceSignedPrekey(SQLModel, table=True):
    """PC 의 signed prekey. 휴대폰은 기존 normal_signed_prekeys 를 쓴다."""

    __tablename__ = "normal_device_signed_prekeys"

    id: int | None = Field(default=None, primary_key=True)
    user_id: str = Field(max_length=100)
    device_id: str = Field(max_length=64)
    key_id: int
    public_key_base64: str = Field(sa_type=Text)
    signature_base64: str = Field(sa_type=Text)
    timestamp_ms: int = Field(sa_type=BigInteger)
    is_current: bool = Field(default=True)
    uploaded_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))

    __table_args__ = (
        Index("idx_device_spk_current", "user_id", "device_id", "is_current"),
        UniqueConstraint("user_id", "device_id", "key_id", name="uq_device_spk_keyid"),
    )


class DeviceOneTimePrekey(SQLModel, table=True):
    """PC 의 one-time prekey. 조회 때 하나씩 DELETE 로 꺼낸다(기존 OPK 와 같은 전략)."""

    __tablename__ = "normal_device_one_time_prekeys"

    id: int | None = Field(default=None, primary_key=True)
    user_id: str = Field(max_length=100)
    device_id: str = Field(max_length=64)
    key_id: int
    public_key_base64: str = Field(sa_type=Text)
    uploaded_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))

    __table_args__ = (
        Index("idx_device_opk", "user_id", "device_id"),
        UniqueConstraint("user_id", "device_id", "key_id", name="uq_device_opk_keyid"),
    )


class PcPairing(SQLModel, table=True):
    """QR 연결 한 번. 2분짜리이고, 승인되면 claim 때 NormalDevice 한 행이 된다(device_id = id).

    claim secret 은 해시만 둔다. QR 에만 있는 비밀값(qr_secret)은 서버에 오지 않는다 —
    approval_capsule 은 그 값으로 잠근 상자라 서버는 열 수 없다.
    """

    __tablename__ = "pc_pairings"

    id: str = Field(max_length=36, primary_key=True)
    pc_identity_pub_base64: str = Field(sa_type=Text)
    pc_pairing_pub_base64: str = Field(sa_type=Text)
    label: str = Field(default="", max_length=64)
    claim_secret_hash: str = Field(max_length=64)
    link_expires_ms: int = Field(sa_type=BigInteger)
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    expires_at: datetime = Field(sa_type=DateTime(timezone=True))
    approved_username: str | None = Field(default=None, max_length=100)
    bound_session_epoch: int | None = Field(default=None)
    phone_identity_pub_base64: str | None = Field(default=None, sa_type=Text)
    phone_pairing_pub_base64: str | None = Field(default=None, sa_type=Text)
    approval_capsule: str | None = Field(default=None, sa_type=Text)
    device_certificate: str | None = Field(default=None, sa_type=Text)
    approved_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    claimed_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))


class DeviceQueueItem(SQLModel, table=True):
    """기기 하나에게 가는 봉투 한 통(서버는 열 수 없다). 7일 보관, 받으면 본문만 지운다.

    받은(ack) 뒤에도 행은 8일 남긴다 — 보내는 쪽이 응답을 못 받아 같은 봉투를 다시 올려도
    (sender, client_envelope_id, 받는 기기) 가 같으면 두 번 넣지 않는다.
    """

    __tablename__ = "normal_device_queue"

    id: int | None = Field(default=None, primary_key=True)
    recipient_user_id: str = Field(max_length=100)
    recipient_device_id: str = Field(max_length=64)
    sender_user_id: str = Field(max_length=100)
    sender_device_id: str = Field(max_length=64)
    client_envelope_id: str = Field(max_length=64)
    delivery_receipt_id: str = Field(max_length=64, unique=True)
    route: str = Field(max_length=16)  # "direct" | "group" | "own"
    group_id: str | None = Field(default=None, max_length=64)
    envelope_base64: str = Field(sa_type=Text)
    queued_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    acked_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))

    __table_args__ = (
        Index("idx_device_queue_recipient", "recipient_user_id", "recipient_device_id", "acked_at"),
        UniqueConstraint(
            "sender_user_id",
            "sender_device_id",
            "client_envelope_id",
            "recipient_user_id",
            "recipient_device_id",
            name="uq_device_queue_submission",
        ),
    )


class NormalReadCursor(SQLModel, table=True):
    """일반 1:1 읽음 커서 — reader 가 peer 와의 대화를 메시지 시각 `up_to_ts`(ms)까지 읽었다. 2026-11-27.

    내 기기끼리(휴대폰 · PC) 안 읽은 수를 맞추고, 상대 PC 가 내가 보낸 메시지의 "1" 을 지우는 데 쓴다.
    휴대폰끼리의 기존 읽음(`/signals` 라이브 전달 + 메모리 재생)은 그대로이고, 이 표는 그 위에 남기는
    값이다. 본문 · 메시지 id 는 없다. 값은 커지기만 한다.
    """

    __tablename__ = "normal_read_cursors"

    reader_user_id: str = Field(max_length=100, primary_key=True)
    peer_user_id: str = Field(max_length=100, primary_key=True)
    up_to_ts: int = Field(sa_type=BigInteger)
    updated_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))

    __table_args__ = (Index("idx_normal_read_cursors_peer", "peer_user_id"),)
