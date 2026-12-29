"""group_conversations 라우터: /conversations/group, /conversations/{id}/members,
/conversations/{id}/module-states, /conversations/{id}/owner, /admins, /notice, /info, /settings, /invites, /join.

기존 1:1/secret 라우터(conversations.py) 와 충돌하지 않도록 group 전용 path 만 다룬다.
모든 mutation 은 GroupConversationsMixin (manager) 이 수행하며, 권한 검증·system 메시지
삽입도 manager 안에서 일어난다.
"""

from fastapi import APIRouter, Header, Query

from binu_server.api.deps import get_current_username, manager
from binu_server.api.routers.normal_devices import me_or_pc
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

router = APIRouter()


# ---------------------------------------------------------------------------
# 생성
# ---------------------------------------------------------------------------


@router.post("/conversations/group")
async def create_group_conversation(
    body: CreateGroupConversationPayload,
    authorization: str | None = Header(default=None),
):
    return await manager.create_group_conversation(
        await get_current_username(authorization), body
    )


# ---------------------------------------------------------------------------
# 검색 (본인 가입 방 한정) — path param 이 없어서 /{room_id}/... 보다 앞에 둔다.
# ---------------------------------------------------------------------------


@router.get("/conversations/group/search")
async def search_my_group_conversations(
    q: str = Query(default=""),
    authorization: str | None = Header(default=None),
):
    return await manager.search_my_group_conversations(
        await get_current_username(authorization), q
    )


# ---------------------------------------------------------------------------
# 초대 토큰으로 참여 — path 충돌 피하려고 /conversations/join 사용.
# ---------------------------------------------------------------------------


@router.post("/conversations/join")
async def join_group_by_invite(
    body: JoinByInvitePayload,
    authorization: str | None = Header(default=None),
):
    return await manager.join_group_by_invite(
        await get_current_username(authorization), body
    )


# ---------------------------------------------------------------------------
# 멤버 조회 / 추가 / 제거
# ---------------------------------------------------------------------------


@router.get("/conversations/{room_id}/members")
async def get_group_members(
    room_id: str, authorization: str | None = Header(default=None)
):
    return await manager.list_group_members(
        room_id, await get_current_username(authorization)
    )


@router.get("/conversations/{room_id}/module-states")
async def get_group_module_states(
    room_id: str,
    authors: str = Query(default=""),
    authorization: str | None = Header(default=None),
):
    """같은 방 멤버들의 모듈 상태(`attached` · `detached` · 모르면 null). 멤버만 볼 수 있다.

    `authors`(쉼표 구분) — 방을 나간 작성자도 함께 묻는다. 옛 앱은 안 보낸다(멤버만 온다).
    """
    return await manager.list_group_module_states(
        room_id,
        await get_current_username(authorization),
        [a.strip().lower() for a in authors.split(",") if a.strip()],
    )


@router.post("/conversations/{room_id}/members")
async def add_group_members(
    room_id: str,
    body: AddMembersPayload,
    authorization: str | None = Header(default=None),
):
    return await manager.add_group_members(
        room_id, await get_current_username(authorization), body
    )


@router.delete("/conversations/{room_id}/members/{username}")
async def remove_group_member(
    room_id: str,
    username: str,
    silent_leave: bool = Query(default=False),
    authorization: str | None = Header(default=None),
):
    actor = await get_current_username(authorization)
    # silent_leave 는 본인이 나갈 때만 의미가 있다 — 강퇴엔 무시한다(보수적).
    effective_silent = silent_leave and actor == username
    return await manager.remove_group_member(
        room_id, actor, username, silent_leave=effective_silent
    )


# ---------------------------------------------------------------------------
# 권한 변경
# ---------------------------------------------------------------------------


@router.patch("/conversations/{room_id}/owner")
async def transfer_group_owner(
    room_id: str,
    body: TransferOwnerPayload,
    authorization: str | None = Header(default=None),
):
    return await manager.transfer_group_owner(
        room_id, await get_current_username(authorization), body
    )


@router.post("/conversations/{room_id}/admins")
async def grant_group_admins(
    room_id: str,
    body: GrantAdminsPayload,
    authorization: str | None = Header(default=None),
):
    return await manager.grant_group_admins(
        room_id, await get_current_username(authorization), body
    )


@router.delete("/conversations/{room_id}/admins/{username}")
async def revoke_group_admin(
    room_id: str,
    username: str,
    authorization: str | None = Header(default=None),
):
    return await manager.revoke_group_admin(
        room_id, await get_current_username(authorization), username
    )


# ---------------------------------------------------------------------------
# 공지 / 정보 / 설정
# ---------------------------------------------------------------------------


@router.patch("/conversations/{room_id}/notice")
async def update_group_notice(
    room_id: str,
    body: UpdateNoticePayload,
    authorization: str | None = Header(default=None),
):
    return await manager.update_group_notice(
        room_id, await get_current_username(authorization), body
    )


@router.patch("/conversations/{room_id}/info")
async def update_group_info(
    room_id: str,
    body: UpdateGroupInfoPayload,
    authorization: str | None = Header(default=None),
):
    # PC 비누는 일반 단톡만 — 비밀 단톡은 휴대폰에만 있다.
    caller = me_or_pc if room_id.startswith("g_") else get_current_username
    return await manager.update_group_info(room_id, await caller(authorization), body)


@router.patch("/conversations/{room_id}/settings")
async def update_group_settings(
    room_id: str,
    body: UpdateGroupSettingsPayload,
    authorization: str | None = Header(default=None),
):
    return await manager.update_group_settings(
        room_id, await get_current_username(authorization), body
    )


# ---------------------------------------------------------------------------
# 초대 토큰
# ---------------------------------------------------------------------------


@router.post("/conversations/{room_id}/invites")
async def create_group_invite(
    room_id: str,
    body: CreateInvitePayload,
    authorization: str | None = Header(default=None),
):
    return await manager.create_group_invite(
        room_id, await get_current_username(authorization), body
    )


@router.get("/conversations/{room_id}/invites")
async def list_group_invites(
    room_id: str, authorization: str | None = Header(default=None)
):
    return await manager.list_group_invites(
        room_id, await get_current_username(authorization)
    )


@router.delete("/conversations/{room_id}/invites/{token}")
async def revoke_group_invite(
    room_id: str,
    token: str,
    authorization: str | None = Header(default=None),
):
    return await manager.revoke_group_invite(
        room_id, await get_current_username(authorization), token
    )
