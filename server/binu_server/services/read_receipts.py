"""읽음 영수증 도메인 (ReadReceiptsMixin).

Phase 6 (2026-08-03) · MediaReceiptsMixin 폐기 · `create_media_access_request` +
`resolve_media_access_request` 는 함께 삭제됐다. 서버가 보호 미디어 · 접근 승인
메타를 · 관찰할 이유가 없다 (평문 MIME · 접근 상태 필드 자체를 · ChatLog 에서
지웠다 · Phase 6 Step 3). 남은 것은 순수 · 읽음 영수증 로직 뿐 · 이 클래스는
그 부분만 · 원본에서 · 그대로 · 옮겨왔다 (동작 · 시그니처 · 불변).

ConnectionManager 가 이 Mixin 을 상속하므로 `self._assert_room_member` /
`self._emit_room_event` 같은 공유 헬퍼는 런타임에 그대로 해결된다 (상속).
"""

from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import and_, select

from binu_server.db.models import ChatLog, ReadReceipt
from binu_server.db.schema_tools import ensure_room_policy
from binu_server.db.session import get_db
from binu_server.helpers import now_utc
from binu_server.schemas import ReadReceiptPayload


class ReadReceiptsMixin:
    async def upsert_read_receipt(
        self, message_id: int, username: str, payload: ReadReceiptPayload
    ) -> tuple[ReadReceipt, ChatLog]:
        status_value = payload.status.lower()
        if status_value not in {"sent", "delivered", "read"}:
            raise HTTPException(status_code=400, detail="Unsupported receipt status")
        async with get_db() as db:
            message = (
                await db.execute(select(ChatLog).where(ChatLog.id == message_id))
            ).scalar_one_or_none()
            if not message:
                raise HTTPException(status_code=404, detail="Message not found")
            await self._assert_room_member(db, message.room_id, username)
            policy = await ensure_room_policy(db, message.room_id)
            receipt = (
                await db.execute(
                    select(ReadReceipt).where(
                        and_(ReadReceipt.message_id == message_id, ReadReceipt.username == username)
                    )
                )
            ).scalar_one_or_none()
            if receipt:
                receipt.status = status_value
                receipt.device_id = payload.device_id
                receipt.read_at = payload.read_at or now_utc()
                receipt.updated_at = now_utc()
            else:
                receipt = ReadReceipt(
                    message_id=message_id,
                    username=username,
                    device_id=payload.device_id,
                    status=status_value,
                    read_at=payload.read_at or now_utc(),
                )
                db.add(receipt)
            # Start the recipient-side disappearing timer the first time a non-sender reads.
            if (
                status_value == "read"
                and message.expires_at is None
                and message.expire_after_sec
                and message.expire_after_sec > 0
                and username != message.from_user
            ):
                message.expires_at = (receipt.read_at or now_utc()) + timedelta(
                    seconds=message.expire_after_sec
                )
            await db.commit()
            await db.refresh(receipt)
            await db.refresh(message)
        if policy.read_receipt_enabled:
            await self._emit_room_event(
                message.room_id,
                "message.read",
                {
                    "message_id": message.id,
                    "conversation_id": message.room_id,
                    "username": username,
                    "status": receipt.status,
                    "read_at": receipt.read_at.isoformat() if receipt.read_at else None,
                },
            )
        return receipt, message
