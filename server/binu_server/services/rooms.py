"""방 CRUD·라이프사이클 메서드 (ConnectionManager 에서 추출한 RoomsMixin).

왜: 모놀리스 ConnectionManager 에서 "방(room)" 도메인 메서드만 떼어내 표면을 줄인다.
동작은 그대로 — 메서드 본문을 한 줄도 바꾸지 않고 옮기기만 한다. ConnectionManager
가 이 Mixin 을 상속하므로 self._append_log / self._get_nickname /
self._push_signal_to_room_peers / self.lock / self.user_conns 같은 공유
헬퍼·상태는 런타임에 그대로 해결된다(상속).

메시징·히스토리·시그널 큐 메서드(broadcast_room_message, dm_in_room,
get_pending_messages, get_history, get_conversation_messages,
_queue_signal_for_room, _targets_in_room, _push_signal_to_room_peers,
_push_signal_to_user_secret_peers, _emit_room_event)는 이번 범위가 아니라
ConnectionManager 에 남아 있고, rooms 메서드가 self 로 호출하면 런타임에 해결된다.
"""

import secrets

from sqlalchemy import and_, delete, desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from binu_server.db import session as database
from binu_server.db.models import Room, RoomMember, User
from binu_server.db.schema_tools import ensure_room_policy
from binu_server.db.session import get_db
from binu_server.helpers import _evt, _parse_iso, now_utc


class RoomsMixin:
    def _gen_room_id(self, prefix: str = "r_") -> str:
        """Generate a fresh room id ``<prefix><8-hex>``.

        Phase A (2026-08-05 · 시그널 정합) 이후 · 정상/비밀 그룹 id (`g_` · `sg_`)
        는 · 앱이 · 256-bit groupMasterKey 로부터 · HKDF 파생해 · pre-generated 로
        · 제공한다 (서버 발급 없음). 이 함수는 · 이제 · legacy WS `create_room`
        스크래치 경로 (기본 `r_` prefix) 에서만 · 호출된다.
        """
        return f"{prefix}{secrets.token_hex(4)}"

    async def _ensure_room_by_id(
        self, room_id: str, name: str | None = None, db: AsyncSession | None = None
    ):
        close_db_after = False
        if db is None:
            db = database.AsyncSessionLocal()
            close_db_after = True
        try:
            room = (await db.execute(select(Room).where(Room.id == room_id))).scalar_one_or_none()
            if room:
                return room
            room = Room(id=room_id, name=name or room_id, created_at=now_utc())
            db.add(room)
            await db.flush()
            await ensure_room_policy(db, room_id)
            await db.commit()
            return room
        finally:
            if close_db_after:
                await db.close()

    async def _find_room_id_by_name(self, name: str) -> str | None:
        async with get_db() as db:
            room = (await db.execute(select(Room).where(Room.name == name))).scalar_one_or_none()
            return room.id if room else None

    async def _update_room_last(self, room_id: str, entry: dict):
        if entry.get("kind") == "dm":
            return
        async with get_db() as db:
            room = (await db.execute(select(Room).where(Room.id == room_id))).scalar_one_or_none()
            if room:
                room.last_message_text = entry.get("text")
                room.last_message_from = entry.get("from")
                room.last_message_kind = entry.get("kind")
                room.last_message_ts = _parse_iso(entry["ts"]) if entry.get("ts") else now_utc()
                await db.commit()

    async def create_room(self, name: str, creator: str) -> dict:
        """이름 기반 방 생성 (WS `create_room` 프레임 · `join_or_create_by_name`).

        P2-CD Step 1 이후 · `conversation_type='normal'` 은 서버에서 사라졌으므로
        여기서 만드는 방은 `group` 으로 좁힌다. 실제 정상 그룹 생성 경로는
        `/conversations/group` REST 이며(별도 서비스가 초기화 · 소유자 · 초대 등을
        처리), 이 함수는 이름만으로 만드는 legacy WS 스크래치 경로다.
        """
        rid = self._gen_room_id()
        async with get_db() as db:
            room = Room(id=rid, name=name, created_at=now_utc(), conversation_type="group")
            db.add(room)
            await db.flush()
            await ensure_room_policy(db, rid)
            await db.commit()
        creator_nickname = await self._get_nickname(creator)
        await self._append_log(
            rid, "system", f'Room "{name}" was created by {creator_nickname}', "system", "system"
        )
        return {"id": rid, "name": name, "created_at": now_utc().isoformat()}

    async def rooms_summary(self, username: str) -> list[dict]:
        async with get_db() as db:
            rooms = (
                (
                    await db.execute(
                        select(Room)
                        .join(RoomMember, Room.id == RoomMember.room_id)
                        .where(RoomMember.username == username)
                        .order_by(desc(Room.last_message_ts), desc(Room.created_at))
                    )
                )
                .scalars()
                .all()
            )
            items = []
            for room in rooms:
                members_rows = (
                    await db.execute(
                        select(User.username, User.nickname)
                        .join(RoomMember, User.username == RoomMember.username)
                        .where(RoomMember.room_id == room.id)
                    )
                ).all()
                items.append(
                    {
                        "id": room.id,
                        "name": room.name,
                        "conversation_type": room.conversation_type,
                        "members": [
                            {"username": row.username, "nickname": row.nickname or row.username}
                            for row in members_rows
                        ],
                        "member_count": len(members_rows),
                        "last": (
                            None
                            if not room.last_message_text
                            else {
                                "text": room.last_message_text,
                                "from": room.last_message_from,
                                "kind": room.last_message_kind,
                                "ts": (
                                    room.last_message_ts.isoformat()
                                    if room.last_message_ts
                                    else None
                                ),
                            }
                        ),
                    }
                )
            return items

    async def member_room_id(
        self, username: str, *, room_id: str | None = None, name: str | None = None
    ) -> str | None:
        """`username` 이 이미 멤버인 방의 id — id 또는 이름으로 찾는다. 아니면 None.

        WS `join` 프레임의 권한 검사용(2026-11-22). 방을 만들지 않고, 멤버가 아닌 방은
        있어도 None 이다(방 존재 여부를 알려 주지 않는다). 이름이 같은 방이 여럿이면
        그중 멤버인 방 하나를 돌려준다.
        """
        if not room_id and not name:
            return None
        cond = Room.id == room_id if room_id else Room.name == name
        async with get_db() as db:
            return (
                await db.execute(
                    select(Room.id)
                    .join(RoomMember, Room.id == RoomMember.room_id)
                    .where(and_(cond, RoomMember.username == username))
                    .limit(1)
                )
            ).scalar_one_or_none()

    async def join_room_by_id(self, room_id: str, username: str) -> bool:
        async with get_db() as db:
            await self._ensure_room_by_id(room_id, db=db)
            existing = (
                await db.execute(
                    select(RoomMember).where(
                        and_(RoomMember.room_id == room_id, RoomMember.username == username)
                    )
                )
            ).scalar_one_or_none()
            if existing:
                return False
            db.add(RoomMember(room_id=room_id, username=username))
            await db.commit()
        await self._append_log(
            room_id,
            "system",
            f"{await self._get_nickname(username)} joined the room",
            "system",
            "system",
        )
        return True

    async def leave_room_by_id(self, room_id: str, username: str):
        """방 나가기.

        P2-CD Step 1 이후 · 서버에는 그룹 (`group` · `secret_group`) 방만 남는다.
        비밀 1:1 의 wrap-null 처리 (leaver 의 K_A/K_B wrap 을 NULL 로) 는 사라졌다 —
        K_author 는 모듈 NVS 가 관리하고 서버 저장이 없기 때문이다.

        마지막 참여자가 나가면 Room 자체를 drop 한다. `Room` FK CASCADE 로 딸린
        RoomMember · ChatLog · OutboundMessage 등이 함께 지워진다.
        """
        async with get_db() as db:
            await db.execute(
                delete(RoomMember).where(
                    and_(RoomMember.room_id == room_id, RoomMember.username == username)
                )
            )
            remaining_count = (
                await db.execute(
                    select(func.count(RoomMember.username)).where(RoomMember.room_id == room_id)
                )
            ).scalar_one()
            room_dropped = False
            if remaining_count == 0:
                await db.execute(delete(Room).where(Room.id == room_id))
                room_dropped = True
            await db.commit()

        # 비밀 그룹 · 나가기 · 사후 · leaver K_author · 남은 · 참여자 폰 · 영구 폐기 · 는
        # 클라이언트가 담당한다 (kauthorRelayDispatcher). 서버는 leaver 의 RoomMember 를
        # 제거하는 것만으로 충분하다.

        if not room_dropped:
            await self._append_log(
                room_id,
                "system",
                f"{await self._get_nickname(username)} left the room",
                "system",
                "system",
            )

    async def _copresence_required(self, room_id: str, sender: str) -> bool:
        """이 사람이 이 방에서 동시 접속을 요구하는지 (RoomMember 가 정본)."""
        async with database.get_db() as db:
            row = (
                await db.execute(
                    select(RoomMember.copresence_required).where(
                        and_(RoomMember.room_id == room_id, RoomMember.username == sender)
                    )
                )
            ).scalar_one_or_none()
        return bool(row)

    async def _notify_copresence_transition(self, room_id: str, sender: str, revoke: bool) -> None:
        """방 입·퇴장이 상대의 K_author 보유 상태에 미치는 영향을 알린다.

        동시 접속을 요구하지 않는 방이면 아무것도 하지 않는다 — 기존 동작 그대로다.
        (presence 전이 자체를 고정하는 단위 테스트는 이 메서드를 통째로 스텁한다.
        여기서부터 DB 와 소켓 fan-out 이 시작되는 하나의 이음매라서다.)
        """
        if not await self._copresence_required(room_id, sender):
            return
        await self._push_kauthor_presence(room_id, sender, revoke=revoke)

    async def _push_kauthor_presence(self, room_id: str, author: str, revoke: bool) -> None:
        """이 방의 다른 참여자에게 author 의 K_author revoke/restore 를 알린다.

        자석 뗌/붙임과 같은 프레임(`revoke_kauthor`/`restore_kauthor`)을 쓰되
        `room_ids` 를 이 방 하나로 좁힌다 — 동시 접속은 방 단위 설정이라 다른 방까지
        잠그면 안 된다. 수신측은 room_ids 만큼만 폐기한다.

        push 경로는 kauthor 릴레이와 같은 연결 레지스트리(normal_e2ee.messages)를 쓴다.
        모듈 라우터를 서비스에서 직접 import 하면 순환이 생겨 호출 시점에 지연 import 한다.
        """
        from binu_server.api.routers.normal_e2ee import messages as messages_router

        peers = await self._copresence_peers(room_id, author)
        if not peers:
            return
        payload = {
            "kind": "revoke_kauthor" if revoke else "restore_kauthor",
            "author_id": author,
            "room_ids": [room_id],
            # 수신측이 "이 방만" 폐기하도록 구분한다. 자석 뗌(reason 없음)은 그 사람의
            # 모든 방을 한 번에 잠그는 기존 동작을 그대로 유지해야 한다.
            "reason": "copresence",
        }
        for peer in peers:
            # 모듈 속성으로 조회한다 — 테스트가 _push_to_recipient 를 갈아끼울 때
            # from-import 로 잡아 둔 참조는 교체되지 않아 진짜 소켓으로 나간다.
            await messages_router._push_to_recipient(peer, payload)

    async def _copresence_peers(self, room_id: str, author: str) -> list[str]:
        """이 방에서 author 를 제외한 참여자 목록."""
        async with database.get_db() as db:
            rows = (
                await db.execute(
                    select(RoomMember.username).where(
                        and_(RoomMember.room_id == room_id, RoomMember.username != author)
                    )
                )
            ).scalars().all()
        return list(rows)

    async def handle_room_active(self, room_id: str, sender: str) -> None:
        # 동시 접속 게이트의 근거 상태. copresence_required 가 켜진 방은 sender 가
        # 여기 등록돼 있을 때만 상대에게 키를 내준다 (services/devices.py · kauthor 릴레이).
        async with self.lock:
            self.active_rooms[sender].add(room_id)
        # 들어왔으니 상대가 다시 읽을 수 있다 — 상대 폰이 K_author 를 재획득하도록 알린다.
        await self._notify_copresence_transition(room_id, sender, revoke=False)
        await self._push_signal_to_room_peers(
            room_id,
            sender,
            _evt(
                "signal",
                signal_type="room_active",
                room=room_id,
                room_id=room_id,
                conversation_id=room_id,
                sender=sender,
                ts=now_utc().isoformat(),
            ),
        )

    async def handle_room_inactive(self, room_id: str, sender: str) -> None:
        async with self.lock:
            self.active_rooms[sender].discard(room_id)
        # 나갔으니 잠근다. 서버 게이트는 새 조회만 막으므로, 상대가 이미 받아 둔
        # K_author 는 이 push 로 회수하지 않으면 그대로 남아 과거 대화가 계속 읽힌다.
        await self._notify_copresence_transition(room_id, sender, revoke=True)
        await self._push_signal_to_room_peers(
            room_id,
            sender,
            _evt(
                "signal",
                signal_type="room_inactive",
                room=room_id,
                room_id=room_id,
                conversation_id=room_id,
                sender=sender,
                ts=now_utc().isoformat(),
            ),
        )

    async def rooms_of(self, username: str) -> list[str]:
        async with get_db() as db:
            rows = await db.execute(
                select(RoomMember.room_id).where(RoomMember.username == username)
            )
            return [row[0] for row in rows.all()]
