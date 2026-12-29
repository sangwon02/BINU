"""Signal-Protocol(정상 채팅) E2EE 서버 상태 — Phase 1 M8.

`docs/PROTOCOL_SPEC.md` §13 의 서버 API contract 를 뒷받침하는 데이터.
서버는 **어떤 필드도 평문 열람 불가** — identity/prekey 는 앱이 만든 공개키
raw bytes 를 base64 로 저장하고, 메시지 큐는 OuterEnvelope 를 opaque 하게
보관·라우팅만 한다. 그룹 멤버십은 추적하되 seed/K_S 등 sender key 재료는
서버가 절대 보지 못한다.

레거시 secret-chat 1:1 테이블 (SecretConversationKey · PerSenderKey) 은 P2-CD
Step 2 에서 폐기됐다. 남은 SecretGroup* 는 그대로 유지 — Phase 1 은 additive.
"""

from datetime import datetime

from sqlalchemy import BigInteger, DateTime, Index, Text, UniqueConstraint
from sqlmodel import Field, SQLModel

from binu_server.db.session import (  # noqa: F401  -- 재export 호환
    ROOM_ID_MAX_LENGTH,
    Base,
)


def _now_utc() -> datetime:
    # datetime.now(timezone.utc) 를 여러 곳에서 쓰지 않도록 로컬 헬퍼.
    from datetime import timezone

    return datetime.now(timezone.utc)


# -------------------------------------------------------------------------
# Identity · Prekey
# -------------------------------------------------------------------------


class NormalIdentity(SQLModel, table=True):
    """앱이 X3DH 용으로 발급한 identity public key. (user_id 는 users.username 을 참조하되
    별도 테이블로 격리해 secret-chat 세계와 뒤섞이지 않도록 한다)."""

    __tablename__ = "normal_identities"

    user_id: str = Field(max_length=100, primary_key=True)
    identity_pub_base64: str = Field(sa_type=Text)
    registered_at: datetime = Field(default_factory=_now_utc, sa_type=DateTime(timezone=True))
    updated_at: datetime = Field(default_factory=_now_utc, sa_type=DateTime(timezone=True))


class NormalModuleIdentity(SQLModel, table=True):
    """Option B 하드웨어 모듈이 발급한 Ed25519 identity public key.

    폰 identity_pub (NormalIdentity) 과 별개 — K_author 원거리 릴레이 (KAUTHOR_ACCEPT)
    에서 저자 폰이 저자 **모듈** 의 identity_priv 로 서명한다. 검증측 (수신자 폰) 은
    저자 모듈의 identity_pub 을 알아야 하고, 서버가 이 pub 을 중계 저장한다.

    Phase 2 · 2026-07-26 신설. Bootstrap 은 각 폰이 자기 모듈 pub 을 BLE (op 0x33)
    로 읽어 이 엔드포인트에 upsert. 검증측은 GET 으로 조회 · KAUTHOR_ACCEPT payload
    에 넣는다.
    """

    __tablename__ = "normal_module_identities"

    user_id: str = Field(max_length=100, primary_key=True)
    module_identity_pub_base64: str = Field(sa_type=Text)
    uploaded_at: datetime = Field(default_factory=_now_utc, sa_type=DateTime(timezone=True))


class SignedPrekey(SQLModel, table=True):
    """서명된 prekey — 최신 1개만 is_current=True. 이전 것도 48h 유지(§12).

    upload 시 이전 current 는 is_current=False 로 낮추고 새 행을 삽입한다.
    """

    __tablename__ = "normal_signed_prekeys"

    id: int | None = Field(default=None, primary_key=True)
    user_id: str = Field(max_length=100, index=True, foreign_key="normal_identities.user_id")
    key_id: int  # 앱이 관리하는 monotonic id (per user)
    public_key_base64: str = Field(sa_type=Text)
    signature_base64: str = Field(sa_type=Text)
    timestamp_ms: int = Field(sa_type=BigInteger)
    is_current: bool = Field(default=True)
    uploaded_at: datetime = Field(default_factory=_now_utc, sa_type=DateTime(timezone=True))

    __table_args__ = (
        Index("idx_signed_prekey_user_current", "user_id", "is_current"),
        UniqueConstraint("user_id", "key_id", name="uq_signed_prekey_user_keyid"),
    )


class OneTimePrekey(SQLModel, table=True):
    """1회용 prekey. 정상 flow 는 GET 시 atomic 하게 **DELETE** 로 pop.

    consumed 컬럼은 감사/디버깅용 tombstone 을 남기고 싶을 때 사용할 수 있으나,
    본 구현은 **DELETE 전략**을 채택한다 (spec 도 pop 이 명시). 재사용 방지 및
    저장공간 회수 관점에서 삭제가 더 안전 — 남겨두는 것보다 사이드채널이 적다.
    """

    __tablename__ = "normal_one_time_prekeys"

    id: int | None = Field(default=None, primary_key=True)
    user_id: str = Field(max_length=100, index=True, foreign_key="normal_identities.user_id")
    key_id: int  # 앱이 관리하는 id (upload 시 중복 거부)
    public_key_base64: str = Field(sa_type=Text)
    consumed: bool = Field(default=False)  # DELETE 전략이므로 실제로는 항상 False
    uploaded_at: datetime = Field(default_factory=_now_utc, sa_type=DateTime(timezone=True))

    __table_args__ = (
        Index("idx_one_time_prekey_user", "user_id"),
        UniqueConstraint("user_id", "key_id", name="uq_one_time_prekey_user_keyid"),
    )


# -------------------------------------------------------------------------
# Sealed Sender · Message Queue
# -------------------------------------------------------------------------


class MessageQueue(SQLModel, table=True):
    """OuterEnvelope opaque byte queue (per-recipient).

    서버는 envelope_base64 를 **절대 decode 하지 않는다**. queued_at + ttl_ms
    로 TTL(7일 · 2026-10-20 까지는 48h) 을 계산하고, WS ack 로 delivery_receipt_id 가
    오면 삭제한다.
    """

    __tablename__ = "normal_message_queue"

    id: int | None = Field(default=None, primary_key=True)
    recipient_id: str = Field(max_length=100, index=True)
    envelope_base64: str = Field(sa_type=Text)
    delivery_receipt_id: str = Field(max_length=64, unique=True, index=True)
    queued_at: datetime = Field(default_factory=_now_utc, sa_type=DateTime(timezone=True))
    ttl_ms: int = Field(default=7 * 24 * 60 * 60 * 1000, sa_type=BigInteger)
    # Phase 1 M9 · Option B · roomId opaque relay 용. 서버 · decode 하지 않음.
    # 정상 채팅 은 · null · 비밀 채팅 은 · "r_xxxxxxxx" 형식.
    # SKDM fan-out (`normal_e2ee/groups.py::sender_key_dist`) 은 여기에 그룹 ID
    # (`g_<hex64>` 66자 · `sg_<hex64>` 67자) 를 싣는다 — 기존 max_length=64 로는
    # Postgres 에서 truncation. rooms.id 와 같은 폭(80)으로 맞춘다.
    conversation_id: str | None = Field(default=None, max_length=ROOM_ID_MAX_LENGTH)
    # Phase 1 · Envelope 스키마 재설계 (2026-08-02) · Sealed Sender (Phase 8) 대비 자리.
    #
    # sender_hint · UI 힌트/디버그 용도만 · 서버 로직 · 인증 판단 · 절대 · 사용 안 함.
    #   Phase 8 Sealed Sender 도입 후 · 이 값 · 항상 · NULL · 통일 예정. 지금은
    #   클라이언트가 자기 self user_id · 힌트로 · 실을 수 있으나 · 서버는 · 검증·
    #   저장·중계만 · 하고 · 접근 제어에 · 사용하지 않는다.
    #
    # message_kind · 'text' | 'signal' | 'author-key' | 'media-ref' · 서버는 · opaque
    #   라우팅 hint 로만 사용 가능 · 봉투 내용을 · decode 하지 않는다.
    sender_hint: str | None = Field(default=None, max_length=100)
    message_kind: str | None = Field(default=None, max_length=20)

    __table_args__ = (Index("idx_msg_queue_recipient_queued", "recipient_id", "queued_at"),)


# -------------------------------------------------------------------------
# Normal Group (P2-B 폐기 · 2026-08-03)
#
# `NormalGroup` · `NormalGroupMember` 는 봉인 GroupState (`db.models.Group`)
# 로 이관됐다. 서버는 그룹 멤버 목록 · owner_id 를 알지 않으며 · encrypted
# blob 만 opaque 로 보관한다.
#
# SKDM 릴레이 라우터 (`api/routers/normal_e2ee/groups.py::sender_key_dist`)
# 는 여전히 groupId 로 큐잉하되 · 멤버 확인 로직은 봉인 blob 을 열지 못하는
# 서버 특성상 클라가 계산한 recipient 리스트를 그대로 fanout 한다 (신뢰
# 경계는 이미 클라이언트 · Sealed Sender / X3DH · 로 넘어감).
# -------------------------------------------------------------------------


# -------------------------------------------------------------------------
# Delivery Token — 스팸 방어
# -------------------------------------------------------------------------


class DeliveryToken(SQLModel, table=True):
    """수신자(for_user_id) 가 발급 → 발신 후보에게 배포되는 opaque bearer token.

    /messages/send 는 이 token 이 있어야 큐잉 허용. revoked=True 이면 거부.
    token_hex 는 32B random → 64 hex 자.
    """

    __tablename__ = "normal_delivery_tokens"

    id: int | None = Field(default=None, primary_key=True)
    token_hex: str = Field(max_length=128, unique=True, index=True)
    for_user_id: str = Field(max_length=100, index=True)
    revoked: bool = Field(default=False)
    issued_at: datetime = Field(default_factory=_now_utc, sa_type=DateTime(timezone=True))


# -------------------------------------------------------------------------
# Media Attachment — CDN presigned ticket
# -------------------------------------------------------------------------


class MediaAttachment(SQLModel, table=True):
    """일반 채팅용 미디어 첨부 — 클라가 E2E 로 암호화한 blob 을 CDN(local/s3)에 올린다.

    attachment_id 는 uuid4().hex (§5.1 storage 규약과 동일 형식). storage_key
    는 backend 별 실제 키(local: media_id, s3: prefix + media_id).

    Phase 6 (2026-08-03) · 서버가 관찰 가능한 필드를 축소했다:
      - `size` (클라 선언 평문 크기) 삭제 · 정보 없이 storage backend 만 알면 된다.
      - `content_type` (평문 MIME) 삭제 · 봉인 봉투 안에만 존재해야 한다.
      - `bytes_stored` 신설 · 업로드 완료 시 실제 저장된 암호문 byte 수 (감사 · 정리
        루프의 정합 판단용). MIME/원본크기와 무관.
    """

    __tablename__ = "normal_media_attachments"

    id: int | None = Field(default=None, primary_key=True)
    attachment_id: str = Field(max_length=64, unique=True, index=True)
    owner_user_id: str = Field(max_length=100, index=True)
    storage_key: str = Field(sa_type=Text)
    # 감사 · TTL 검증용 · PUT 완료 시 갱신. 티켓만 발급되고 upload 가 없으면 NULL.
    bytes_stored: int | None = Field(default=None, sa_type=BigInteger)
    created_at: datetime = Field(default_factory=_now_utc, sa_type=DateTime(timezone=True))


# -------------------------------------------------------------------------
# 복구 요청 보관 (2026-11-11)
# -------------------------------------------------------------------------


class PendingRelaySignal(SQLModel, table=True):
    """상대가 접속해 있지 않아 바로 전하지 못한 복구 요청 — 다음 접속 때 전한다.

    단톡 키 재요청(`sender_key_dist_request`)과 1:1 세션 재설정 요청(`session_reset_request`)은
    예전엔 상대 소켓이 없으면 그냥 버렸다. 모두가 한꺼번에 앱을 켜는 동안 요청이 사라져 단톡
    메시지를 영영 못 여는 일이 생겼다(운영 2026-11-11). 프레임 모양은 그대로 보관해 옛 앱도
    그대로 받는다. 서버는 내용을 해석하지 않는다(사용자 id · 그룹 id 만 있다).

    같은 요청(`dedup_key`)은 한 줄로 합치고, 7일이 지나면 버린다.
    """

    __tablename__ = "normal_pending_relay_signals"
    __table_args__ = (
        UniqueConstraint("recipient_id", "dedup_key", name="uq_pending_relay_recipient_key"),
    )

    id: int | None = Field(default=None, primary_key=True)
    recipient_id: str = Field(max_length=100, index=True)
    dedup_key: str = Field(max_length=255)
    payload_json: str = Field(sa_type=Text)
    created_at: datetime = Field(default_factory=_now_utc, sa_type=DateTime(timezone=True))
