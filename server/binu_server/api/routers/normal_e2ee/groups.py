"""정상 그룹채팅 SKDM 릴레이 (`/groups/sender_key_dist*`) — Phase 1 M8 · P2-B.

P2-B 이전엔 서버가 owner_id · 멤버 목록 (`NormalGroup` · `NormalGroupMember`)
을 알고 · SKDM fanout · 멤버 여부 확인 · 그룹 생성/초대/나가기 라우터도 여기서
관리했다. P2-B (2026-08-03) 로 이 모든 · 서버 평문 저장은 봉인 GroupState
(`groups` 테이블 · `api/routers/groups.py`) 로 이관됐다.

남은 스코프:
    1. `POST /groups/sender_key_dist` · SKDM opaque fanout.
    2. `POST /groups/{group_id}/sender_key_dist/request` · UnknownGroup 복구.

폐기된 스코프 (봉인 GroupState 로 이관):
    - `POST /groups/create` · `POST /groups/invite` · `POST /groups/leave` · `GET /groups/{gid}/members`.

SKDM 릴레이는 · 서버가 · 멤버 목록을 · 알지 못하므로 · 클라이언트가 · 계산한
recipient 리스트를 · 그대로 · fan-out · 한다. 신뢰 경계는 이미 클라이언트
(Sealed Sender · X3DH · 봉인 blob) 로 넘어갔다. 다만 봉투마다 `/messages/send` 의
단톡 봉투와 같은 판정(서버 방 멤버십 · 방 행이 없으면 차단 · 비공개)은 건다 (2026-10-29).
"""

import asyncio
import logging
import uuid

from fastapi import APIRouter, Header, HTTPException

from binu_server.api.deps import get_current_username
from binu_server.api.routers.normal_e2ee.messages import group_key_envelope_verdict
from binu_server.db import session as _db_session
from binu_server.db.normal_e2ee import MessageQueue
from binu_server.helpers import now_utc
from binu_server.schemas.normal_e2ee import (
    SenderKeyDistReq,
    SenderKeyDistRequestReq,
)

router = APIRouter()
logger = logging.getLogger(__name__)


@router.post("/groups/sender_key_dist")
async def sender_key_dist(
    body: SenderKeyDistReq, authorization: str | None = Header(default=None)
):
    """SKDM · 발신자가 · 각 수신자별로 만든 · OuterEnvelope 를 · 큐에 fan-out.

    서버는 봉인 GroupState 를 못 열지만, 봉투마다 `/messages/send` 의 단톡 봉투와 같은 판정을
    건다 (2026-10-29 · `group_key_envelope_verdict`). 예전에는 아무 검사 없이 아무 `group_id` 로
    아무에게나 큐 · 라이브 push 를 했다 — 받는 앱은 모르는 그룹이라도 Sender Chain 을 설치하고
    그 뒤 단톡 메시지를 알림과 함께 띄웠다. 지어낸 `g_` id 로 차단 · 비공개 게이트를 건너뛰었다.

    - 서버에 방 행이 있는 진짜 단톡 → 멤버십만 본다. 멤버에게는 예전처럼 배달한다(멤버끼리의
      차단은 보지 않는다). 보내는 사람이 멤버가 아니면 `/messages/send` 처럼 403 이다.
    - 방에 없는 받는 사람 · 방 행이 없는 id 의 차단한 쌍 · 승인 전 비공개 계정 → 그 봉투만
      건너뛴다(큐 · 라이브 push 없음).

    응답 모양은 옛 앱 그대로다. 건너뛴 사람도 `delivered` 에 넣는다 — 앱은 `delivered` 에 없는
    사람에게 다음 발신마다 SKDM 을 다시 봉인해 보낸다(`skdm-delivery-tracker`). 빼면 그때마다
    그 사람과의 1:1 Ratchet 만 앞서 가고, 막힌 쪽은 차단을 알아챌 수 있다. `/messages/send` 가
    건너뛴 봉투에도 200 + receipt 를 주는 것과 같은 규율이다. 무엇을 왜 건너뛰었는지는 건너뛴
    것이 있을 때만 `skipped` 로 덧붙이고(옛 앱은 모르는 키를 무시한다), `fanout_count` 는 실제로
    큐에 넣은 수다.
    """
    sender = await get_current_username(authorization)
    fanout_count = 0
    delivered: list[str] = []
    skipped: list[dict[str, str]] = []
    push_items: list[tuple[str, dict]] = []
    async with _db_session.AsyncSessionLocal() as session:
        for env in body.envelopes:
            verdict = await group_key_envelope_verdict(
                session, body.group_id, sender, env.recipient_id
            )
            if verdict == "sender_not_member":
                # 아직 commit 전이라 앞에서 add 한 봉투도 함께 버려진다.
                raise HTTPException(status_code=403, detail="not a member of this group")
            if verdict is not None:
                delivered.append(env.recipient_id)
                skipped.append({"recipient_id": env.recipient_id, "reason": verdict})
                continue
            receipt_id = uuid.uuid4().hex
            # conversation_id · **필수** · 수신측 앱의 · normal-message-ws · processDelivery
            # 는 · 이 값이 · `g_`/`sg_` prefix 이면 · normal-group-ws 가 · 처리하도록 · skip
            # 한다. 이 필드가 · 없으면 · 정상 1:1 처리 파이프라인이 · SKDM 봉투를 · Ratchet
            # 으로 · 잘못 · decode 시도 · `InnerEnvelopeKindMismatch` · 봉투가 · 성공하는
            # 경우 · 정상 1:1 store 에 · groupId 문자열이 · 저장돼 · 상대 1:1 방에 · g_...
            # 이 · 텍스트로 · 뜬다 (2026-08-03 재현). 각 recipient 큐 · WS push · 모두 실음.
            session.add(
                MessageQueue(
                    recipient_id=env.recipient_id,
                    envelope_base64=env.envelope_base64,
                    delivery_receipt_id=receipt_id,
                    queued_at=now_utc(),
                    conversation_id=body.group_id,
                )
            )
            fanout_count += 1
            delivered.append(env.recipient_id)
            push_items.append(
                (
                    env.recipient_id,
                    {
                        "delivery_receipt_id": receipt_id,
                        "envelope_base64": env.envelope_base64,
                        "conversation_id": body.group_id,
                    },
                )
            )
        await session.commit()

    # 큐 commit 이후 live subscriber 에게 즉시 push. send_message 와 동일 규율:
    # send_json 실패가 HTTP 응답을 지연시키지 않도록 fire-and-forget. 이 push 가
    # 빠지면 SKDM 이 큐에는 쌓이지만 online recipient 에게 도달하지 않아 다음 재접
    # 속 때까지 group decode 가 UnknownGroup 으로 실패한다 (2026-08-02 실기기 · 두
    # 폰 · testt · 발송 · failed 증상의 근본 원인).
    from binu_server.api.routers.normal_e2ee.messages import _push_to_recipient

    for recipient_id, item in push_items:
        asyncio.create_task(_push_to_recipient(recipient_id, item))

    # 클라이언트 (`decodeSenderKeyDistributionResponse`) 는 · `delivered` 목록으로
    # · retry 대상을 · 계산. `status` · `fanout_count` 는 · 하위 호환 · 관측용.
    resp: dict = {"status": "ok", "fanout_count": fanout_count, "delivered": delivered}
    if skipped:
        logger.info(
            "SKDM envelopes skipped group=%s skipped=%s",
            body.group_id,
            [(s["recipient_id"], s["reason"]) for s in skipped],
        )
        resp["skipped"] = skipped
    return resp


@router.post("/groups/{group_id}/sender_key_dist/request")
async def request_sender_key_dist(
    group_id: str,
    body: SenderKeyDistRequestReq,
    authorization: str | None = Header(default=None),
):
    """UnknownGroup · 자동 복구용 · SKDM 재요청 relay.

    수신자 (requester) 가 · 로컬 · Sender Chain 이 · 없어 · 그룹 메시지 복호에 ·
    실패한 상황에서 · 이 endpoint 를 · 호출. 서버는 · sender 에게 · WS signal ·
    `sender_key_dist_request` 를 · push · sender 는 · 새 SKDM 을 · requester
    에게 · 재배포한다. Fire-and-forget · sender 오프라인이어도 · 응답은 · 200
    (다음 접속 시 · 큐 · X · WS signal 은 · 즉시 · 폐기).

    보안 (P2-B 이후):
    - JWT sub 로 requester_id · 신뢰 · body 에는 · sender_id 만.
    - 봉인 GroupState · 시대엔 · 서버가 · 멤버 · 알지 못하므로 · 멤버 확인 · 삭제.
      클라이언트 신뢰 · 경계로 · 이동 (봉인 blob · Sealed Sender · 서명 검증).
    - Zero-knowledge · 서버는 · 봉투를 · 만들지 않는다 · sender 앱이 · 봉인/발송.
    """
    from binu_server.api.routers.normal_e2ee.messages import _push_to_recipient, push_or_hold

    requester = await get_current_username(authorization)
    payload = {
        "kind": "sender_key_dist_request",
        "group_id": group_id,
        "requester_id": requester,
    }
    # 새 앱의 요청(`persist`)은 sender 가 오프라인이면 보관했다가 다음 접속 때 전한다 (2026-11-11).
    # 예전엔 버렸고, 모두가 한꺼번에 앱을 켜는 동안 요청이 사라져 단톡 메시지를 영영 못 열었다.
    # 옛 앱의 요청은 예전처럼 바로 전하고 끝낸다(`SenderKeyDistRequestReq.persist` 주석).
    if body.persist:
        await push_or_hold(body.sender_id, payload, f"skdm:{group_id}:{requester}")
    else:
        await _push_to_recipient(body.sender_id, payload)
    return {"status": "ok"}
