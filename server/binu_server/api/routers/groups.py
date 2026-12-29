"""봉인 GroupState 라우터 (P2-B · 2026-08-03).

정상 · 비밀 그룹 공통. 서버는 pinned Ed25519 pub 로 signature 검증만 하고
blob 자체는 열지 못한다. owner_id · 멤버 목록 · 이름 · description 은 blob
안에만 존재.

기존 `POST /normal_e2ee/groups/*` (create · invite · leave · members) 는 P2-B
Step 1-C 에서 폐기 (봉인 GroupState 로 이관). SKDM 라우터 (sender_key_dist ·
sender_key_dist/request) 는 그대로 유지 — SKDM 은 X3DH fanout 이라 봉인
blob 과 무관.

P2-B Step 2 · 2026-08-03 · master_key_dist 추가:
    `POST /groups/{gid}/master_key_dist` · 그룹 마스터 키 배포. Owner 가 각
    멤버에게 X3DH 1:1 로 개별 봉인한 master key envelope 을 · 이 endpoint 로
    · fanout · 서버는 opaque envelope 을 MessageQueue 에 넣고 · 온라인 수신자
    에게 WS push. SKDM 과 동일한 fanout 규율 · payload 만 다르다 (envelope 안
    에 group master key 32B + gid). 서버는 어느 값도 열지 못한다.
"""

from __future__ import annotations

import asyncio
import base64
import logging
import uuid

from fastapi import APIRouter, Header, HTTPException

from binu_server.api.deps import get_current_username
from binu_server.api.routers.normal_e2ee.messages import group_key_envelope_verdict
from binu_server.db import session as _db_session
from binu_server.db.normal_e2ee import MessageQueue
from binu_server.helpers import now_utc
from binu_server.schemas.group import (
    GroupBlastReq,
    GroupCreateReq,
    GroupGkekWrapReq,
    GroupKAuthorRelayAck,
    GroupKAuthorRelayReq,
    GroupKAuthorRevokeRelayReq,
    GroupKeyDistSkipped,
    GroupMasterKeyDistReq,
    GroupMasterKeyDistResp,
    GroupStateResp,
    GroupStateUpdateReq,
)
from binu_server.services import groups as groups_service

router = APIRouter()
logger = logging.getLogger(__name__)


def _to_resp(row) -> GroupStateResp:
    return GroupStateResp(
        id=row.id,
        room_type=row.room_type,
        pinned_owner_pub_key_base64=base64.b64encode(bytes(row.pinned_owner_pub_key)).decode(
            "ascii"
        ),
        encrypted_state_blob_base64=base64.b64encode(bytes(row.encrypted_state_blob)).decode(
            "ascii"
        ),
        state_signature_base64=base64.b64encode(bytes(row.state_signature)).decode("ascii"),
        updated_at=(row.updated_at or row.created_at).isoformat(),
    )


@router.post("/groups/create", status_code=201, response_model=GroupStateResp)
async def create_group(
    body: GroupCreateReq, authorization: str | None = Header(default=None)
) -> GroupStateResp:
    """새 봉인 GroupState 생성. pinned pub 로 signature verify 후 저장.

    호출자가 **이 id 의 방을 만든 방장**일 때만 받는다(`services.groups.create_group`).
    """
    actor = await get_current_username(authorization)
    pub = groups_service.decode_b64(
        body.pinned_owner_pub_key_base64, field="pinned_owner_pub_key_base64"
    )
    blob = groups_service.decode_b64(
        body.encrypted_state_blob_base64, field="encrypted_state_blob_base64"
    )
    sig = groups_service.decode_b64(
        body.state_signature_base64, field="state_signature_base64"
    )
    async with _db_session.AsyncSessionLocal() as session:
        row = await groups_service.create_group(
            session,
            group_id=body.id,
            actor=actor,
            room_type=body.room_type,
            pinned_owner_pub_key=pub,
            encrypted_state_blob=blob,
            state_signature=sig,
        )
    return _to_resp(row)


@router.put("/groups/{group_id}/state", response_model=GroupStateResp)
async def update_group_state(
    group_id: str,
    body: GroupStateUpdateReq,
    authorization: str | None = Header(default=None),
) -> GroupStateResp:
    """봉인 GroupState 업데이트. pinned pub 로 signature verify 후 저장.

    owner 이양 · rotate 는 · 지원 안 함 (별도 · 프로토콜 · P2-B 후속 스텝).
    """
    await get_current_username(authorization)
    blob = groups_service.decode_b64(
        body.encrypted_state_blob_base64, field="encrypted_state_blob_base64"
    )
    sig = groups_service.decode_b64(
        body.state_signature_base64, field="state_signature_base64"
    )
    async with _db_session.AsyncSessionLocal() as session:
        row = await groups_service.update_group_state(
            session,
            group_id=group_id,
            encrypted_state_blob=blob,
            state_signature=sig,
        )
    return _to_resp(row)


@router.delete("/groups/{group_id}")
async def blast_group(
    group_id: str,
    body: GroupBlastReq,
    authorization: str | None = Header(default=None),
) -> dict:
    """그룹 폭파 — 방장 인가 후 group row 삭제. 멱등 (없으면 조용히 ok).

    인가는 **둘 중 하나**다: pinned key 서명, 또는 호출자가 이 방의 role='owner'.
    위임(`PATCH /conversations/{id}/owner`)은 서명키를 넘기지 않으므로 서명만
    고집하면 위임받은 방장이 폭파를 못 한다 (2026-08-20).

    ⚠️ 순서 — 앱은 **먼저** `room_blast` 신호를 멤버들에게 릴레이하고 그 다음
    이 엔드포인트를 부른다. 반대로 하면 group row 가 사라진 뒤라 릴레이 대상
    계산에서 멤버가 안 잡혀 아무에게도 폐기 지시가 가지 않는다.
    """
    actor = await get_current_username(authorization)
    sig = (
        groups_service.decode_b64(body.signature_base64, field="signature_base64")
        if body.signature_base64
        else None
    )
    async with _db_session.AsyncSessionLocal() as session:
        await groups_service.delete_group(
            session, group_id=group_id, signature=sig, actor=actor
        )
    # 존재 여부를 응답으로 알려 주지 않는다 — 있었든 없었든 같은 ok.
    return {"status": "ok"}


@router.get("/groups/{group_id}/state", response_model=GroupStateResp)
async def get_group_state(
    group_id: str, authorization: str | None = Header(default=None)
) -> GroupStateResp:
    """봉인 GroupState 조회. blob 은 opaque · 멤버 아니어도 조회 가능.

    이유: blob 자체가 · 봉인 · 이라 · 열지 못하고 · 멤버십 · 확인 · 하려면 ·
    서버가 · blob 을 · 열어야 하는 · 모순. bearer · 만으로 · 충분 (스팸 방지).
    """
    await get_current_username(authorization)
    async with _db_session.AsyncSessionLocal() as session:
        row = await groups_service.get_group_state(session, group_id=group_id)
    return _to_resp(row)


@router.post(
    "/groups/{group_id}/master_key_dist",
    response_model=GroupMasterKeyDistResp,
    # 건너뛴 것이 없으면 `skipped` 키 자체를 싣지 않는다 — 평소 응답은 예전과 같은 모양.
    response_model_exclude_none=True,
)
async def master_key_dist(
    group_id: str,
    body: GroupMasterKeyDistReq,
    authorization: str | None = Header(default=None),
) -> GroupMasterKeyDistResp:
    """그룹 마스터 키 배포 · opaque fanout · P2-B Step 2 (2026-08-03).

    Owner 가 · 각 · 멤버에게 · X3DH 1:1 로 · 개별 봉인한 · master key envelope
    을 · body.envelopes 로 · fanout. 서버는:

      1. 각 · envelope 을 · MessageQueue 에 · insert (recipient 별).
      2. commit 이후 · online recipient 에게 · WS push (fire-and-forget · SKDM
         · 동일 · 규율).
      3. Zero-knowledge · body 안 · master key 자체는 · X3DH · Sealed Sender
         · 로 · 봉인되어 · 있어 · 서버는 · 열지 못한다.

    group_id · path 파라미터는 · 형식 검증이 없다. 봉인 GroupState 가 · 있어도 ·
    서버가 · 멤버를 · 열 수 · 없으므로 · 신뢰 · 경계는 · 클라이언트로 · 이동
    (envelope 안 · X3DH signature · 검증).

    다만 봉투마다 SKDM 과 같은 판정을 건다 (2026-10-29 · `group_key_envelope_verdict`).
    예전에는 아무 검사 없이 아무 id 로 아무에게나 큐 · push 했다 — 받는 앱은 모르는 그룹의
    마스터 키도 설치하고, `g_` · `sg_` 가 아닌 id 의 프레임은 1:1 파이프라인으로 열어 1:1 차단 ·
    비공개 게이트를 건너뛰었다.

    - 서버에 방 행이 있는 진짜 단톡 → 멤버십만 본다. 멤버에게는 예전처럼 배달한다. 보내는
      사람이 멤버가 아니면 403.
    - 방에 없는 받는 사람 · 방 행이 없는(또는 형식이 다른) id 의 차단한 쌍 · 승인 전 비공개
      계정 → 그 봉투만 건너뛴다. 응답은 SKDM 과 같다 — 건너뛴 사람도 `delivered` 에 넣고,
      건너뛴 것이 있을 때만 `skipped` 를 덧붙인다(옛 앱은 `delivered` 만 본다).
    """
    sender = await get_current_username(authorization)
    delivered: list[str] = []
    skipped: list[GroupKeyDistSkipped] = []
    push_items: list[tuple[str, dict]] = []
    async with _db_session.AsyncSessionLocal() as session:
        for env in body.envelopes:
            verdict = await group_key_envelope_verdict(session, group_id, sender, env.recipient_id)
            if verdict == "sender_not_member":
                # 아직 commit 전이라 앞에서 add 한 봉투도 함께 버려진다.
                raise HTTPException(status_code=403, detail="not a member of this group")
            if verdict is not None:
                delivered.append(env.recipient_id)
                skipped.append(GroupKeyDistSkipped(recipient_id=env.recipient_id, reason=verdict))
                continue
            receipt_id = uuid.uuid4().hex
            # conversation_id · **필수** · 앱 processDelivery 가 · `g_`/`sg_` prefix 로
            # · normal-group-ws · 라우팅. 미포함 시 · 정상 1:1 파이프라인이 · master_key
            # 봉투를 · 잘못 처리 · 상대 1:1 방에 · groupId 텍스트 노출. sender_key_dist
            # 와 · 동일 규율.
            session.add(
                MessageQueue(
                    recipient_id=env.recipient_id,
                    envelope_base64=env.envelope_base64,
                    delivery_receipt_id=receipt_id,
                    queued_at=now_utc(),
                    conversation_id=group_id,
                )
            )
            delivered.append(env.recipient_id)
            push_items.append(
                (
                    env.recipient_id,
                    {
                        "delivery_receipt_id": receipt_id,
                        "envelope_base64": env.envelope_base64,
                        "conversation_id": group_id,
                    },
                )
            )
        await session.commit()

    # commit 이후 · online recipient · 즉시 · push. SKDM 라우터와 · 동일 규율.
    from binu_server.api.routers.normal_e2ee.messages import _push_to_recipient

    for recipient_id, item in push_items:
        asyncio.create_task(_push_to_recipient(recipient_id, item))

    if skipped:
        logger.info(
            "master key envelopes skipped group=%s skipped=%s",
            group_id,
            [(s.recipient_id, s.reason) for s in skipped],
        )
    return GroupMasterKeyDistResp(status="ok", delivered=delivered, skipped=skipped or None)


# =========================================================================
# P2-E · 비밀 그룹 K_author · Relay-Only (2026-08-04 · Step R1)
#
# 이전 · Step 2 (커밋 26c769e) · PUT/GET/POST · GroupAuthorKey 테이블 저장 방식
# · 폐기. 이유:
#   - 서버 wrap 지속 저장 · module 물리 유출 시 · GKEK 뽑히면 · 옛 wrap 회고
#     복호 위험
#   - 편의성 (오프라인 참여자 fetch) · 실질 이득 없음 · Alice 오프라인이면 ·
#     revoke 확증 없이 · 옛 wrap 사용 · 오히려 · 잘못된 잠금 해제 위험
#   - 1:1 K_author 릴레이 (`kauthor.py`) · 순수 · in-memory relay · 동일 규율
#
# 신규 · 두 endpoint · 순수 relay push:
#   POST /groups/{gid}/author_key_relay  · Alice → 참여자 fanout · WSS offered
#   POST /groups/{gid}/author_key/revoke · Alice 자석 뗌 → 참여자 wipe broadcast
#   POST /groups/{gid}/gkek_wrap         · GKEK 배포 relay (기존 유지 · 이미 relay)
#
# 서버 · signature 검증 · 안 함 (relay only). 수신자 앱이 · 자기 로컬 · Ed25519
# · 검증. 서버 DB · author_key 관련 · 아무것도 · 저장 안 함.
# =========================================================================


@router.post("/groups/{group_id}/author_key_relay", response_model=GroupKAuthorRelayAck)
async def relay_group_author_key(
    group_id: str,
    body: GroupKAuthorRelayReq,
    authorization: str | None = Header(default=None),
) -> GroupKAuthorRelayAck:
    """K_author wrap · fanout relay push. self-put · JWT sub · 신뢰 소스.

    Alice 앱이 · SEAL_KAUTHOR_UNDER_GKEK wrap · 로컬 캐시 후 · 서버로 fanout
    요청. 서버는 · 저장 없이 · recipient_ids 각각에게 · WSS `group_kauthor_offered`
    push. wrap · signature · 서버 opaque · 수신자 앱이 · Ed25519 검증 후 · module
    UNWRAP.
    """
    author_id = await get_current_username(authorization)

    from binu_server.api.routers.normal_e2ee.messages import _push_to_recipient

    push_payload = {
        "kind": "group_kauthor_offered",
        "group_id": group_id,
        "author_id": author_id,
        "wrap_base64": body.wrap_base64,
        "signature_base64": body.signature_base64,
    }
    pushed = 0
    for recipient_id in body.recipient_ids:
        if recipient_id == author_id:
            continue  # 자기 자신 · push 안 함.
        asyncio.create_task(_push_to_recipient(recipient_id, push_payload))
        pushed += 1

    return GroupKAuthorRelayAck(status="ok", pushed=pushed)


@router.post(
    "/groups/{group_id}/author_key/revoke", response_model=GroupKAuthorRelayAck
)
async def revoke_group_author_key(
    group_id: str,
    body: GroupKAuthorRevokeRelayReq,
    authorization: str | None = Header(default=None),
) -> GroupKAuthorRelayAck:
    """K_author wipe · fanout relay push. 저장물 없음 · 순수 broadcast.

    Alice 자석 뗌 · Hall detach 시 · Alice 앱이 · 참여자 전원에게 · 자기 K_author
    · RAM wipe 지시. 서버는 · 삭제할 저장물 없음 · recipient_ids 각각에게 · WSS
    `group_kauthor_revoked` push 만.
    """
    author_id = await get_current_username(authorization)

    from binu_server.api.routers.normal_e2ee.messages import _push_to_recipient

    push_payload = {
        "kind": "group_kauthor_revoked",
        "group_id": group_id,
        "author_id": author_id,
    }
    pushed = 0
    for recipient_id in body.recipient_ids:
        if recipient_id == author_id:
            continue
        asyncio.create_task(_push_to_recipient(recipient_id, push_payload))
        pushed += 1

    return GroupKAuthorRelayAck(status="ok", pushed=pushed)


@router.post("/groups/{group_id}/gkek_wrap", response_model=GroupKAuthorRelayAck)
async def gkek_wrap_relay(
    group_id: str,
    body: GroupGkekWrapReq,
    authorization: str | None = Header(default=None),
) -> GroupKAuthorRelayAck:
    """GKEK 봉인 · relay only · 저장 없음.

    Alice 가 · 방장 module 로 · 자기 GKEK 를 · recipient module identity_pub (
    Ed25519 → X25519 변환) 로 · ECIES 봉인한 blob 을 · recipient 에게 · WSS push.
    저장 없음.
    """
    sender_id = await get_current_username(authorization)
    from binu_server.api.routers.normal_e2ee.messages import _push_to_recipient

    payload = {
        "kind": "group_gkek_wrap_offered",
        "group_id": group_id,
        "from_user_id": sender_id,
        "wrapped_gkek_base64": body.wrapped_gkek_base64,
    }
    pushed = 0
    if body.recipient_id != sender_id:
        asyncio.create_task(_push_to_recipient(body.recipient_id, payload))
        pushed = 1
    return GroupKAuthorRelayAck(status="ok", pushed=pushed)
