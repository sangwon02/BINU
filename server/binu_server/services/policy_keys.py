"""대화 정책·방 멤버십 단언 메서드 (ConnectionManager 에서 추출한 PolicyKeysMixin).

왜: 모놀리스 ConnectionManager 에서 "대화 정책(conversation policy)" · "방 멤버십
단언(_assert_room_member)" 도메인 메서드만 떼어내 표면을 줄인다. 동작은 그대로 —
메서드 본문을 한 줄도 바꾸지 않고 옮기기만 한다. ConnectionManager 가 이 Mixin 을
상속하므로 self._emit_room_event 같은 다른 도메인의 헬퍼는 런타임에 그대로 해결된다.
역으로 _assert_room_member 는 messaging·devices·receipt·media 등 ConnectionManager
에 남아 있는 메서드가 self 로 호출하는데, 그 호출 역시 상속으로 해결된다.

P2-CD Step 2 · SecretConversationKey (get/save_secret_conversation_key) 메서드는
폐기됐다. K_author 는 peer 축이라 방 축 wrap 이 필요 없다. Step 3 에서 peer 축
정책 메타 서비스 (services/peer_kauthor.py) 를 신설해 K_author 라우터가 그것을
직접 참조한다 — 이 Mixin 은 방 축 대화 정책만 담당한다.

ensure_room_policy 는 ConnectionManager 의 메서드가 아니라 schema_tools 의 모듈 함수이고,
normalize_policy_payload / serialize_policy 는 binu_server.serialization 의 함수이므로
옮기지 않고 그대로 import 한다.
"""

from fastapi import HTTPException
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from binu_server.db.models import ConversationPolicy, RoomMember
from binu_server.db.schema_tools import ensure_room_policy
from binu_server.db.session import get_db
from binu_server.helpers import now_utc
from binu_server.schemas import ConversationPolicyPayload
from binu_server.serialization import normalize_policy_payload, serialize_policy


class PolicyKeysMixin:
    async def _assert_room_member(self, db: AsyncSession, room_id: str, username: str):
        member = (
            await db.execute(
                select(RoomMember).where(
                    and_(RoomMember.room_id == room_id, RoomMember.username == username)
                )
            )
        ).scalar_one_or_none()
        if not member:
            raise HTTPException(status_code=403, detail="Room access denied")

    async def get_conversation_policy(self, room_id: str, username: str) -> ConversationPolicy:
        async with get_db() as db:
            await self._assert_room_member(db, room_id, username)
            policy = await ensure_room_policy(db, room_id)
            await db.commit()
            await db.refresh(policy)
            return policy

    async def save_conversation_policy(
        self, room_id: str, username: str, payload: ConversationPolicyPayload
    ) -> ConversationPolicy:
        data = normalize_policy_payload(payload)
        async with get_db() as db:
            await self._assert_room_member(db, room_id, username)
            policy = await ensure_room_policy(db, room_id)
            for key, value in data.items():
                setattr(policy, key, value)
            policy.updated_at = now_utc()
            await db.commit()
            await db.refresh(policy)
        await self._emit_room_event(
            room_id,
            "conversation.updated",
            {"conversation_id": room_id, "policy": serialize_policy(policy)},
        )
        return policy
