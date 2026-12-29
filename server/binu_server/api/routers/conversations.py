"""conversations 라우터.

P2-CD Step 1 이후 · 1:1 대화는 서버에서 완전히 폐기한다. 그룹만 남는다.

- 1:1 관련 엔드포인트는 라우트 자체를 남겨 두되 항상 410 Gone 을 반환한다.
  구클라이언트가 남아 있어도 조용히 실패하지 않고 명확한 신호를 받게 한다.
- GET /conversations 는 유지하되 서비스 계층에서 그룹만 반환한다.
- 그룹 정책 (get/put policy) 라우트는 그대로 유지 — 이 라우터에서는
  그룹 방의 정책 조회/저장에만 쓰인다.
"""

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

from binu_server.api.deps import get_current_username, manager
from binu_server.api.routers.normal_devices import me_or_pc as _me_or_pc
from binu_server.db.session import get_db
from binu_server.schemas import ConversationPolicyPayload
from binu_server.security.pc_tokens import is_pc_token
from binu_server.serialization import serialize_policy
from binu_server.services import relationships
from binu_server.services.peer_kauthor import is_copresence_required, set_copresence


class PeerCopresencePayload(BaseModel):
    """`PUT /peers/{peer_user_id}/copresence` body."""

    required: bool

# noqa · get_current_username · manager 는 유지 라우트에서만 사용된다. 폐기 라우트는
# 인증 검사조차 하지 않는다 — 어차피 410 이라 body/auth 를 파싱할 필요가 없다.

router = APIRouter()


# ---------------------------------------------------------------------------
# 유지 · 그룹만 반환
# ---------------------------------------------------------------------------


@router.get("/conversations")
async def get_conversations(
    type: str | None = None, authorization: str | None = Header(default=None)
):
    """그룹/비밀 그룹만 반환. 1:1 (normal/secret) 은 서비스에서 제외."""
    username = await _me_or_pc(authorization)
    if is_pc_token((authorization or "")[7:].strip()):
        type = "group"  # PC 비누는 일반 단톡만(비밀 단톡은 휴대폰에만)
    return await manager.list_conversations(username, type.lower() if type else None)


@router.get("/conversations/{room_id}/policy")
async def get_conversation_policy(room_id: str, authorization: str | None = Header(default=None)):
    return serialize_policy(
        await manager.get_conversation_policy(room_id, await get_current_username(authorization))
    )


@router.put("/conversations/{room_id}/policy")
async def put_conversation_policy(
    room_id: str, body: ConversationPolicyPayload, authorization: str | None = Header(default=None)
):
    return serialize_policy(
        await manager.save_conversation_policy(
            room_id, await get_current_username(authorization), body
        )
    )


# ---------------------------------------------------------------------------
# 폐기 · 410 Gone
#
# 앱은 P2-CD Step 4 에서 peer-based 흐름으로 전환된다. 그전까지 구클라가 이 경로를
# 계속 호출해도 서버는 명확히 "폐기" 신호를 준다.
# ---------------------------------------------------------------------------


_DIRECT_DEPRECATED_DETAIL = "1:1 conversations are deprecated · use peer-based flow"
_SECRET_META_DEPRECATED_DETAIL = "secret-key-meta is deprecated · K_author is peer-based now"
_PER_SENDER_DEPRECATED_DETAIL = "per-sender-keys is deprecated · K_author is peer-based now"
_COPRESENCE_DEPRECATED_DETAIL = "copresence is deprecated · scoped to peer, not room"


@router.post("/conversations/direct")
async def create_direct_conversation_gone():
    raise HTTPException(status_code=410, detail=_DIRECT_DEPRECATED_DETAIL)


@router.delete("/conversations/{room_id}/blast")
async def blast_conversation_gone(room_id: str):
    """폐기. 이 엔드포인트는 원래 비밀 1:1 방 폭파 전용이었다.

    1:1 은 P2-CD 로 서버에서 완전히 사라졌으므로 항상 410 Gone.
    비밀 그룹 폭파는 P2-E 로 정상 그룹 lifecycle 로 통합됐다.
    """
    raise HTTPException(status_code=410, detail=_DIRECT_DEPRECATED_DETAIL)


@router.get("/conversations/{room_id}/secret-key-meta")
async def get_secret_conversation_key_meta_gone(room_id: str):
    raise HTTPException(status_code=410, detail=_SECRET_META_DEPRECATED_DETAIL)


@router.put("/conversations/{room_id}/secret-key-meta")
async def put_secret_conversation_key_meta_gone(room_id: str):
    raise HTTPException(status_code=410, detail=_SECRET_META_DEPRECATED_DETAIL)


@router.put("/conversations/{room_id}/per-sender-keys")
async def put_per_sender_key_gone(room_id: str):
    raise HTTPException(status_code=410, detail=_PER_SENDER_DEPRECATED_DETAIL)


@router.get("/conversations/{room_id}/per-sender-keys/{sender}")
async def get_per_sender_key_gone(room_id: str, sender: str):
    raise HTTPException(status_code=410, detail=_PER_SENDER_DEPRECATED_DETAIL)


@router.get("/conversations/{room_id}/copresence")
async def get_copresence_gone(room_id: str):
    raise HTTPException(status_code=410, detail=_COPRESENCE_DEPRECATED_DETAIL)


@router.put("/conversations/{room_id}/copresence")
async def put_copresence_gone(room_id: str):
    raise HTTPException(status_code=410, detail=_COPRESENCE_DEPRECATED_DETAIL)


# ---------------------------------------------------------------------------
# peer 축 copresence · 위 410 이 가리키던 대체 경로
#
# P2-CD 에서 1:1 서버 방을 없애며 방 축 copresence 를 410 으로 막았는데, 대체
# 경로를 만들지 않았다. 서버의 강제 로직 (`is_copresence_required` 가 K_author
# 발급을 막는다) 은 살아 있었지만 **켜는 문이 없어** 비밀 1:1 의 "내 메시지 잠금"
# 을 아무도 켤 수 없었다 (2026-08-06 실기기 · PUT 410 → 앱이 토글을 되돌림).
#
# 관계는 방향성을 갖는다 — 여기서 저장하는 값은 "내가 이 상대에게 내 K_author 를
# 줄 때 동시 접속을 요구하는가" 이며, 상대 쪽 설정과 독립이다.
# ---------------------------------------------------------------------------


@router.get("/peers/{peer_user_id}/copresence")
async def get_peer_copresence(
    peer_user_id: str, authorization: str | None = Header(default=None)
):
    username = await get_current_username(authorization)
    async with get_db() as db:
        required = await is_copresence_required(db, username, peer_user_id)
    return {"peer_user_id": peer_user_id, "copresence_required": required}


@router.put("/peers/{peer_user_id}/copresence")
async def put_peer_copresence(
    peer_user_id: str,
    body: PeerCopresencePayload,
    authorization: str | None = Header(default=None),
):
    username = await get_current_username(authorization)
    if peer_user_id == username:
        raise HTTPException(status_code=400, detail="cannot set copresence against self")
    # 친구 (서로 추가) 만 허용 — 비밀 1:1 동시 접속 설정이다. 없으면 임의 사용자 이름으로
    # peer_kauthor_meta row 를 무한히 만들 수 있다. 판정은 `services/relationships.py`
    # (2026-10-27 · 같은 규칙, 쿼리만 옮겼다 — 차단하면 Follow 가 지워져 여기서도 막힌다).
    async with get_db() as db:
        if not await relationships.is_mutual(db, username, peer_user_id):
            raise HTTPException(status_code=403, detail="Peer relation not established")
        await set_copresence(db, username, peer_user_id, body.required)
        await db.commit()
    return {"peer_user_id": peer_user_id, "copresence_required": body.required}
