from datetime import datetime, timezone

from pydantic import ConfigDict
from sqlalchemy import (
    JSON,
    BigInteger,
    Column,
    DateTime,
    Index,
    LargeBinary,
    Text,
    UniqueConstraint,
    false,
    text,
)
from sqlmodel import Field, Relationship, SQLModel

from binu_server.db.session import (  # noqa: F401  -- 기존 소비자(models.Base) 호환 위해 재노출
    ROOM_ID_MAX_LENGTH,
    Base,
)


def now_utc():
    return datetime.now(timezone.utc)


# updated_at(onupdate) 컬럼은 SQLModel Field 에 단축문법이 없어 sa_column 으로 보존한다.
def _updated_at_column() -> Column:
    return Column(DateTime(timezone=True), default=now_utc, onupdate=now_utc)


# Legacy auth/friends tables stay intact.
class User(SQLModel, table=True):
    __tablename__ = "users"

    username: str = Field(max_length=100, primary_key=True)
    password: str = Field(max_length=255)
    nickname: str | None = Field(default="", max_length=100)
    # 회원가입 SMS 인증으로 검증된 휴대폰 번호(숫자만). 레거시 행 호환 위해 nullable.
    # 유니크는 앱 로직 + Postgres 부분 유니크 인덱스(idx_user_phone_unique)로 보장한다
    # (sqlite 테스트에서 다중 NULL 충돌을 피하려고 컬럼 자체엔 unique 를 걸지 않는다).
    phone: str | None = Field(default=None, max_length=20, index=True)
    # 공개 식별자 `@handle` (인스타식). 레거시 행 호환 위해 nullable, 유니크는
    # phone 과 동일하게 부분 유니크 인덱스(idx_user_handle_unique)로 보장한다.
    handle: str | None = Field(default=None, max_length=30)
    handle_changed_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    # 상태 메시지(bio) — 인스타식, 사용자 자유 입력. 최대 200자.
    bio: str | None = Field(default=None, max_length=200)
    # 프로필 사진 URL (서버 정적 디렉토리의 상대 경로 + cache-busting ?v=ts).
    profile_image_url: str | None = Field(default=None, max_length=500)
    extra: str | None = Field(default="", sa_type=Text)
    # 단일 세션 정책(2026-09-08) · 로그인 세대.
    #
    # 로그인이 성공할 때마다 +1 하고, 그때 발급한 JWT 의 `ses` 클레임에 같은 값을
    # 싣는다. 인증이 필요한 모든 요청은 토큰의 `ses` 와 이 값을 대조하므로, 다른
    # 기기에서 로그인하는 순간 이전 기기의 토큰은 그 자리에서 무효가 된다.
    #
    # 0 은 "아직 이 정책 이전에 발급된 토큰" 을 뜻한다 — 클레임이 없는 구 토큰을
    # 0 으로 읽으므로, 배포 직후 기존 로그인이 한꺼번에 끊기지 않는다. 그 계정이
    # 어디선가 한 번 로그인하는 순간 1 이 되어 옛 토큰이 전부 무효화된다.
    session_epoch: int = Field(default=0)
    # 비공개 계정 (2026-10-27). 켜 두면 나를 추가한 사람은 내가 맞추가(수락)할 때까지
    # "요청" 으로 남는다 — 상태 칸 없이 Follow 행으로 판정한다(`services/relationships.py`).
    # 기본은 공개. 기존 행은 부팅 DDL(`db/session.py`)이 FALSE 로 채운다. server_default 는
    # `false()` 라 sqlite(0) · Postgres(false) 양쪽에서 맞게 컴파일된다.
    is_private: bool = Field(default=False, sa_column_kwargs={"server_default": false()})
    created_at: datetime | None = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))

    following: list["Follow"] = Relationship(
        back_populates="follower",
        sa_relationship_kwargs={
            "foreign_keys": "Follow.follower_username",
            "cascade": "all, delete-orphan",
        },
    )
    followers: list["Follow"] = Relationship(
        back_populates="followee",
        sa_relationship_kwargs={
            "foreign_keys": "Follow.followee_username",
            "cascade": "all, delete-orphan",
        },
    )
    devices: list["Device"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"},
    )

    __table_args__ = (
        Index(
            "idx_user_phone_unique",
            "phone",
            unique=True,
            postgresql_where=text("phone IS NOT NULL"),
        ),
        Index(
            "idx_user_handle_unique",
            "handle",
            unique=True,
            postgresql_where=text("handle IS NOT NULL"),
        ),
    )


class AccountSecret(SQLModel, table=True):
    """계정 비밀은 User 조회/프로필 직렬화와 분리해 보관한다."""

    __tablename__ = "account_secrets"

    username: str = Field(
        max_length=100, foreign_key="users.username", ondelete="CASCADE", primary_key=True
    )
    secret_version: int = Field(primary_key=True)
    secret: bytes = Field(sa_type=LargeBinary, repr=False, exclude=True)


class AccountSecretMigration(SQLModel, table=True):
    """초기 지급 완료 기록. 이후 키 행이 없어져도 다시 생성하지 않는다."""

    __tablename__ = "account_secret_migrations"

    migration_id: str = Field(max_length=100, primary_key=True)


# Legacy normal-chat room path stays active.
# binu3_lite_v2 extensions attach metadata to the same room/message records.
class Room(SQLModel, table=True):
    __tablename__ = "rooms"

    # 그룹방 ID 는 클라이언트가 발급한다 — `g_<hex64>`(66자) · `sg_<hex64>`(67자).
    # 예전 max_length=20 은 서버가 짧은 room id 를 발급하던 시절의 값이고, 지금은
    # POST /conversations/group 이 이 id 를 그대로 Room.id 로 쓴다 → Postgres 에서
    # StringDataRightTruncation. SQLite 는 길이를 무시해 테스트가 통과하므로 못 잡힌다.
    # rooms.id 를 참조하는 FK 컬럼도 전부 같은 길이로 맞춰야 한다(아래 room_id 들).
    id: str = Field(max_length=ROOM_ID_MAX_LENGTH, primary_key=True)
    name: str = Field(max_length=255)
    conversation_type: str = Field(default="normal", max_length=20)
    created_at: datetime | None = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    updated_at: datetime | None = Field(sa_column=_updated_at_column())
    last_message_text: str | None = Field(default=None, sa_type=Text)
    last_message_from: str | None = Field(default=None, max_length=100)
    last_message_kind: str | None = Field(default=None, max_length=20)
    last_message_ts: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))

    # ------------------------------------------------------------------
    # Group chat extensions (conversation_type == "group").
    # 기존 normal/secret 방은 모두 null/default 로 남아 동작에 영향이 없다.
    # ------------------------------------------------------------------
    owner_username: str | None = Field(default=None, max_length=100)
    title: str | None = Field(default=None, max_length=255)
    notice: str | None = Field(default=None, sa_type=Text)
    notice_set_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    notice_set_by: str | None = Field(default=None, max_length=100)
    image_url: str | None = Field(default=None, max_length=500)
    description: str | None = Field(default=None, sa_type=Text)
    is_owner_only_post: bool = Field(default=False)
    # 인원 하드 한도. spec: 권장 50-100, 하드 1000.
    max_members: int = Field(default=1000)

    members: list["RoomMember"] = Relationship(
        back_populates="room", sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    messages: list["ChatLog"] = Relationship(
        back_populates="room", sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    policy: "ConversationPolicy" = Relationship(
        back_populates="room",
        sa_relationship_kwargs={"uselist": False, "cascade": "all, delete-orphan"},
    )

    __table_args__ = (
        Index("idx_room_name", "name"),
        Index("idx_room_type", "conversation_type"),
    )


class RoomMember(SQLModel, table=True):
    __tablename__ = "room_members"

    id: int | None = Field(default=None, primary_key=True)
    room_id: str = Field(max_length=ROOM_ID_MAX_LENGTH, foreign_key="rooms.id", ondelete="CASCADE")
    username: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    joined_at: datetime | None = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    # 그룹방 권한: "owner"(방장, 단 1명), "admin"(부방장, 여러 명), "member" (default).
    # 1:1/비밀방은 모두 "member" 로 둔다(권한 분기 자체가 없어서 무시됨).
    role: str = Field(default="member", max_length=20)
    # 동시 접속 요구(co-presence). 본인이 켜는 설정으로, 켜져 있으면 이 사람이 그 방에
    # 실제로 들어와 있을 때만 상대가 이 사람의 메시지를 읽을 수 있다. 그룹 방 전용 —
    # 1:1 은 peer 축이라 `peer_kauthor_meta.copresence_required` 를 쓴다 (P2-CD Step 2).
    copresence_required: bool = Field(default=False)

    room: "Room" = Relationship(back_populates="members")

    __table_args__ = (
        Index("idx_room_member", "room_id", "username", unique=True),
        Index("idx_username_rooms", "username"),
    )


class RoomInvite(SQLModel, table=True):
    """그룹방 초대 토큰(링크/QR 공용).

    token 은 uuid4 hex 16자(원본 spec). created_by 가 발급자, expires_at 이 null 이면 무기한.
    revoked=True 인 토큰은 만료된 토큰과 동일하게 사용 거부.
    """

    __tablename__ = "room_invites"

    id: int | None = Field(default=None, primary_key=True)
    room_id: str = Field(max_length=ROOM_ID_MAX_LENGTH, foreign_key="rooms.id", ondelete="CASCADE")
    token: str = Field(max_length=64, unique=True, index=True)
    created_by: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    created_at: datetime | None = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    expires_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    revoked: bool = Field(default=False)

    __table_args__ = (
        Index("idx_room_invite_room", "room_id"),
    )


class ChatLog(SQLModel, table=True):
    __tablename__ = "chat_logs"

    id: int | None = Field(default=None, primary_key=True)
    room_id: str = Field(max_length=ROOM_ID_MAX_LENGTH, foreign_key="rooms.id", ondelete="CASCADE")
    ts: datetime | None = Field(
        default_factory=now_utc, sa_type=DateTime(timezone=True), index=True
    )
    kind: str = Field(max_length=20)
    from_user: str = Field(max_length=100)
    from_nickname: str | None = Field(default="", max_length=100)
    to_user: str | None = Field(default=None, max_length=100)
    text: str | None = Field(default="", sa_type=Text)

    # 아래는 v2 정책/비밀 경로용 — 레거시 정상채팅 호환 위해 optional.
    #
    # Phase 6 (2026-08-03) · 미디어 관련 필드 (media_url · thumbnail_url ·
    # mime_type · file_size · protected_media · media_access_status) 전부 폐기.
    # 이유 · 정상채팅 미디어는 이제 · Signal 봉투 (`/messages/send` · message_kind=
    # "media-ref") + presigned CDN (`/media/upload_ticket`) 로만 오간다.
    # 서버는 봉투 안 media reference 를 · 알지 못하고 · ChatLog 에도 저장하지 않는다.
    # 보호 미디어 승인 워크플로우도 함께 · MediaAccessRequest 모델 · 라우터 ·
    # MediaReceiptsMixin 과 · 일괄 폐기.
    message_kind: str | None = Field(default=None, max_length=20)
    disappear_mode: str | None = Field(default=None, max_length=20)
    expire_after_sec: int | None = Field(default=None)
    expires_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    secret_payload_ref: str | None = Field(default=None, sa_type=Text)
    edited_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    deleted_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    reply_to_message_id: int | None = Field(default=None)

    room: "Room" = Relationship(back_populates="messages")
    read_receipts: list["ReadReceipt"] = Relationship(
        back_populates="message", sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )

    __table_args__ = (
        Index("idx_room_ts", "room_id", "ts"),
        Index("idx_kind", "kind"),
        Index("idx_message_kind", "message_kind"),
    )


class Follow(SQLModel, table=True):
    __tablename__ = "follows"

    id: int | None = Field(default=None, primary_key=True)
    follower_username: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    followee_username: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    created_at: datetime | None = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))

    follower: "User" = Relationship(
        back_populates="following",
        sa_relationship_kwargs={"foreign_keys": "Follow.follower_username"},
    )
    followee: "User" = Relationship(
        back_populates="followers",
        sa_relationship_kwargs={"foreign_keys": "Follow.followee_username"},
    )

    __table_args__ = (
        Index("idx_follow_unique", "follower_username", "followee_username", unique=True),
        Index("idx_followee", "followee_username"),
    )


class UserBlock(SQLModel, table=True):
    """차단 (2026-10-27) — blocker 가 blocked 를 막았다. 한 방향에 한 행.

    차단하면 두 사람 사이 Follow 를 양쪽 다 지운다(`FriendsMixin.block_user`). 풀어도
    되살리지 않는다. 막힌 쪽에서는 차단한 사람이 검색 · 프로필 · 친구 추가에서 "없는
    사람" 처럼 보이고, 1:1 메시지 · peer 신호는 조용히 버려진다. 판정은 모두
    `services/relationships.py` 한 곳에서 한다.

    새 테이블이라 `create_all` 이 만든다. 옛 서버로 되돌려도 이 테이블을 모를 뿐이다.
    """

    __tablename__ = "user_blocks"

    id: int | None = Field(default=None, primary_key=True)
    blocker_username: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    blocked_username: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint("blocker_username", "blocked_username", name="uq_user_block_pair"),
        Index("idx_user_block_blocked", "blocked_username"),
    )


class UserReport(SQLModel, table=True):
    """사용자 신고 (2026-12-10 · `POST /reports`) — 누가 누구를 왜. 대화 내용은 받지 않는다(E2EE).

    관리 화면은 없다 — 담당자가 DB 에서 본다. 신고한 사람이 탈퇴하면 함께 지워지고, 신고당한 사람이
    탈퇴하면 남는다(``target_username`` 에 외래키가 없는 이유).
    새 테이블이므로 `create_all` 이 알아서 만든다.
    """

    __tablename__ = "user_reports"

    id: int | None = Field(default=None, primary_key=True)
    reporter_username: str = Field(
        max_length=100, foreign_key="users.username", ondelete="CASCADE"
    )
    target_username: str = Field(max_length=100, index=True)
    reason: str = Field(max_length=20)
    detail: str | None = Field(default=None, sa_type=Text)
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))

    __table_args__ = (Index("idx_user_reports_reporter", "reporter_username", "created_at"),)


class RetiredUsername(SQLModel, table=True):
    """탈퇴한 계정의 내부 아이디(소문자)와 공개키 — 이것만 남긴다 (2026-12-10).

    같은 아이디가 다른 사람에게 다시 나가면 상대 휴대폰의 옛 대화 · 모듈 슬롯이 그 사람에게 이어지고, 아직
    살아 있는 옛 로그인 토큰도 통한다. 전화번호 · @핸들은 남기지 않으므로 다시 가입할 수 있다.
    공개키는 오프라인이던 단톡 멤버를 위한 것이다: 그 휴대폰은 나간 줄 모르고 이 사람 몫까지 봉인하는데, 키 조회가
    404 면 단톡 전송 전체를 실패로 표시한다(옛 앱도 같다). 봉인한 글은 서버가 `recipient_not_member` 로 버린다.
    새 테이블이므로 `create_all` 이 알아서 만든다.
    """

    __tablename__ = "retired_usernames"

    username: str = Field(max_length=100, primary_key=True)
    identity_pub_base64: str | None = Field(default=None, sa_type=Text)
    retired_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))


class UserPixelRecipe(SQLModel, table=True):
    """내 아바타 조합 (2026-11-11) — 상대 앱이 채팅 모션 · 콕 화면에 내 아바타를 그리려고 읽는다.

    한 사람에 한 줄. `recipe_json` 은 앱이 만든 조합 JSON 그대로다 — 서버는 크기만 보고 뜻은
    모른다(앱이 읽을 때 칸마다 고친다). 같은 조합을 다시 올리면 `version` 을 올리지 않는다.

    새 테이블이라 `create_all` 이 만든다. 옛 앱은 이 표를 쓰지 않는다.
    """

    __tablename__ = "user_pixel_recipes"

    username: str = Field(
        max_length=100, primary_key=True, foreign_key="users.username", ondelete="CASCADE"
    )
    recipe_json: str = Field(sa_type=Text)
    version: int = Field(default=1, sa_type=BigInteger)
    updated_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))


class UserCoshowCharacter(SQLModel, table=True):
    """CO-SHOW 부스에서 만든 캐릭터 보관함 (2026-11-12).

    CO-SHOW 이벤트 서버가 관람객이 적은 `@handle` 앞으로 보낸다(`POST /coshow/characters`, 서버끼리
    나눈 키로만). 받기만 하고 아바타는 바꾸지 않는다 — 본인이 앱 캐릭터 화면에서 골라야 적용된다.

    `pack_json` 은 앱 모션 엔진이 그대로 칠하는 칸 데이터(치비 팩 v1)다. 서버가 모양을 검사한 뒤
    아는 칸만 남겨 보관한다. `preview_png` 는 원래 AI 그림 PNG 의 base64 (앱 목록에 보여 준다).

    새 테이블이라 `create_all` 이 만든다.
    """

    __tablename__ = "user_coshow_characters"

    id: str = Field(max_length=32, primary_key=True)
    username: str = Field(
        max_length=100, foreign_key="users.username", ondelete="CASCADE", index=True
    )
    pack_json: str = Field(sa_type=Text)
    preview_png: str | None = Field(default=None, sa_type=Text)
    # 보관함 안 이름 — 받은 순서대로 "Co-Show-1", "Co-Show-2" … (지워도 번호를 다시 쓰지 않는다)
    title: str | None = Field(default=None, max_length=40)
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))


class ContactAutoAddSeen(SQLModel, table=True):
    """연락처 자동 추가가 이미 맞춘 사람 (2026-10-31) — `username` 의 연락처 맞추기가 `target` 을
    한 번 추가했거나(이미 추가돼 있던 경우 포함) 그 사실을 적어 둔다.

    다음 날 맞추기는 여기 적힌 사람을 다시 추가하지 않는다. 적어 두지 않으면 내가 친구를 지웠거나 ·
    비공개 상대가 요청을 거절했거나 · 내가 요청을 취소해도 하루 뒤 맞추기가 그 관계를 되살렸다(삭제 ·
    거절은 Follow 행을 지울 뿐 흔적이 없다). 직접 누르는 추가 · 삭제 · 거절은 이 표를 건드리지 않는다.
    차단으로 건너뛴 사람은 적지 않는다.

    새 테이블이라 `create_all` 이 만든다(Postgres · SQLite 둘 다 · `UserBlock` 과 같다). 옛 서버로
    되돌려도 이 테이블을 모를 뿐이다. 기존 친구 · 요청 행은 건드리지 않는다.
    """

    __tablename__ = "contact_auto_add_seen"
    # target 쪽 FK(ON DELETE CASCADE)를 따라갈 때 표 전체를 훑지 않게 — Follow · UserBlock 과 같다.
    # 새 테이블과 함께 create_all 이 만든다.
    __table_args__ = (Index("idx_contact_auto_add_seen_target", "target"),)

    username: str = Field(
        max_length=100, primary_key=True, foreign_key="users.username", ondelete="CASCADE"
    )
    target: str = Field(
        max_length=100, primary_key=True, foreign_key="users.username", ondelete="CASCADE"
    )
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))


class Device(SQLModel, table=True):
    __tablename__ = "devices"

    device_id: str = Field(max_length=64, primary_key=True)
    username: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    device_name: str = Field(max_length=255)
    device_enc_public_key: str | None = Field(default=None, sa_type=Text)
    # 일반채팅 E2E 방키 wrap 수신용 공개키. nullable → 기존 행 안전(additive).
    chat_enc_public_key: str | None = Field(default=None, sa_type=Text)
    phone_binding_public_key: str | None = Field(default=None, sa_type=Text)
    # Phase 1 module-binding skeleton: 표시/디버그용. 인증 판단엔 fingerprint 만 사용.
    module_id: str | None = Field(default=None, max_length=128)
    module_public_key_fingerprint: str | None = Field(default=None, max_length=128)
    bound_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    is_active: bool = Field(default=True)
    created_at: datetime | None = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    updated_at: datetime | None = Field(sa_column=_updated_at_column())

    user: "User" = Relationship(back_populates="devices")

    __table_args__ = (
        Index("idx_device_username", "username"),
        Index(
            "idx_module_fingerprint_unique",
            "module_public_key_fingerprint",
            unique=True,
            postgresql_where=text("module_public_key_fingerprint IS NOT NULL"),
        ),
    )


class ConversationPolicy(SQLModel, table=True):
    __tablename__ = "conversation_policies"

    room_id: str = Field(
        max_length=ROOM_ID_MAX_LENGTH,
        foreign_key="rooms.id",
        ondelete="CASCADE",
        primary_key=True,
    )
    disappearing_enabled: bool = Field(default=False)
    default_disappear_after_sec: int | None = Field(default=None)
    read_receipt_enabled: bool = Field(default=True)
    tap_to_reveal_enabled: bool = Field(default=False)
    screen_lock_required: bool = Field(default=False)
    block_capture: bool = Field(default=False)
    block_download: bool = Field(default=False)
    updated_at: datetime | None = Field(sa_column=_updated_at_column())

    room: "Room" = Relationship(back_populates="policy")


class ReadReceipt(SQLModel, table=True):
    __tablename__ = "read_receipts"

    id: int | None = Field(default=None, primary_key=True)
    message_id: int = Field(foreign_key="chat_logs.id", ondelete="CASCADE")
    username: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    device_id: str | None = Field(
        default=None, max_length=64, foreign_key="devices.device_id", ondelete="SET NULL"
    )
    status: str = Field(default="read", max_length=20)
    read_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    updated_at: datetime | None = Field(sa_column=_updated_at_column())

    message: "ChatLog" = Relationship(back_populates="read_receipts")

    __table_args__ = (
        Index("idx_read_receipt_message_user", "message_id", "username", unique=True),
        Index("idx_read_receipt_username", "username"),
    )


# ==========================================================================
# Phase 6 (2026-08-03) · MediaAccessRequest 모델 폐기
#
# 정상채팅 미디어가 봉인 봉투 + presigned CDN 로 · 완전히 · 서버 zero-knowledge
# 로 전환되면서 · 서버 사이드 · 승인 워크플로우 자체가 · 무의미해졌다. 승인/거부는
# 이제 · 수신자 앱이 · 봉투를 · 복호 후 · 로컬에서 · 결정한다 (Task 107 · 저장 승인
# UI · 이미 배선). 관련 라우터 · 스키마 · 서비스 (`MediaReceiptsMixin`) 도 · 같은
# Phase 6 커밋에서 · 함께 · 삭제.
# ==========================================================================


# ==========================================================================
# P2-CD Step 2 · 비밀 1:1 K_author peer-based 재설계
#
# 폐기된 테이블:
#   - `secret_conversation_keys` (SecretConversationKey) · Option A 방키 wrap
#   - `per_sender_keys` (PerSenderKey) · Option A K_A/K_B wrap
#
# 폐기 근거: 1:1 방 자체를 서버에서 없앴다 (P2-CD Step 1). K_author 는 이제 방 축이
# 아니라 peer 축으로 관리한다. 실제 K_author 자체는 각 폰의 모듈 NVS 가 들고 있고 ·
# 서버는 저장하지 않는다. 이 테이블은 peer 단위 메타 (copresence 요구 등) 만 담는다.
# ==========================================================================


class PeerKAuthorMeta(SQLModel, table=True):
    """Peer 축 K_author 관계 메타 (P2-CD Step 2 · 신설).

    한 사용자가 상대와의 K_author 관계에서 자기 쪽 정책 (copresence_required 등) 을
    담는다. (user_id, peer_user_id) 조합 유일. 대칭 관계는 두 row 로 표현한다 —
    각자 자기 K_author 를 갖고 · 상대와의 관계에서 자기 정책을 결정한다.

    저장하지 않는 것: K_author 자체 · wrap · 서명. 그것은 모듈 NVS 에만 있다.
    """

    __tablename__ = "peer_kauthor_meta"

    id: int | None = Field(default=None, primary_key=True)
    user_id: str = Field(index=True, max_length=100)
    peer_user_id: str = Field(index=True, max_length=100)
    copresence_required: bool = Field(default=False)
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    updated_at: datetime | None = Field(sa_column=_updated_at_column())

    __table_args__ = (
        UniqueConstraint("user_id", "peer_user_id", name="uq_peer_kauthor_pair"),
    )


class OutboundMessage(SQLModel, table=True):
    """Ephemeral per-recipient delivery queue for secret-room messages and signals.

    (local_id × recipient) 당 1행. kind='message'|'signal'. 전달 확인/만료 시 hard-delete.
    정상방 메시지는 ChatLog 에 남고 이 테이블을 거치지 않는다.
    """

    __tablename__ = "outbound_messages"

    id: int | None = Field(default=None, primary_key=True)
    room_id: str = Field(max_length=ROOM_ID_MAX_LENGTH, foreign_key="rooms.id", ondelete="CASCADE")
    local_id: str = Field(max_length=64)
    sender: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    recipient: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    kind: str = Field(max_length=20)
    # 신호 타입 문자열. 파일 다운로드 신호("file_download_request"=21자/
    # "file_download_response"=22자)가 기존 20자 한도를 넘어 Postgres 에서
    # StringDataRightTruncationError(500) 가 났다 — 40 으로 넓힌다.
    signal_type: str | None = Field(default=None, max_length=40)
    payload_json: str = Field(sa_type=Text)
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    expires_at: datetime = Field(sa_type=DateTime(timezone=True))
    delivered_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint("local_id", "recipient", name="uq_outbound_local_recipient"),
        Index("idx_outbound_recipient_pending", "recipient", "delivered_at"),
        Index("idx_outbound_room_local", "room_id", "local_id"),
        Index("idx_outbound_expires", "expires_at"),
    )


class MediaUpload(SQLModel, table=True):
    """대용량 미디어 blob 메타 — presigned 업로드 수명주기 (비밀채팅 대용량 동영상).

    비밀채팅 대용량 동영상은 클라이언트가 E2E 암호화한 blob 을 presigned URL 로
    스토리지(S3)에 직접 올리고, 메시지에는 media_id + 파일키만 암호문으로 싣는다.
    서버는 blob 내용을 절대 볼 수 없다(항상 암호문). 이 행은 업로드 수명주기와
    다운로드 인가(room 멤버십)의 앵커다 — 비밀 메시지는 ChatLog 에 남지 않으므로
    메시지 행이 아니라 업로드 시 선언한 room_id 로 인가한다.

    수명: OutboundMessage 만료(30일)에 맞춰 행/blob 모두 TTL 로 정리한다
    (행은 서버 purge 루프, S3 blob 은 버킷 라이프사이클 규칙).
    새 테이블이므로 `create_all` 이 알아서 만든다.
    """

    __tablename__ = "media_uploads"

    media_id: str = Field(max_length=32, primary_key=True)
    # ⚠️ `rooms.id` 외래키를 **걸지 않는다.**
    #
    # 이 컬럼에는 두 축이 들어온다 — 서버 방이 있는 대화는 room id, **비밀 1:1 은
    # 상대 username** 이다(비밀 1:1 은 P2-CD 이후 서버 방이 없다). 인가·다운로드
    # 로직이 이미 그 전제로 쓰여 있다(`services/media_uploads.py` 의
    # `_assert_media_download_access`: `username == row.room_id` 면 통과).
    #
    # 그런데 FK 가 남아 있어 비밀 1:1 은 저장 자체가 불가능했다 — 방 id 를 넘기면
    # 인가에서 403, peer 를 넘기면 INSERT 가 FK 위반으로 500 이었다. 즉 비밀 1:1
    # 대용량 동영상은 **한 번도 성공한 적이 없다**(운영 DB `media_uploads` 0행,
    # 2026-09-02 확인). 설계(peer 축 허용)와 스키마(방만 허용)가 어긋나 있었다.
    #
    # FK 를 떼면 방 삭제 시 CASCADE 정리도 사라지지만, 이 행들은 원래 30일 TTL
    # purge 루프가 정리한다(클래스 도크스트링 참고) — 누수가 아니다.
    room_id: str = Field(max_length=ROOM_ID_MAX_LENGTH)
    owner: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    # 클라가 선언한 암호문 크기(bytes). 2GiB 초과 가능 → BigInteger 필수
    # (Integer 는 2^31-1 에서 오버플로).
    declared_size: int = Field(sa_type=BigInteger)
    status: str = Field(default="pending", max_length=10)  # "pending" | "ready"
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))

    __table_args__ = (
        Index("idx_media_uploads_room", "room_id"),
        Index("idx_media_uploads_created", "created_at"),
    )


class AiModel(SQLModel, table=True):
    """기기 안 AI 모델 파일(라임이 GGUF) — 앱이 AI 를 처음 켤 때 한 번 내려받는다.

    서버는 파일만 보관하고 내려준다. 모델을 돌리지 않는다. 앱의 판단은 대화를 보내지 않고, 사용자가
    직접 보낸 제보만 `ai_reports`(`AiReport`)로 온다.
    앱은 자기가 아는 모델 id(앱 안 레지스트리)로 묻는다 — 다른 id 가 올라와도 앱이 받는
    모델은 바뀌지 않고, 앱은 받은 파일의 크기 · md5 를 다시 확인한다.

    blob 키는 파일 md5(32 hex). 올리기는 허용된 계정만(`services/ai_models.py`).
    새 테이블이므로 `create_all` 이 알아서 만든다.
    """

    __tablename__ = "ai_models"

    # 앱 레지스트리의 모델 id(예: qwen3.5-0.8b-q8_0). `model_` 로 시작하는 이름은 pydantic 이 경고한다.
    id: str = Field(max_length=64, primary_key=True)
    md5: str = Field(max_length=32)
    # 0.8B Q8_0 이 약 0.8GB, 다음 모델은 더 클 수 있다 → BigInteger.
    size_bytes: int = Field(sa_type=BigInteger)
    status: str = Field(default="pending", max_length=10)  # "pending" | "ready"
    # 계정을 지워도 모델은 남아야 한다 — users FK 를 걸지 않는다.
    uploaded_by: str = Field(max_length=100)
    # 로컬 백엔드 중계 업로드가 계산한 md5(완료 때 선언 md5 와 맞춰 본다). S3 는 ETag 로 본다.
    received_md5: str | None = Field(default=None, max_length=32)
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    ready_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))


class AiModelManifest(SQLModel, table=True):
    """지금 모델 매니페스트 — B200 에서 오프라인 Ed25519 로 서명한 봉투(envelope) 기록.

    앱은 ``GET /ai/model/current`` 로 받아 앱 안 공개키로 직접 검증한다. 서버도 올릴 때 검증하지만
    서버를 믿지 않아도 되게 한 설계다 — 서버가 털려도 서명 없는 모델을 앱에 돌리게 할 수 없다.
    덧붙이기만 하는 기록이고, 지금 모델 = ``seq`` 가 가장 큰 행(``seq`` 는 되돌리기 막는 번호).

    ``envelope`` 는 검증한 봉투 네 키(v · kid · payload · sig)를 정렬해 직렬화한 문자열이다. 서명은
    ``payload`` 문자열에 걸려 있어 다시 직렬화해도 깨지지 않는다(JSON 컬럼으로 바꾸지 않는다).

    새 테이블이므로 `create_all` 이 알아서 만든다.
    """

    __tablename__ = "ai_model_manifests"
    # `model_id` 는 pydantic 의 보호 이름공간(`model_`)과 겹친다 — 경고만 끈다.
    model_config = ConfigDict(protected_namespaces=())

    id: int | None = Field(default=None, primary_key=True)
    # 서명할 때의 Unix 초가 기본값 — int32 를 넘을 수 있게 BigInteger(최대 2^53-1).
    seq: int = Field(sa_type=BigInteger, unique=True, index=True)
    model_id: str = Field(max_length=64)
    envelope: str = Field(sa_type=Text)
    # 계정을 지워도 기록은 남아야 한다 — users FK 를 걸지 않는다.
    created_by: str = Field(max_length=100)
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))


class AiReport(SQLModel, table=True):
    """라임이 제안 제보 — 사용자가 직접 보낸 제보 한 건과 그때의 최근 대화(최대 10개).

    앱의 판단은 기기 안에서만 돌고 대화를 보내지 않는다. 이 표에 오는 것은 사용자가 제보 화면에서
    ``제보하기`` 를 누른 것뿐이고, 학습 데이터로 다시 쓴다(`services/ai_reports.py`). 라임이가 말하지
    않은 경우에는 사용자가 라임이를 눌러 보내므로 ``suggestion`` 이 NULL 이다.

    E2EE 앱의 **평문 대화**가 들어 있다. 로그에 남기지 않고, 읽기 · 내보내기 라우트를 두지 않으며,
    보낸 사람이 탈퇴하면 함께 지운다(`services/account_deletion.py`). 보관 기한은 없다. 방 id · 상대 id · IP 는 받지도 적지도 않는다. 서버에 컬럼 암호화 도구가 없어 ``detail`` ·
    ``messages`` 는 평문으로 저장한다. 학습용 사본은 별도 스크립트로 서버 DB 에서
    읽기 전용으로 뜬다 — ``username`` 을 빼고, 저장소 밖에 둔다.

    새 테이블이므로 `create_all` 이 알아서 만든다.
    """

    __tablename__ = "ai_reports"
    # 사용자별 최근 24시간 수 세기 · 계정 삭제 CASCADE 가 표 전체를 훑지 않게.
    __table_args__ = (Index("idx_ai_reports_user_created", "username", "created_at"),)
    # `model_id` 는 pydantic 의 보호 이름공간(`model_`)과 겹친다 — 경고만 끈다.
    model_config = ConfigDict(protected_namespaces=())

    id: int | None = Field(default=None, primary_key=True)
    username: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    category: str = Field(max_length=20)
    detail: str = Field(default="", sa_type=Text)
    # none_as_null: 라임이가 말하지 않은 제보는 JSON `null` 이 아니라 SQL NULL 로 둔다.
    suggestion: dict | None = Field(default=None, sa_type=JSON(none_as_null=True))
    engine: str = Field(max_length=100)
    model_id: str | None = Field(default=None, max_length=64)
    rules_version: str | None = Field(default=None, max_length=20)
    # none_as_null: 라벨이 없으면 JSON `null` 이 아니라 SQL NULL 로 둔다.
    label: dict | None = Field(default=None, sa_type=JSON(none_as_null=True))
    app_version: str | None = Field(default=None, max_length=32)
    messages: list = Field(sa_type=JSON)


class PushToken(SQLModel, table=True):
    """앱이 등록한 FCM 디바이스 토큰. (username × device_id) 당 1행.

    device_id 는 앱의 SecureStore 에 박힌 설치 단위 고유값(RN `getOrCreateDeviceId`,
    Kotlin `AppPrefsRepository.getOrCreateDeviceId`)이라, FCM 이 토큰을 로테이션해도
    같은 행을 upsert 한다 — 재설치 때마다 유령 행이 쌓이지 않는다.

    새 테이블이므로 `create_all` 이 알아서 만든다. `_ensure_binu3_lite_v2_columns`
    의 ALTER 목록에 추가할 필요가 없다(기존 테이블에 컬럼을 붙일 때만 필요).
    """

    __tablename__ = "push_tokens"

    id: int | None = Field(default=None, primary_key=True)
    username: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    device_id: str = Field(max_length=64)
    # FCM 등록 토큰은 160자 안팎이지만 상한이 규정돼 있지 않다 — Text 로 둔다.
    token: str = Field(sa_type=Text)
    platform: str = Field(max_length=10)  # "android" | "ios"
    # 앱 아이콘 숫자 (2026-10-20). 앱이 마지막으로 알려 준 안읽음 수와, 그 뒤로 이 기기에
    # 보낸 알림 수. 앱이 꺼져 있는 동안의 숫자 = 둘의 합 — 서버는 봉투를 못 열어서
    # "안읽음" 을 직접 셀 수 없다. 큐 행 수로 세면 키 배포 행 · 못 연 행까지 숫자가 된다.
    # badge_base 가 NULL 이면 (숫자를 알려 주지 않는 옛 앱) 알림에 숫자를 싣지 않는다.
    badge_base: int | None = Field(default=None)
    badge_pushed: int = Field(default=0, sa_column_kwargs={"server_default": "0"})
    # 알림 문구 언어 (2026-10-24) — 앱 설정의 표시 언어. "en" 이면 영어 문구, 그 밖(NULL ·
    # "ko")은 한국어다. 언어를 보내지 않는 옛 앱은 NULL 이라 예전 그대로 한국어로 받는다.
    # 기존 테이블에는 부팅 DDL(`db/session.py`)이 컬럼을 붙인다.
    language: str | None = Field(default=None, max_length=8)
    # 알림음 (2026-10-30) — 앱이 등록 때 보낸 번호("1" ~ "6"). 그 소리 · 그 소리의 안드로이드 채널로
    # 보낸다(`services/push.py` `ios_alert_sound` · `android_channel_id`). NULL(옛 앱)은 예전 채널 ·
    # 기본음.
    # 기존 테이블에는 부팅 DDL(`db/session.py`)이 컬럼을 붙인다.
    notify_sound: str | None = Field(default=None, max_length=16)
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    updated_at: datetime | None = Field(sa_column=_updated_at_column())

    __table_args__ = (
        UniqueConstraint("username", "device_id", name="uq_push_token_user_device"),
        Index("idx_push_token_username", "username"),
    )


class LiveActivityToken(SQLModel, table=True):
    """아이폰 Live Activity(다이내믹 아일랜드) 토큰 — 편지 도착 알림용 (2026-10-23).

    한 기기(username × device_id)에 두 종류가 산다:
      - ``activity_id == ""`` : push-to-start 토큰. 앱이 꺼져 있어도 서버가 새 Live Activity
        를 띄울 수 있다 (iOS 17.2+).
      - ``activity_id == <보낸 사람 username>`` : 그 편지 Live Activity 가 떠 있는 동안의
        update 토큰. 같은 사람이 또 보내면 새로 띄우지 않고 이 토큰으로 숫자만 올린다.
        ``token`` 이 빈 문자열이면 띄우기는 보냈지만 앱이 아직 update 토큰을 올리지 않은 것.

    ``count`` 는 그 Live Activity 가 뜬 뒤로 보낸 편지 수 — 화면의 "편지 01".
    새 테이블이라 ``create_all`` 이 만든다.
    """

    __tablename__ = "live_activity_tokens"

    id: int | None = Field(default=None, primary_key=True)
    username: str = Field(max_length=100, foreign_key="users.username", ondelete="CASCADE")
    device_id: str = Field(max_length=64)
    activity_id: str = Field(default="", max_length=100)
    token: str = Field(default="", sa_type=Text)
    count: int = Field(default=0, sa_column_kwargs={"server_default": "0"})
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    updated_at: datetime | None = Field(sa_column=_updated_at_column())

    __table_args__ = (
        UniqueConstraint(
            "username", "device_id", "activity_id", name="uq_live_activity_user_device_activity"
        ),
        Index("idx_live_activity_username", "username"),
    )



# ==========================================================================
# Secret Group Chat (MLS-lite) — docs/SECRET_GROUP_CHAT_DESIGN.md §7.2.
# `rooms.conversation_type = "secret_group"` marks the parent room; membership
# stays in `room_members` with role="owner"/"member" (no admin — spec §13).
# 프로토콜 전용 상태는 아래 5개 테이블로 격리. 서버는 어느 필드도 평문 열람
# 불가 — 모든 GKEK/K_S/메시지 본문은 앱에서만 복호된다.
# ==========================================================================


# ==========================================================================
# Legacy SecretGroup* (SecretGroupRoom · SecretGroupGkekWrap ·
# SecretGroupSenderKey · SecretGroupMemberJoinEpoch) 는 2026-08-03 P2-E 착수
# 시 완전 폐기됐다. 비밀 그룹은 P2-B unified `groups` (정상 그룹 · 봉인
# GroupState) 위에 P2-E K_author 재봉인 층만 얹는 방식으로 재구현된다 —
# 이전 MLS-lite (GKEK+K_S) wire 는 대체됐다. 이관 마이그레이션 없음 (개발
# DB 리셋 자유).
# ==========================================================================


# ==========================================================================
# P2-B · 봉인 GroupState (2026-08-03)
#
# 그룹 (정상 · 비밀 공통) 의 owner_id · 멤버 목록 · 이름 · description ·
# 이미지 참조는 서버 평문 저장을 폐기하고 앱이 그룹 마스터 키로 봉인한 blob
# 만 서버에 보관한다. 서버는:
#   1. `pinned_owner_pub_key` (32B Ed25519) 로 `state_signature` 검증만
#   2. `encrypted_state_blob` 를 opaque bytes 로 그대로 저장 · 조회 시 반환
#   3. owner 가 누구인지 · 멤버가 누구인지 알 수 없음
#
# encrypted_state_blob 안 (앱만 열 수 있음):
#   {
#     "version": 1,
#     "members": ["alice", "bob", ...],
#     "name": "우리 그룹",
#     "description": "...",
#     "image_ref": "media_uploads/xxx",
#     "epoch": 3,
#     "updated_at": "2026-08-03T...",
#     "owner_id": "alice"
#   }
#
# 정상 그룹 · 비밀 그룹 동일 스키마. 비밀 그룹은 P2-E 에서 K_author 두 번째
# 봉인 (encrypted_state_blob 이 K_group_master 로 봉인된 상태에서 · 추가로
# 각 발신자의 K_author 로 재봉인) 을 얹는다 — 이 테이블 스키마는 그대로.
#
# id 형식: "g_<hash>" (정상 · 비밀 공통 · 서버는 형식만 검증).
# ==========================================================================


class Group(SQLModel, table=True):
    """봉인 GroupState. 서버는 pinned pub 로 signature 검증만 · blob 은 opaque.

    NormalGroup · NormalGroupMember (`db/normal_e2ee.py`) 는 P2-B 에서 폐기됐다.
    SecretGroupRoom (`db/models.py`) 은 프로토콜 상태 (epoch · GKEK wraps 등)
    는 남겨 두고 · 멤버 리스트 관련 컬럼만 이 테이블로 이관됐다.
    """

    __tablename__ = "groups"

    # id 형식은 rooms.id 와 같다 — `g_<hex64>`(66자) · `sg_<hex64>`(67자).
    # 예전 max_length=64 는 hex64 만 세고 prefix 를 빼먹은 값이라 Postgres 에서
    # 그룹 생성이 통째로 truncation 으로 죽는다. rooms.id 와 같은 80 으로 맞춘다.
    id: str = Field(max_length=ROOM_ID_MAX_LENGTH, primary_key=True)
    # "group" | "secret_group" · 정상 · 비밀 그룹 분기. 클라가 create 시 선언.
    room_type: str = Field(default="group", max_length=20)
    # Ed25519 · 32B · owner 폰이 SecureStore 에 보관한 priv 의 pub. create 시점에
    # pin 하고 이후 · state update 서명 검증에만 사용. owner 이양 · 재발급 · rotate
    # 는 별도 서명된 프로토콜로만 허용 (P2-B 다음 스텝 · 여기선 rotate 미지원).
    pinned_owner_pub_key: bytes = Field(sa_column=Column(LargeBinary(32), nullable=False))
    # 앱이 그룹 마스터 키로 봉인한 GroupState JSON 의 바이트열. 서버는 열지 않음.
    encrypted_state_blob: bytes = Field(sa_column=Column(LargeBinary, nullable=False))
    # Ed25519 · 64B · owner priv 로 encrypted_state_blob 전체를 서명. 서버는
    # pinned_owner_pub_key 로 verify · 실패 시 400.
    state_signature: bytes = Field(sa_column=Column(LargeBinary(64), nullable=False))
    created_at: datetime = Field(default_factory=now_utc, sa_type=DateTime(timezone=True))
    updated_at: datetime | None = Field(sa_column=_updated_at_column())

    __table_args__ = (Index("idx_groups_room_type", "room_type"),)


# ==========================================================================
# P2-E · 비밀 그룹 K_author (2026-08-04 · Step R1 · relay-only)
#
# 이전 · Step 2 (커밋 26c769e) 의 `GroupAuthorKey` 테이블 · 폐기. 서버가 · wrap
# 을 지속 저장하는 방식 · module 물리 유출 시 · GKEK 뽑히면 · 옛 wrap 회고 복호
# 위험 · Zero-Knowledge 원칙 정합성 · 저해. 순수 · in-memory relay 로 전환.
#
# 신규 규율: Alice 앱이 · SEAL_KAUTHOR_UNDER_GKEK wrap 을 · 자기 로컬 (SecureStore
# 또는 벌트 SQLCipher) 에 캐시하고 · 서버는 · relay push (WSS group_kauthor_offered)
# 만 담당. 저장 · 조회 · 삭제 · 어느 경로에서도 · 서버 DB 는 wrap 을 · 갖지 않는다.
# 1:1 K_author 릴레이 (kauthor.py) 와 · 동일 규율.
# ==========================================================================
