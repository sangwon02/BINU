"""봉인 GroupState 라우터 요청/응답 스키마 (P2-B · 2026-08-03).

서버는 pinned Ed25519 pub 로 encrypted_state_blob 의 signature 를 검증만 하고
blob 자체는 opaque bytes 로 저장/반환한다. 따라서 대부분 필드는 base64 문자열.

블롭 안 (앱 전용):
    {
        "version": 1,
        "members": [user_id, ...],
        "name": str,
        "description": str,
        "image_ref": str | null,
        "epoch": int,
        "updated_at": iso8601 str,
        "owner_id": user_id,
    }
"""

from __future__ import annotations

from pydantic import BaseModel, Field

# id 형식: "g_<hex>" 정상 그룹, "sg_<hex>" 비밀 그룹.
#
# 시그널 정합 (2026-08-05):
#   - 256-bit (32B) · hex 64자
#   - 클라이언트 생성 (앱이 · HKDF-SHA256 로 · groupMasterKey 에서 파생)
#   - 서버는 · master key 절대 안 봄 · Group ID · 저장만
#   - 계약: docs/GROUP_ID_SIGNAL_PARITY.md
#
# 이전 (32-bit · token_hex(4)) 는 폐기 · 6.5만 그룹 충돌 위험.
_GROUP_ID_PATTERN = r"^(?:g|sg|sg_e)_[0-9a-f]{64}$"

# Ed25519 pub 32B → base64 44자 (padding 포함).
_PUB_MAX = 128
# Ed25519 signature 64B → base64 88자 (padding 포함).
_SIG_MAX = 256
# encrypted_state_blob 상한. Signal Group Info 실측 대비 여유 있게 32KB.
_BLOB_MAX = 32 * 1024


class GroupCreateReq(BaseModel):
    """`POST /groups/create` body.

    클라가 id 를 발급 (형식 검증만 서버) 하고 · 최초 봉인 blob 과 signature ·
    pinned owner pub 를 함께 전달한다. 이후 update 는 이 pinned pub 로만 검증.
    """

    id: str = Field(min_length=66, max_length=69, pattern=_GROUP_ID_PATTERN)
    # "group" | "secret_group"
    room_type: str = Field(default="group", pattern=r"^(?:group|secret_group)$")
    pinned_owner_pub_key_base64: str = Field(min_length=1, max_length=_PUB_MAX)
    encrypted_state_blob_base64: str = Field(min_length=1, max_length=_BLOB_MAX)
    state_signature_base64: str = Field(min_length=1, max_length=_SIG_MAX)


class GroupStateUpdateReq(BaseModel):
    """`PUT /groups/{gid}/state` body.

    signature 는 create 시 pin 한 pub 로 검증. rotate/이양은 별도 프로토콜.
    """

    encrypted_state_blob_base64: str = Field(min_length=1, max_length=_BLOB_MAX)
    state_signature_base64: str = Field(min_length=1, max_length=_SIG_MAX)


class GroupBlastReq(BaseModel):
    """`DELETE /groups/{gid}` body — 그룹 폭파.

    인가는 **둘 중 하나**면 통과한다:
      1. create 시 pin 한 pub 로 검증되는 서명 (방장 priv 를 가진 폰)
      2. 호출자가 이 방의 `RoomMember.role == 'owner'`

    2 를 연 이유 (2026-08-20): 방장 위임(`PATCH /conversations/{id}/owner`)은
    **서명키를 넘기지 않는다** — 그 키는 방을 만든 기기에만 있다. 그래서 위임받은
    방장은 화면상 방장인데 폭파가 안 됐다. 서명만 고집하면 "위임" 이 반쪽으로
    남는다.

    서명은 여전히 유효한 경로다(키를 가진 원 방장은 role 과 무관하게 폭파 가능).
    그래서 이 필드는 **선택**이다 — 위임받은 방장은 만들 수 없기 때문이다.
    """

    signature_base64: str | None = Field(default=None, max_length=_SIG_MAX)


class GroupStateResp(BaseModel):
    """`GET /groups/{gid}/state` · `POST /groups/create` 응답 공용."""

    id: str
    room_type: str
    pinned_owner_pub_key_base64: str
    encrypted_state_blob_base64: str
    state_signature_base64: str
    updated_at: str


# -------------------------------------------------------------------------
# Master key 배포 (P2-B Step 2 · 2026-08-03)
#
# Owner 가 · 각 · 멤버에게 · X3DH 1:1 로 · 개별 봉인한 · master key envelope
# 을 · fanout · 서버는 · opaque 로 · MessageQueue 에 · 넣고 · WS push. SKDM
# (`SenderKeyDistReq`) 과 · 동일 · shape · payload 만 · 다르다.
# -------------------------------------------------------------------------


class GroupMasterKeyDistItem(BaseModel):
    """단일 recipient · envelope pair. SKDM item 과 · 동일 shape."""

    recipient_id: str = Field(min_length=1, max_length=100)
    # 상한은 · SKDM 과 · 동일 (128KB · opaque · cap). master key envelope 은 ·
    # 실제로는 · 훨씬 · 작지만 · 여유 있게.
    envelope_base64: str = Field(min_length=1, max_length=1024 * 128)


class GroupMasterKeyDistReq(BaseModel):
    """`POST /groups/{gid}/master_key_dist` body.

    Owner (또는 초대 시 · owner) 가 · 새 멤버들에게 · master key 를 · X3DH 1:1
    · 로 · 개별 봉인해 · fanout. 서버는 · envelope 을 · opaque 로 · relay 만
    · 한다.
    """

    envelopes: list[GroupMasterKeyDistItem] = Field(min_length=1, max_length=1000)


class GroupKeyDistSkipped(BaseModel):
    """키 배포에서 건너뛴 봉투 하나 (2026-10-29) — 받는 사람과 사유.

    사유는 `/messages/send` 의 `skipped` 와 같은 값이다: `"recipient_not_member"` ·
    `"blocked"` · `"recipient_private"`.
    """

    recipient_id: str
    reason: str


class GroupMasterKeyDistResp(BaseModel):
    """`POST /groups/{gid}/master_key_dist` 응답.

    `skipped` 는 건너뛴 봉투가 있을 때만 싣는다(라우트가 None 을 빼고 보낸다). 건너뛴 사람도
    `delivered` 에 들어 있다 — 옛 앱이 그 몫을 실패로 보지 않게.
    """

    status: str
    delivered: list[str]
    skipped: list[GroupKeyDistSkipped] | None = None


# -------------------------------------------------------------------------
# P2-E · 비밀 그룹 K_author · Relay-Only (2026-08-04 · Step R1)
#
# 이전 · 서버 저장 방식 (Step 2) 폐기 · 순수 · in-memory relay 로 전환.
# docs/PHASE2E_GROUP_KAUTHOR.md · 재설계. 서버는 · wrap · signature · 어느
# 것도 · 저장하지 않고 · recipient_ids 로 · WSS push 만 한다.
# -------------------------------------------------------------------------


# AES-GCM wrap · nonce(12) + ct(32) + tag(16) = 60B → base64 80자.
_WRAP_B64_MAX = 128
# Recipient fan-out 상한 · master_key_dist 와 동일 규모.
_RECIPIENTS_MAX = 1000
# GKEK 봉인 · X25519 eph_pub(32) + nonce(12) + ct(32) + tag(16) = 92B → base64 ~124.
_GKEK_WRAP_B64_MAX = 256


class GroupKAuthorRelayReq(BaseModel):
    """`POST /groups/{gid}/author_key_relay` body · relay-only · 저장 없음.

    Alice 앱이 · SEAL_KAUTHOR_UNDER_GKEK wrap 을 · 자기 로컬 캐시 후 · 서버로
    fanout push 요청. 서버는 · 저장 없이 · recipient_ids 각각에게 · WSS
    `group_kauthor_offered` push. wrap · signature · 서버 opaque · 수신자 앱이
    · 자기 로컬에서 · Ed25519 검증 후 · module 로 UNWRAP.
    """

    wrap_base64: str = Field(min_length=1, max_length=_WRAP_B64_MAX)
    signature_base64: str = Field(min_length=1, max_length=_SIG_MAX)
    recipient_ids: list[str] = Field(default_factory=list, max_length=_RECIPIENTS_MAX)


class GroupKAuthorRelayAck(BaseModel):
    """author_key_relay · revoke_relay · gkek_wrap · 공통 · relay ack.

    status="ok" · pushed=중복/self 제외한 · 실제 push 대상 수. 서버가 저장한
    것 없으므로 · 응답에 wrap · 담을 필요 없음.
    """

    status: str
    pushed: int


class GroupKAuthorRevokeRelayReq(BaseModel):
    """`POST /groups/{gid}/author_key/revoke` body · relay-only.

    Alice 자석 뗌 등 · Alice 앱이 · 자기 K_author 를 · 참여자 전원에게 · wipe
    시켜야 할 때 · recipient_ids 로 fanout 요청. 서버는 · 삭제할 저장물이 · 없
    으므로 · 그냥 · WSS `group_kauthor_revoked` push 만 한다.
    """

    recipient_ids: list[str] = Field(default_factory=list, max_length=_RECIPIENTS_MAX)


class GroupGkekWrapReq(BaseModel):
    """`POST /groups/{gid}/gkek_wrap` body · relay only · 저장 없음.

    Alice 가 · 방장 module 로 · 자기 GKEK 를 · Dave module ECIES pub 로 · 봉인
    · 그 wrapped_gkek 를 · 서버가 · Dave 에게 · WS push 만. Dave 는 · 자기 module
    · INSTALL_GKEK 로 · NVS 저장.
    """

    recipient_id: str = Field(min_length=1, max_length=100)
    wrapped_gkek_base64: str = Field(min_length=1, max_length=_GKEK_WRAP_B64_MAX)
