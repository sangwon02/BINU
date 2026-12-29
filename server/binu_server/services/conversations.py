"""대화(conversation) 목록 메서드 (ConversationsMixin).

P2-CD Step 1 이후 · 1:1 대화 (normal · secret) 는 서버에서 완전히 폐기했다.
남은 것은 그룹 (group · secret_group) 만이다. 1:1 방 생성 · 재사용 · 제목 파싱
헬퍼는 모두 삭제됐다 — 라우터가 410 을 반환하므로 사용처가 없다.

ConnectionManager 가 이 Mixin 을 상속하므로 self._find_room_id_by_name /
self.create_room / self.join_room_by_id / self._gen_room_id 같은 공유 헬퍼는
런타임에 그대로 해결된다.
"""

from sqlalchemy import and_, desc, func, or_, select

from binu_server.db.models import (
    ChatLog,
    ReadReceipt,
    Room,
    RoomMember,
)
from binu_server.db.session import get_db
from binu_server.serialization import (
    compute_durable_receipt_status,
    serialize_conversation_summary,
)

# 목록에서 노출할 conversation_type 화이트리스트. 1:1 (normal · secret) 은 P2-CD
# 로 서버에서 폐기됐다 — 대화 목록은 앱이 친구/로컬 이력에서 파생한다.
_GROUP_CONVERSATION_TYPES: tuple[str, ...] = ("group", "secret_group")


class ConversationsMixin:
    async def join_or_create_by_name(self, name: str, username: str) -> str:
        rid = await self._find_room_id_by_name(name)
        if not rid:
            rid = (await self.create_room(name, username))["id"]
        await self.join_room_by_id(rid, username)
        return rid

    async def list_conversations(
        self, username: str, conversation_type: str | None = None
    ) -> list[dict]:
        """멤버로 속한 그룹 대화만 반환한다.

        P2-CD 로 1:1 (normal · secret) 은 서버에서 폐기됐다. 옛 row 가 남아 있어도
        노출하지 않도록 화이트리스트로 그룹만 통과시킨다 — 개발 데이터 리셋 전에
        clients 로 새는 것을 막는 안전망이다.
        """
        async with get_db() as db:
            stmt = (
                select(Room)
                .join(RoomMember, Room.id == RoomMember.room_id)
                .where(
                    RoomMember.username == username,
                    Room.conversation_type.in_(_GROUP_CONVERSATION_TYPES),
                )
                .order_by(desc(Room.last_message_ts), desc(Room.created_at))
            )
            if conversation_type:
                requested = conversation_type.lower()
                if requested not in _GROUP_CONVERSATION_TYPES:
                    # 1:1 type 필터로 들어오면 조용히 빈 배열 — 4xx 는 앱이 아직
                    # 옛 필터를 보낼 수 있어서 피한다(P2-CD Step 4 에서 앱 정리).
                    return []
                stmt = stmt.where(Room.conversation_type == requested)
            rooms = (await db.execute(stmt)).scalars().all()
            # 뷰어 기준 안읽은 메시지 수 — 방별로, 내가 보내지 않았고 삭제되지 않은
            # 일반 메시지 중 내 read 영수증이 없는 것을 센다(read_receipts 안티조인).
            # system 라인·비밀 봉투(영수증이 안 달림)는 제외, 내 참여(joined_at)
            # 이전 메시지도 제외해 그룹 늦참여자에게 과거분이 쌓이지 않게 한다.
            unread_rows = await db.execute(
                select(ChatLog.room_id, func.count(ChatLog.id))
                .select_from(ChatLog)
                .join(
                    RoomMember,
                    and_(
                        RoomMember.room_id == ChatLog.room_id,
                        RoomMember.username == username,
                    ),
                )
                .outerjoin(
                    ReadReceipt,
                    and_(
                        ReadReceipt.message_id == ChatLog.id,
                        ReadReceipt.username == username,
                        ReadReceipt.status == "read",
                    ),
                )
                .where(
                    ChatLog.from_user != username,
                    ChatLog.deleted_at.is_(None),
                    ChatLog.kind != "system",
                    ChatLog.secret_payload_ref.is_(None),
                    ReadReceipt.id.is_(None),
                    or_(RoomMember.joined_at.is_(None), ChatLog.ts >= RoomMember.joined_at),
                )
                .group_by(ChatLog.room_id)
            )
            unread_by_room = {room_id: count for room_id, count in unread_rows.all()}
            items = []
            for room in rooms:
                # role 까지 함께 뽑는다. 예전에는 username 만 뽑아 `my_role` 을
                # serializer 에 넘기지 못했고, 그래서 목록 응답의 `my_role` 이 **항상
                # null** 이었다. 앱은 그 값으로 방장 권한 UI 를 켜므로(강퇴 · 방장
                # 위임 · 부방장 임명 · 정보/공지 수정 · 초대 링크 · 방장 전용 모드)
                # 방장 본인에게도 그 메뉴가 통째로 안 보였다 (2026-08-16 감사).
                member_rows = (
                    await db.execute(
                        select(RoomMember.username, RoomMember.role, RoomMember.joined_at).where(
                            RoomMember.room_id == room.id
                        )
                    )
                ).all()
                participants = [row[0] for row in member_rows]
                my_role = next(
                    (row[1] for row in member_rows if row[0] == username),
                    None,
                )
                last_message = None
                receipt_status = None
                if room.last_message_ts is not None:
                    last_message = (
                        (
                            await db.execute(
                                select(ChatLog)
                                .where(
                                    and_(
                                        ChatLog.room_id == room.id,
                                        ChatLog.ts == room.last_message_ts,
                                    )
                                )
                                .order_by(ChatLog.id.desc())
                            )
                        )
                        .scalars()
                        .first()
                    )
                if last_message:
                    receipt_rows = (
                        (
                            await db.execute(
                                select(ReadReceipt).where(ReadReceipt.message_id == last_message.id)
                            )
                        )
                        .scalars()
                        .all()
                    )
                    receipt_status = compute_durable_receipt_status(
                        viewer_username=username,
                        sender_username=last_message.from_user,
                        participant_usernames=participants,
                        receipt_rows=receipt_rows,
                    )
                items.append(
                    serialize_conversation_summary(
                        room,
                        participants,
                        receipt_status,
                        my_role=my_role,
                        unread_count=unread_by_room.get(room.id, 0),
                        joined_at={row[0]: row[2].isoformat() for row in member_rows if row[2]},
                    )
                )
            return items
