"""그룹(단톡) 방 비즈니스 로직 (ConnectionManager 의 GroupConversationsMixin).

왜: 그룹방 전용 도메인(생성·멤버·권한·공지·정보·설정·초대)을 한 모듈에 모아 두어
모놀리스 manager 의 표면을 흩뜨리지 않는다. self._append_log / self._get_nickname /
self._gen_room_id / self._emit_room_event / self._assert_room_member 같은 공유 헬퍼는
ConnectionManager 상속을 통해 런타임에 해결된다.

설계 결정 (spec 모호 → 보수적 처리):
- 권장 인원 50-100, 하드 한도 1000. max_members 는 방 단위로 저장(2..1000).
- 부방장(role="admin") 여러 명 가능, 방장(role="owner") 단 1명. 방장이 직접 임명/해제.
- 조용히 나가기(silent_leave): system 메시지 없이 RoomMember 행 제거.
- 방장 전용 메시지 모드(is_owner_only_post): True 면 member 만 거부 — admin 은 허용.
- 강퇴 후 재초대 가능(블랙리스트 미구현).
- 방장이 나가면 가장 오래된 admin → 가장 오래된 member 순으로 자동 승계.
- 마지막 멤버가 나가면 Room 자체를 삭제(CASCADE 로 invite·정책·로그 모두 제거).
- 초대 토큰 만료: default 7일(604800초), 만료 후엔 410.
- 직접 초대(생성 시 멤버 · 멤버 추가)는 초대하는 사람과 **서로 추가한 친구**만 (2026-10-27).
  일반 단톡(`g_`)은 초대하는 사람이 추가한 공개 계정도 된다 (2026-11-05 · 비밀 단톡은 그대로 친구만).
  아니면 403 "not mutual friends". 초대 링크(`join_group_by_invite`)는 그대로 누구나.
"""

import secrets
from collections.abc import Iterable
from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import and_, delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from binu_server.db.models import Room, RoomInvite, RoomMember, User
from binu_server.db.schema_tools import ensure_room_policy
from binu_server.db.session import get_db
from binu_server.helpers import now_utc
from binu_server.schemas import (
    AddMembersPayload,
    CreateGroupConversationPayload,
    CreateInvitePayload,
    GrantAdminsPayload,
    JoinByInvitePayload,
    TransferOwnerPayload,
    UpdateGroupInfoPayload,
    UpdateGroupSettingsPayload,
    UpdateNoticePayload,
)
from binu_server.serialization import serialize_conversation_summary
from binu_server.services import relationships
from binu_server.services.profile_validation import USERNAME_PATTERN

# 보수적 한도. spec: 권장 50-100, 하드 1000.
GROUP_MAX_MEMBERS_HARD_CAP = 1000
GROUP_DEFAULT_MAX_MEMBERS = 1000
GROUP_INVITE_DEFAULT_TTL_SECONDS = 7 * 24 * 3600  # 7일
# 단톡 모듈 상태 조회에서 `?authors=` 로 더 물을 수 있는 수 — 방을 나간 작성자용(2026-11-03).
GROUP_MODULE_STATE_EXTRA_AUTHORS_MAX = 50


# ---------------------------------------------------------------------------
# Pure helpers (DB-free) — 단위 테스트가 직접 호출하기 좋게 분리.
# ---------------------------------------------------------------------------


def generate_invite_token() -> str:
    """uuid4 hex 16자 (token_hex(8)). spec: "uuid4 16자"."""
    return secrets.token_hex(8)


def is_invite_active(invite: RoomInvite, *, at: object | None = None) -> bool:
    """초대 토큰이 현재 시점에 유효한지(revoked X, 미만료).

    note: sqlite 는 timezone 정보를 strip 하므로 expires_at 이 naive 일 수 있다.
    이 경우 UTC 로 가정해 비교한다(서버는 항상 UTC 기준이라 안전).
    """
    from datetime import timezone

    if invite.revoked:
        return False
    if invite.expires_at is None:
        return True
    ts = at if at is not None else now_utc()
    exp = invite.expires_at
    if exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    if hasattr(ts, "tzinfo") and ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    return exp > ts


# ---------------------------------------------------------------------------
# Mixin
# ---------------------------------------------------------------------------


class GroupConversationsMixin:
    # -----------------------------------------------------------------
    # 내부 헬퍼
    # -----------------------------------------------------------------

    async def _load_group_room(self, db: AsyncSession, room_id: str) -> Room:
        room = (await db.execute(select(Room).where(Room.id == room_id))).scalar_one_or_none()
        if not room:
            raise HTTPException(status_code=404, detail="Conversation not found")
        if (room.conversation_type or "normal").lower() != "group":
            raise HTTPException(status_code=400, detail="Not a group conversation")
        return room

    async def _get_member(self, db: AsyncSession, room_id: str, username: str) -> RoomMember | None:
        return (
            await db.execute(
                select(RoomMember).where(
                    and_(RoomMember.room_id == room_id, RoomMember.username == username)
                )
            )
        ).scalar_one_or_none()

    async def _require_member(self, db: AsyncSession, room_id: str, username: str) -> RoomMember:
        member = await self._get_member(db, room_id, username)
        if not member:
            raise HTTPException(status_code=403, detail="Not a member of this conversation")
        return member

    async def _require_role(
        self, db: AsyncSession, room_id: str, username: str, allowed: set[str]
    ) -> RoomMember:
        member = await self._require_member(db, room_id, username)
        if member.role not in allowed:
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        return member

    async def _list_member_rows(self, db: AsyncSession, room_id: str) -> list[RoomMember]:
        return (
            (
                await db.execute(
                    select(RoomMember)
                    .where(RoomMember.room_id == room_id)
                    .order_by(RoomMember.joined_at.asc(), RoomMember.id.asc())
                )
            )
            .scalars()
            .all()
        )

    async def _user_exists(self, db: AsyncSession, username: str) -> bool:
        row = (
            await db.execute(select(User.username).where(User.username == username))
        ).scalar_one_or_none()
        return row is not None

    async def _require_invitable(
        self, db: AsyncSession, actor: str, room_id: str, invitees: list[str]
    ) -> None:
        """직접 초대받는 사람은 모두 `actor` 가 이 방에 초대할 수 있는 사람이어야 한다.

        규칙은 `relationships.can_invite_to_group_many` — 친구는 어느 단톡이든, 일반 단톡(`g_`)은
        내가 추가한 공개 계정도 된다 (2026-11-05). 비밀 단톡(`sg_`)은 그대로 친구만이다. 한 명이라도
        아니면 요청 전체가 403 이다(일부만 넣고 성공으로 돌려주지 않는다). 옛 앱이 보던 응답을
        바꾸지 않으려고 detail 은 예전 문구 그대로 둔다.

        ⚠️ 단톡 멤버가 되면 같은 방 폴백이 **그 방 멤버 전원**과 열린다 — peer 신호
        (`_peer_signal_verdict`)와 비밀 1:1 축(`can_use_secret` = 친구 OR 같은 방)이다. 그래서 친구가
        아닌 공개 계정을 초대하면 그 사람과 방의 다른 멤버 사이에도 이 축이 열린다. 그 멤버가 비공개
        계정이고 초대받은 사람을 추가하지 않았어도 마찬가지다. 초대 링크로 들어온 사람은 이미 이렇게
        쓰고 있어 새로운 종류의 노출은 아니다.
        """
        others = set(invitees) - {actor}
        if not others:
            return
        allowed = await relationships.can_invite_to_group_many(db, actor, others, room_id=room_id)
        if others - allowed:
            raise HTTPException(status_code=403, detail="not mutual friends")

    # -----------------------------------------------------------------
    # 그룹방 생성
    # -----------------------------------------------------------------

    async def create_group_conversation(
        self, username: str, payload: CreateGroupConversationPayload
    ) -> dict:
        title = (payload.title or "").strip()
        if not title:
            raise HTTPException(status_code=400, detail="title is required")

        max_members = payload.max_members or GROUP_DEFAULT_MAX_MEMBERS
        if not (2 <= max_members <= GROUP_MAX_MEMBERS_HARD_CAP):
            raise HTTPException(status_code=400, detail="max_members out of range")

        # 중복 제거 + 생성자 포함.
        raw_members = list(payload.member_usernames or [])
        members: list[str] = []
        seen: set[str] = set()
        for u in [username, *raw_members]:
            if u and u not in seen:
                seen.add(u)
                members.append(u)
        if len(members) > max_members:
            raise HTTPException(status_code=400, detail="too many initial members")

        # 시그널 Groups V2 정합 (2026-08-05 · docs/GROUP_ID_SIGNAL_PARITY.md):
        # Group ID · 클라이언트 발급 · 256-bit hex 64자 · groupMasterKey HKDF 파생.
        # 서버는 · master key 절대 안 봄 · payload.id · 형식만 · 검증 후 · 저장.
        # 이전 · _gen_room_id 서버 발급 · 폐기 · P2-B 봉인 GroupState 정합.
        rid = payload.id
        ts = now_utc()
        async with get_db() as db:
            # ID 중복 방어 · 256-bit random · 실질 · 충돌 · 0 · 안전망.
            existing = (await db.execute(select(Room).where(Room.id == rid))).scalar_one_or_none()
            if existing is not None:
                raise HTTPException(
                    status_code=409,
                    detail="group id collision · client should regenerate master key",
                )
            # 생성자/초대 멤버 모두 실재해야 한다.
            for u in members:
                if not await self._user_exists(db, u):
                    raise HTTPException(status_code=404, detail=f"User not found: {u}")
            await self._require_invitable(db, username, rid, members)
            room = Room(
                id=rid,
                name=title,  # 레거시 name 컬럼은 그룹방의 표시명도 겸한다(검색 호환).
                title=title,
                conversation_type="group",
                created_at=ts,
                owner_username=username,
                max_members=max_members,
                is_owner_only_post=False,
            )
            db.add(room)
            await db.flush()
            await ensure_room_policy(db, rid)
            # 생성자 = owner, 나머지 = member.
            for u in members:
                role = "owner" if u == username else "member"
                db.add(RoomMember(room_id=rid, username=u, role=role, joined_at=ts))
            await db.commit()

        creator_nickname = await self._get_nickname(username)
        await self._append_log(
            rid,
            "system",
            f'"{title}" 그룹이 {creator_nickname}님에 의해 생성되었습니다',
            "system",
            "system",
        )
        # 초대된 멤버 목록에 방이 즉시 뜨도록 (1:1 과 같은 규율).
        await self.notify_conversation_created(rid, "group", username, list(members))
        return await self.get_group_summary(rid, username)

    # -----------------------------------------------------------------
    # 멤버 조회
    # -----------------------------------------------------------------

    async def list_group_members(self, room_id: str, viewer: str) -> list[dict]:
        async with get_db() as db:
            await self._load_group_room(db, room_id)
            await self._require_member(db, room_id, viewer)
            rows = await self._list_member_rows(db, room_id)
            usernames = [r.username for r in rows]
            users = (
                (await db.execute(select(User).where(User.username.in_(usernames)))).scalars().all()
            )
            users_by_name = {u.username: u for u in users}
            return [
                {
                    "username": r.username,
                    # 사용자가 설정한 공개 식별자 `@handle`. 친구 직렬화
                    # (`serialize_friend_summary`)는 처음부터 실어 보냈는데 여기만
                    # 빠져 있어서, 단톡 화면들이 보여 줄 것이 없어 서버 발급 난수
                    # username(`uxe99po2s1p6x`)을 `@` 뒤에 그대로 찍고 있었다.
                    # 레거시 행은 handle 이 NULL 이라 그대로 None 을 내려보내고,
                    # 앱이 username 으로 폴백한다(`friendHandle`).
                    "handle": (
                        users_by_name.get(r.username).handle
                        if users_by_name.get(r.username)
                        else None
                    ),
                    "nickname": (
                        users_by_name.get(r.username).nickname
                        if users_by_name.get(r.username)
                        else None
                    )
                    or r.username,
                    "role": r.role,
                    "joined_at": r.joined_at.isoformat() if r.joined_at else None,
                    "profile_image_url": (
                        users_by_name.get(r.username).profile_image_url
                        if users_by_name.get(r.username)
                        else None
                    ),
                }
                for r in rows
            ]

    async def list_group_module_states(
        self, room_id: str, viewer: str, authors: Iterable[str] = ()
    ) -> dict:
        """같은 방 멤버들의 모듈 상태 — 일반 채팅 모듈 보호(2026-11-02)가 단톡에서 쓴다.

        친구 프로필은 서로 친구에게만 모듈 상태를 준다(`get_friend_profile`). 그래서 친구가 아닌 단톡
        멤버의 보호 글은 그 사람이 모듈을 붙여도 늘 가려졌다. 방 멤버끼리는 이미 서로의 글을 받으므로
        같은 방 멤버에게만 준다. 멤버마다 따로 묻지 않게 한 번에 준다. 모르면 None.

        `authors` — 지금 멤버가 아닌 작성자(방을 나갔거나 강퇴됨)도 함께 묻는다(2026-11-03). 서버는
        나간 멤버를 기억하지 않아서, 앱이 화면에 있는 보호 글의 작성자를 넘긴다. 아니면 그 사람 글은
        모듈을 붙여도 영영 가려졌다. 아이디 꼴이 아닌 값 · 나와 차단 관계인 사람은 버리고 최대
        `GROUP_MODULE_STATE_EXTRA_AUTHORS_MAX` 명만 본다.
        """
        async with get_db() as db:
            await self._load_group_room(db, room_id)
            await self._require_member(db, room_id, viewer)
            rows = await self._list_member_rows(db, room_id)
            names = [r.username for r in rows]
            members = set(names)
            extra = [
                a
                for a in dict.fromkeys(authors)
                if a not in members and USERNAME_PATTERN.fullmatch(a)
            ][:GROUP_MODULE_STATE_EXTRA_AUTHORS_MAX]
            # 나와 차단 관계(어느 쪽이든)인 사람은 뺀다 — 친구 프로필이 차단한 상대에게 상태를 주지 않는
            # 규칙(`get_friend_profile`)을 이 경로로 우회하지 못하게(2026-11-03).
            blocked = await relationships.blocked_among(db, viewer, extra) if extra else set()
        extra = [a for a in extra if a not in blocked]
        return {"states": {u: await self.module_state_of(u) for u in [*names, *extra]}}

    # -----------------------------------------------------------------
    # 그룹방 요약 (단건)
    # -----------------------------------------------------------------

    async def get_group_summary(self, room_id: str, viewer: str) -> dict:
        async with get_db() as db:
            room = await self._load_group_room(db, room_id)
            me = await self._require_member(db, room_id, viewer)
            rows = await self._list_member_rows(db, room_id)
            participants = [r.username for r in rows]
            return serialize_conversation_summary(
                room,
                participants,
                my_role=me.role,
                member_count=len(participants),
            )

    # -----------------------------------------------------------------
    # 멤버 추가 — 일반 단톡(g_)은 멤버 누구나, 비밀 단톡(sg_)은 방장 · 부방장(admin)
    # -----------------------------------------------------------------

    async def add_group_members(self, room_id: str, actor: str, payload: AddMembersPayload) -> dict:
        usernames = [u for u in (payload.usernames or []) if u]
        if not usernames:
            raise HTTPException(status_code=400, detail="usernames required")
        async with get_db() as db:
            room = await self._load_group_room(db, room_id)
            # 2026-10-21 사용자 지시 — "일반 채팅은 다른 사람들도 초대가 가능하게, 비밀채팅은
            # 방장만 초대가 가능하며 방장이 부방장 권한을 주면 그 사람도 초대가 가능하게".
            # 방 id 접두가 종류를 말한다(비밀 단톡도 같은 rooms 행을 쓴다).
            allowed = (
                {"owner", "admin", "member"} if room_id.startswith("g_") else {"owner", "admin"}
            )
            await self._require_role(db, room_id, actor, allowed)
            existing_rows = await self._list_member_rows(db, room_id)
            existing = {r.username for r in existing_rows}
            # 새로 들어올 사람 — 이미 있는 사람 · 같은 이름 반복은 뺀다(순서 유지).
            invitees = [u for u in dict.fromkeys(usernames) if u not in existing]
            for u in invitees:
                if not await self._user_exists(db, u):
                    raise HTTPException(status_code=404, detail=f"User not found: {u}")
            # 관계 판정은 한 번에 — 사람마다 물으면 초대하는 사람의 친구 목록을 N 번 다시 읽는다.
            await self._require_invitable(db, actor, room_id, invitees)
            added: list[str] = []
            ts = now_utc()
            for u in invitees:
                if len(existing) + len(added) + 1 > room.max_members:
                    raise HTTPException(status_code=409, detail="max_members reached")
                db.add(RoomMember(room_id=room_id, username=u, role="member", joined_at=ts))
                added.append(u)
            await db.commit()
        for u in added:
            nick = await self._get_nickname(u)
            await self._append_log(
                room_id, "system", f"{nick}님이 들어왔습니다", "system", "system"
            )
        # 초대받은 사람 목록에 방이 즉시 뜨도록. 초대한 사람은 이미 방을 보고 있다.
        await self.notify_conversation_created(room_id, "group", actor, added)
        # 원래 있던 사람들(초대한 사람 포함)의 목록 인원수도 바로 바뀌게.
        if added:
            await self.notify_conversation_list_changed(room_id, "group", actor, sorted(existing))
        return {"added": added}

    # -----------------------------------------------------------------
    # 멤버 제거 (자기 자신 = 나가기, owner/admin = 강퇴)
    # -----------------------------------------------------------------

    async def remove_group_member(
        self,
        room_id: str,
        actor: str,
        target: str,
        *,
        silent_leave: bool = False,
    ) -> dict:
        is_self = actor == target
        async with get_db() as db:
            await self._load_group_room(db, room_id)
            actor_row = await self._require_member(db, room_id, actor)
            target_row = await self._get_member(db, room_id, target)
            if not target_row:
                raise HTTPException(status_code=404, detail="Member not in room")
            if not is_self:
                # 강퇴는 **방장만** 한다. 예전에는 부방장도 자기보다 아래를 내보낼 수
                # 있었는데, 강퇴가 상대 기기의 방을 지우는 동작으로 바뀌면서 그만한
                # 권한을 여러 사람에게 주는 것이 과했다. 자진 나가기(is_self)는 이
                # 가지 밖이라 부방장도 계속 스스로 나갈 수 있다.
                if actor_row.role != "owner":
                    raise HTTPException(
                        status_code=403, detail="Only the owner can remove a member"
                    )
            target_nick = await self._get_nickname(target)
            actor_nick = await self._get_nickname(actor) if not is_self else target_nick
            # row 제거.
            await db.execute(
                delete(RoomMember).where(
                    and_(
                        RoomMember.room_id == room_id,
                        RoomMember.username == target,
                    )
                )
            )
            # owner 가 나가는 경우 자동 승계.
            successor: str | None = None
            owner_changed = False
            if is_self and target_row.role == "owner":
                rest_rows = (
                    (
                        await db.execute(
                            select(RoomMember)
                            .where(RoomMember.room_id == room_id)
                            .order_by(
                                # admin → member 순, 그 안에서 joined_at asc.
                                RoomMember.role.desc(),
                                RoomMember.joined_at.asc(),
                                RoomMember.id.asc(),
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                if rest_rows:
                    # admin 이 있으면 우선, 없으면 member.
                    admins = [r for r in rest_rows if r.role == "admin"]
                    promote = admins[0] if admins else rest_rows[0]
                    promote.role = "owner"
                    room = await self._load_group_room(db, room_id)
                    room.owner_username = promote.username
                    successor = promote.username
                    owner_changed = True
            # 마지막 멤버가 나간 경우 Room drop.
            remaining = (
                (await db.execute(select(RoomMember).where(RoomMember.room_id == room_id)))
                .scalars()
                .all()
            )
            room_dropped = False
            if not remaining:
                await db.execute(delete(Room).where(Room.id == room_id))
                room_dropped = True
            remaining_usernames = [r.username for r in remaining]
            await db.commit()

        # 나간 · 내보낸 본인의 PC — 아래 알림은 남은 사람에게만 간다.
        await self.notify_pcs_group_changed(room_id, {target}, actor)
        if room_dropped:
            return {"status": "removed", "room_dropped": True}

        # 남은 사람들의 목록 인원수가 바로 바뀌게 — 멤버 삭제 커밋 **뒤**라 옛 값을 다시
        # 받을 일이 없다 (`notify_conversation_list_changed` 주석).
        await self.notify_conversation_list_changed(room_id, "group", actor, remaining_usernames)

        # system message.
        if not silent_leave:
            if is_self:
                await self._append_log(
                    room_id,
                    "system",
                    f"{target_nick}님이 나갔습니다",
                    "system",
                    "system",
                )
            else:
                await self._append_log(
                    room_id,
                    "system",
                    f"{actor_nick}님이 {target_nick}님을 내보냈습니다",
                    "system",
                    "system",
                )
        if owner_changed and successor:
            new_nick = await self._get_nickname(successor)
            await self._append_log(
                room_id,
                "system",
                f"방장이 {new_nick}님으로 변경되었습니다",
                "system",
                "system",
            )
        return {"status": "removed", "room_dropped": False, "new_owner": successor}

    # -----------------------------------------------------------------
    # 방장 위임
    # -----------------------------------------------------------------

    async def transfer_group_owner(
        self, room_id: str, actor: str, payload: TransferOwnerPayload
    ) -> dict:
        new_owner = payload.new_owner_username
        if new_owner == actor:
            raise HTTPException(status_code=400, detail="Already the owner")
        async with get_db() as db:
            room = await self._load_group_room(db, room_id)
            await self._require_role(db, room_id, actor, {"owner"})
            target = await self._get_member(db, room_id, new_owner)
            if not target:
                raise HTTPException(status_code=404, detail="New owner is not a member")
            actor_row = await self._get_member(db, room_id, actor)
            # 양도한 방장은 **일반 멤버**가 된다 (2026-08-20).
            #
            # 예전에는 `admin`(부방장)으로 강등했다. 그런데 위임의 의미는 "이 방의
            # 주인을 넘긴다" 이지 "부주인으로 남는다" 가 아니다. 넘긴 사람에게 부방장
            # 권한(초대·공지·정보 수정)이 자동으로 남으면, 새 방장이 원치 않아도
            # 그 권한을 회수하는 절차를 따로 밟아야 한다 — 기본값이 반대로 잡혀 있었다.
            # 부방장이 필요하면 새 방장이 명시적으로 임명하면 된다.
            actor_row.role = "member"
            target.role = "owner"
            room.owner_username = new_owner
            await db.commit()
        nick = await self._get_nickname(new_owner)
        await self._append_log(
            room_id, "system", f"방장이 {nick}님으로 변경되었습니다", "system", "system"
        )
        return {"status": "transferred", "owner_username": new_owner}

    # -----------------------------------------------------------------
    # 부방장 임명/해제
    # -----------------------------------------------------------------

    async def grant_group_admins(
        self, room_id: str, actor: str, payload: GrantAdminsPayload
    ) -> dict:
        usernames = [u for u in (payload.usernames or []) if u]
        if not usernames:
            raise HTTPException(status_code=400, detail="usernames required")
        async with get_db() as db:
            await self._load_group_room(db, room_id)
            await self._require_role(db, room_id, actor, {"owner"})
            promoted: list[str] = []
            for u in usernames:
                row = await self._get_member(db, room_id, u)
                if not row:
                    raise HTTPException(status_code=404, detail=f"Not a member: {u}")
                if row.role == "owner":
                    raise HTTPException(status_code=400, detail="Owner is implicitly admin")
                if row.role != "admin":
                    row.role = "admin"
                    promoted.append(u)
            await db.commit()
        for u in promoted:
            nick = await self._get_nickname(u)
            await self._append_log(
                room_id, "system", f"{nick}님이 부방장이 되었습니다", "system", "system"
            )
        return {"granted": promoted}

    async def revoke_group_admin(self, room_id: str, actor: str, target: str) -> dict:
        async with get_db() as db:
            await self._load_group_room(db, room_id)
            await self._require_role(db, room_id, actor, {"owner"})
            row = await self._get_member(db, room_id, target)
            if not row:
                raise HTTPException(status_code=404, detail="Not a member")
            if row.role != "admin":
                raise HTTPException(status_code=400, detail="Not an admin")
            row.role = "member"
            await db.commit()
        nick = await self._get_nickname(target)
        await self._append_log(
            room_id,
            "system",
            f"{nick}님의 부방장이 해제되었습니다",
            "system",
            "system",
        )
        return {"status": "revoked", "username": target}

    # -----------------------------------------------------------------
    # 공지 / 정보 / 설정
    # -----------------------------------------------------------------

    async def update_group_notice(
        self, room_id: str, actor: str, payload: UpdateNoticePayload
    ) -> dict:
        async with get_db() as db:
            room = await self._load_group_room(db, room_id)
            await self._require_role(db, room_id, actor, {"owner", "admin"})
            new_notice = payload.notice if payload.notice is not None else None
            if new_notice is not None and not new_notice.strip():
                new_notice = None
            room.notice = new_notice
            room.notice_set_at = now_utc() if new_notice else None
            room.notice_set_by = actor if new_notice else None
            await db.commit()
        await self._append_log(room_id, "system", "공지가 업데이트되었습니다", "system", "system")
        return await self.get_group_summary(room_id, actor)

    async def update_group_info(
        self, room_id: str, actor: str, payload: UpdateGroupInfoPayload
    ) -> dict:
        async with get_db() as db:
            room = await self._load_group_room(db, room_id)
            await self._require_role(db, room_id, actor, {"owner", "admin"})
            if payload.title is not None:
                t = payload.title.strip()
                if not t:
                    raise HTTPException(status_code=400, detail="title cannot be empty")
                room.title = t
                room.name = t  # 레거시 name 컬럼 동기화.
            if payload.description is not None:
                room.description = payload.description
            if payload.image_url is not None:
                room.image_url = payload.image_url
            conversation_type = room.conversation_type
            members = [m.username for m in await self._list_member_rows(db, room_id)]
            await db.commit()
        await self._append_log(room_id, "system", "방 정보가 변경되었습니다", "system", "system")
        # 다른 멤버 · 내 다른 기기의 목록도 새 이름으로 — 예전에는 다음에 목록을 읽을 때까지 옛 이름이었다.
        await self.notify_conversation_list_changed(room_id, conversation_type, actor, members)
        return await self.get_group_summary(room_id, actor)

    async def update_group_settings(
        self, room_id: str, actor: str, payload: UpdateGroupSettingsPayload
    ) -> dict:
        async with get_db() as db:
            room = await self._load_group_room(db, room_id)
            await self._require_role(db, room_id, actor, {"owner"})
            owner_only_changed: bool | None = None
            if payload.is_owner_only_post is not None and bool(payload.is_owner_only_post) != bool(
                room.is_owner_only_post
            ):
                room.is_owner_only_post = bool(payload.is_owner_only_post)
                owner_only_changed = room.is_owner_only_post
            if payload.max_members is not None:
                if not (2 <= payload.max_members <= GROUP_MAX_MEMBERS_HARD_CAP):
                    raise HTTPException(status_code=400, detail="max_members out of range")
                current_count = len(await self._list_member_rows(db, room_id))
                if payload.max_members < current_count:
                    raise HTTPException(
                        status_code=409,
                        detail="max_members cannot be less than current member count",
                    )
                room.max_members = payload.max_members
            await db.commit()
        if owner_only_changed is True:
            await self._append_log(
                room_id,
                "system",
                "방장만 메시지를 보낼 수 있게 설정되었습니다",
                "system",
                "system",
            )
        elif owner_only_changed is False:
            await self._append_log(
                room_id,
                "system",
                "전원 메시지 모드로 변경되었습니다",
                "system",
                "system",
            )
        return await self.get_group_summary(room_id, actor)

    # -----------------------------------------------------------------
    # 초대 토큰
    # -----------------------------------------------------------------

    async def create_group_invite(
        self, room_id: str, actor: str, payload: CreateInvitePayload
    ) -> dict:
        async with get_db() as db:
            await self._load_group_room(db, room_id)
            await self._require_role(db, room_id, actor, {"owner", "admin"})
            ttl = payload.expires_in_seconds
            # None 으로 명시적으로 보낸 경우 무기한.
            expires_at = now_utc() + timedelta(seconds=ttl) if ttl is not None else None
            # 보수적: 토큰 중복 확률은 사실상 0이지만 한 번만 재시도.
            token = generate_invite_token()
            invite = RoomInvite(
                room_id=room_id,
                token=token,
                created_by=actor,
                created_at=now_utc(),
                expires_at=expires_at,
                revoked=False,
            )
            db.add(invite)
            await db.commit()
        return _serialize_invite(invite)

    async def list_group_invites(self, room_id: str, actor: str) -> list[dict]:
        async with get_db() as db:
            await self._load_group_room(db, room_id)
            await self._require_role(db, room_id, actor, {"owner", "admin"})
            rows = (
                (
                    await db.execute(
                        select(RoomInvite)
                        .where(RoomInvite.room_id == room_id)
                        .order_by(RoomInvite.created_at.desc(), RoomInvite.id.desc())
                    )
                )
                .scalars()
                .all()
            )
            return [_serialize_invite(r) for r in rows]

    async def revoke_group_invite(self, room_id: str, actor: str, token: str) -> dict:
        async with get_db() as db:
            await self._load_group_room(db, room_id)
            await self._require_role(db, room_id, actor, {"owner", "admin"})
            inv = (
                await db.execute(
                    select(RoomInvite).where(
                        and_(RoomInvite.room_id == room_id, RoomInvite.token == token)
                    )
                )
            ).scalar_one_or_none()
            if not inv:
                raise HTTPException(status_code=404, detail="Invite not found")
            inv.revoked = True
            await db.commit()
        return {"status": "revoked", "token": token}

    async def join_group_by_invite(self, username: str, payload: JoinByInvitePayload) -> dict:
        token = (payload.invite_token or "").strip()
        if not token:
            raise HTTPException(status_code=400, detail="invite_token required")
        async with get_db() as db:
            inv = (
                await db.execute(select(RoomInvite).where(RoomInvite.token == token))
            ).scalar_one_or_none()
            if not inv:
                raise HTTPException(status_code=404, detail="Invalid invite token")
            if not is_invite_active(inv):
                raise HTTPException(status_code=410, detail="Invite is no longer valid")
            room = await self._load_group_room(db, inv.room_id)
            # 이미 멤버면 멱등하게 success.
            existing = await self._get_member(db, inv.room_id, username)
            if existing:
                return await self.get_group_summary(inv.room_id, username)
            current_rows = await self._list_member_rows(db, inv.room_id)
            current_members = [r.username for r in current_rows]
            current_count = len(current_rows)
            if current_count + 1 > room.max_members:
                raise HTTPException(status_code=409, detail="max_members reached")
            if not await self._user_exists(db, username):
                raise HTTPException(status_code=404, detail="User not found")
            db.add(
                RoomMember(
                    room_id=inv.room_id,
                    username=username,
                    role="member",
                    joined_at=now_utc(),
                )
            )
            await db.commit()
        nick = await self._get_nickname(username)
        await self._append_log(
            inv.room_id, "system", f"{nick}님이 들어왔습니다", "system", "system"
        )
        # 원래 있던 사람들의 목록 인원수가 바로 바뀌게 (초대 링크 입장은 이게 없었다).
        await self.notify_conversation_list_changed(inv.room_id, "group", username, current_members)
        return await self.get_group_summary(inv.room_id, username)

    # -----------------------------------------------------------------
    # 그룹방 검색 (본인 가입 방 한정)
    # -----------------------------------------------------------------

    async def search_my_group_conversations(self, username: str, q: str) -> list[dict]:
        q_norm = (q or "").strip().lower()
        async with get_db() as db:
            rows = (
                (
                    await db.execute(
                        select(Room)
                        .join(RoomMember, Room.id == RoomMember.room_id)
                        .where(
                            and_(
                                RoomMember.username == username,
                                Room.conversation_type == "group",
                            )
                        )
                        .order_by(Room.last_message_ts.desc(), Room.created_at.desc())
                    )
                )
                .scalars()
                .all()
            )
            results: list[dict] = []
            for room in rows:
                title = (room.title or room.name or "").lower()
                desc = (room.description or "").lower()
                if q_norm and q_norm not in title and q_norm not in desc:
                    continue
                members = await self._list_member_rows(db, room.id)
                me = next((m for m in members if m.username == username), None)
                results.append(
                    serialize_conversation_summary(
                        room,
                        [m.username for m in members],
                        my_role=me.role if me else None,
                        member_count=len(members),
                    )
                )
            return results

    # -----------------------------------------------------------------
    # 메시지 전송 게이트 (owner-only post)
    # -----------------------------------------------------------------

    async def assert_can_post_in_group(self, db: AsyncSession, room: Room, username: str) -> None:
        """services/messaging 에서 호출. is_owner_only_post=True 면 member 거부."""
        if (room.conversation_type or "normal").lower() != "group":
            return
        if not room.is_owner_only_post:
            return
        member = await self._get_member(db, room.id, username)
        if not member:
            raise HTTPException(status_code=403, detail="Not a member of this conversation")
        if member.role == "member":
            raise HTTPException(
                status_code=403,
                detail="Only owner/admin can post in this conversation",
            )


# ---------------------------------------------------------------------------
# Module-level serializer (private helper)
# ---------------------------------------------------------------------------


def _serialize_invite(inv: RoomInvite) -> dict:
    return {
        "token": inv.token,
        "room_id": inv.room_id,
        "created_by": inv.created_by,
        "created_at": inv.created_at.isoformat() if inv.created_at else None,
        "expires_at": inv.expires_at.isoformat() if inv.expires_at else None,
        "revoked": bool(inv.revoked),
        "deeplink": f"binu://join/{inv.token}",
    }
