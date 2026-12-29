"""정상 채팅(Signal Protocol) E2EE 라우터 요청/응답 스키마 — Phase 1 M8.

`docs/PROTOCOL_SPEC.md` §13 계약의 pydantic 표현. 서버는 base64 opaque bytes
만 다루므로 필드 타입은 대부분 `str`(base64) + 크기 상한.
"""

from pydantic import BaseModel, Field

# -------------------------------------------------------------------------
# Identity
# -------------------------------------------------------------------------


class IdentityRegisterReq(BaseModel):
    user_id: str = Field(min_length=1, max_length=100)
    identity_pub_base64: str = Field(min_length=1, max_length=2048)


class ModuleIdentityRegisterReq(BaseModel):
    """Option B · 하드웨어 모듈 · Ed25519 · identity_pub 등록 요청 (Phase 2).

    자기 모듈의 identity_pub 만 등록 가능하므로 user_id 는 JWT bearer 에서 결정 · 요청
    body 에는 pub 만. base64(32B) → 대략 44자 (padding 포함).
    """

    module_identity_pub_base64: str = Field(min_length=1, max_length=512)


# -------------------------------------------------------------------------
# Prekey
# -------------------------------------------------------------------------


class OneTimePrekeyItem(BaseModel):
    key_id: int = Field(ge=0)
    public_key_base64: str = Field(min_length=1, max_length=2048)


class PrekeyUploadReq(BaseModel):
    signed_prekey_key_id: int = Field(ge=0)
    signed_prekey_pub_base64: str = Field(min_length=1, max_length=2048)
    signed_prekey_signature_base64: str = Field(min_length=1, max_length=2048)
    signed_prekey_timestamp_ms: int = Field(ge=0)
    one_time_prekeys: list[OneTimePrekeyItem] = Field(default_factory=list, max_length=200)


class PrekeyReplenishReq(BaseModel):
    one_time_prekeys: list[OneTimePrekeyItem] = Field(min_length=1, max_length=200)


# -------------------------------------------------------------------------
# Messages
# -------------------------------------------------------------------------


class MessageSendReq(BaseModel):
    recipient_id: str = Field(min_length=1, max_length=100)
    envelope_base64: str = Field(min_length=1, max_length=1024 * 128)  # 128KB opaque cap
    delivery_token: str | None = Field(default=None, max_length=128)
    # Phase 1 M9 · Option B · conversation_id (roomId) · 옵셔널.
    # 정상 채팅은 · 미전달 (recipient_id 를 · storage 키로 계속 사용).
    # 비밀 채팅은 · roomId (예: "r_c9654c5b") 전달 · 수신측 앱이 · 별도 · 저장소
    # 로 · 라우팅. 서버는 · 값을 · relay 만 하고 · 해석 하지 않는다 (opaque).
    #
    # Slice 10 · code-review · HIGH #5 · fix: 형식 · 검증 · 추가.
    # 이유: cross-store · 인젝션 · 방어. 악의적 · 클라 · 임의 · 문자열 · 주입 시 ·
    # 수신측 · SecretSignalMessageStore · 로 · 잘못된 · 라우팅 · 사용자 · UI ·
    # 어디에서도 · 안 · 보임. 이 · 패턴 · 외 · 값 · 거부 · 422.
    #
    # 2026-08-06 · Phase A 회귀 fix. Phase A 에서 group id 가 앱 생성 256-bit
    # (`g_`+hex64=66자 · `sg_`+hex64=67자 · docs/GROUP_ID_SIGNAL_PARITY.md) 로
    # 바뀌었는데 이 스키마만 옛 패턴 (`^[rg]_[0-9a-f]{8,62}$` · max_length=64) 에
    # 머물러 **새 형식 그룹의 모든 메시지가 422** 였다 (그룹 fan-out 은 항상
    # conversation_id 를 싣는다 · use-normal-group.ts). `sg_` 는 `[rg]_` 에
    # 매칭조차 안 돼 비밀 그룹도 전면 불통.
    #
    # 패턴은 `schemas/group.py` 의 `_GROUP_ID_PATTERN` 과 **동일하게** 유지한다.
    # 이 필드를 싣는 경로는 그룹 fan-out 하나뿐이기 때문이다 (1:1 은 정상·비밀 모두
    # 미전달 · 비밀 1:1 은 `kind='secret'` 로 라우팅 · normal-message-api.ts 참고).
    # 두 스키마가 같은 값에 다른 규약을 갖고 있으면 그게 곧 다음 회귀의 씨앗이다.
    conversation_id: str | None = Field(
        default=None,
        min_length=66,  # "g_" (2) + hex64
        max_length=69,  # "sg_e_" (5) + hex64
        pattern=r"^(?:g|sg|sg_e)_[0-9a-f]{64}$",
    )
    # Phase 1 · Envelope 스키마 재설계 (2026-08-02) · Sealed Sender (Phase 8) 자리 확보.
    #
    # sender_hint · UI 힌트/디버그 용도만. **서버 인증 로직 · 사용 절대 금지.**
    #   Phase 8 Sealed Sender 도입 시 · 항상 · null 로 통일 예정. 인증은 · JWT bearer
    #   에서만 · 판단하며 · 이 값은 · 라우팅·접근제어·rate-limit 어느 경로에도 ·
    #   활용하지 않는다. 봉투 안 · Sealed Sender cert 만이 · 진짜 · 발신자 신원.
    #
    # message_kind · 'text' | 'signal' | 'author-key' | 'media-ref' · opaque 라우팅 hint.
    #   서버는 · 봉투를 · decode 하지 않으며 · 이 값은 · 미래 · 큐 파티셔닝 · 알림
    #   억제 · 감사 로그 · 분류 · 등에만 · 활용될 예정.
    sender_hint: str | None = Field(default=None, max_length=100)
    message_kind: str | None = Field(default=None, max_length=20)
    # 원격 알림(FCM) 생략 (2026-10-31) — 앱이 **메시지 수정본**에만 켠다. 수정은 새 메시지가
    # 아닌데, 상대 폰이 잠겨 있으면 "새 메시지" 배너 · 소리 · 아이콘 숫자 · 편지가 한 번 더
    # 떴다. 큐 저장 · 실시간 WS 전달은 그대로다. 기본 False — 이 필드를 모르는 옛 앱은 예전처럼
    # 알림이 나가고, 옛 서버는 새 앱이 실어도 모르는 필드로 무시한다(pydantic extra=ignore).
    # `message_kind` 를 쓰지 않는 이유: 그 값은 받는 앱에 `kind` 로 그대로 넘어가 라우팅에 쓰인다.
    silent: bool = False


# -------------------------------------------------------------------------
# Groups · SKDM 릴레이만 (P2-B 이후)
#
# `GroupCreateReq` · `GroupInviteReq` · `GroupLeaveReq` 는 P2-B (2026-08-03)
# 에서 폐기됐다 — 봉인 GroupState (`schemas/group.py`) 로 이관. 서버는 이제
# 그룹 owner/멤버 목록을 알지 못하고 SKDM opaque fanout 만 담당한다.
# -------------------------------------------------------------------------


class SenderKeyDistItem(BaseModel):
    recipient_id: str = Field(min_length=1, max_length=100)
    envelope_base64: str = Field(min_length=1, max_length=1024 * 128)


class SenderKeyDistReq(BaseModel):
    # 2026-08-06 · Phase A 회귀 fix (conversation_id 와 같은 원인).
    # 옛 `max_length=64` 라 `g_`+hex64 (66자) · `sg_`+hex64 (67자) SKDM fan-out 이
    # 전부 422 였다 → 그룹 생성 흐름 자체가 도중에 throw.
    # 패턴도 group.py 정본과 통일한다 (형식 검증 = 인젝션 방어).
    group_id: str = Field(
        min_length=66,
        max_length=69,
        pattern=r"^(?:g|sg|sg_e)_[0-9a-f]{64}$",
    )
    envelopes: list[SenderKeyDistItem] = Field(min_length=1, max_length=1000)


class SenderKeyDistRequestReq(BaseModel):
    """UnknownGroup · 자동 복구용 · SKDM 재요청.

    수신자 (requester) 가 · 특정 발신자 (sender) 로부터 · 그룹 메시지를 받았지만
    · 로컬에 · 그 발신자의 · Sender Chain 이 · 아직 설치되지 않은 상황 (race:
    group message · SKDM 보다 · 먼저 도착). 서버는 이 요청을 받아 · sender 에게
    · WS signal `sender_key_dist_request` 를 · push · sender 는 · 새 SKDM 을 ·
    requester 에게 · 재배포한다.

    Zero-knowledge · 서버는 · sender_id · group_id · requester_id 만 관찰 (JWT
    sub 에서 · requester_id · 신뢰). 필드 · 봉투 · 없음.
    """

    sender_id: str = Field(min_length=1, max_length=100)
    # 상대가 접속해 있지 않으면 보관했다가 다음 접속 때 전해 달라 (2026-11-11). 새 앱만 싣는다 — 새 앱은
    # 늦게 온 최신 키를 받아도 아직 못 연 앞 메시지를 잃지 않는다(건너뛴 번호 키 보관). 옛 앱은 이
    # 값이 없어 예전처럼 바로 전하고 끝낸다 — 옛 앱이 이미 복구한 뒤 늦게 최신 키를 받으면 앞 메시지를
    # 버린다.
    persist: bool = False


class SessionResetRequestReq(BaseModel):
    """1:1 X3DH 세션 재수립 요청 — 위 SKDM 재요청의 1:1 대칭.

    수신자가 자기 Signal 세션을 잃었는데(재설치 · 로그아웃 · vault 삭제) 발신자는
    세션이 살아 있다고 믿는 상황. 발신자는 ek_pub 없는 continuation 봉투를 계속
    보내고 수신자는 X3DH respond 를 못 해 **전부 버린다**
    (`one_to_one.ek_pub required for X3DH respond`). 화면에 아무것도 안 뜨고,
    발신자는 그 사실을 모른다 — 알릴 경로가 없어 영구 단방향 불통이었다.

    그룹 축에는 이미 같은 자가치유가 있는데(sender_key_dist_request) 1:1 에만
    없었다. 서버는 이 요청을 받아 sender 에게 WS signal `session_reset_request`
    를 push 하고, sender 앱은 자기 세션을 버려 다음 발송이 X3DH init 을 타게 한다.

    Zero-knowledge · 서버는 sender_id · requester_id 만 관찰한다(requester 는 JWT
    sub 에서 신뢰). 봉투도 키도 오가지 않는다.
    """

    sender_id: str = Field(min_length=1, max_length=100)


# -------------------------------------------------------------------------
# Delivery Tokens
# -------------------------------------------------------------------------


class DeliveryTokenIssueReq(BaseModel):
    for_user: str = Field(min_length=1, max_length=100)


class DeliveryTokenRevokeReq(BaseModel):
    token: str = Field(min_length=1, max_length=128)


# -------------------------------------------------------------------------
# Media
# -------------------------------------------------------------------------


# 단일 · 상한 (모든 · MIME · 동일). AWS S3 · presign · 정책도 · 이 값을 · 함께 ·
# 반영해야 · 정합 (Phase 2 · deploy 시 · 확인).
#
# 2026-08-16: 100MiB(Signal 등가) → 200MiB. 이 값을 바꾸면 **배포 nginx 의
# client_max_body_size 도 함께** 확인해야 한다(현재 210m). 그쪽이 더 낮으면 이
# 게이트가 돌기 전에 nginx 가 413 을 던져 클라이언트가 이유를 못 본다. nginx 를
# 조금 더 높게 두는 이유는 실제 바디가 **암호문**이라 평문보다 크기 때문이다.
MEDIA_MAX_TOTAL_BYTES = 200 * 1024 * 1024  # 200 MiB


class MediaUploadTicketReq(BaseModel):
    """Phase 6 (2026-08-03) · content_type 필드 폐기.

    이유 · 평문 MIME 은 서버에 저장·라우팅·정책 결정 어디에도 쓰이지 않는데도
    티켓 발급 시점에 서버가 관찰 가능한 사이드채널이었다. size 만 남긴다 (전역
    MEDIA_MAX_TOTAL_BYTES gate 검증 · 사이즈 게이트는 서버 · 클라 양쪽에서 동일하게 강제).
    MIME 은 봉인된 MediaBody 안에만 존재해야 한다.
    """

    # size · 상한 초과 시 · 422 · 클라이언트 · use-normal-media-send
    # 도 · 동일 · 상한으로 · 사전 · 차단하여 · 네트워크 · 낭비 · 없음.
    size: int = Field(ge=0, le=MEDIA_MAX_TOTAL_BYTES)
