"""friends 라우터: /friends*, /friends/requests*, /users/search, /follows/*, /blocks*, /reports."""

from fastapi import APIRouter, Header, HTTPException, Query

from binu_server.api.deps import get_current_username, manager
from binu_server.api.routers.normal_devices import me_or_pc as _me_or_pc
from binu_server.schemas import (
    AddFriendRequestPayload,
    BlockUserPayload,
    ContactsSyncReq,
    ReportUserPayload,
)
from binu_server.services.friends import USER_SEARCH_LIMIT_MAX, claim_user_search_slot

router = APIRouter()


@router.get("/friends")
async def get_friends(query: str | None = None, authorization: str | None = Header(default=None)):
    return await manager.list_friends(await _me_or_pc(authorization), query)


@router.get("/users/search")
async def search_users(
    q: str = Query(default="", max_length=64),
    limit: int = Query(default=20, ge=1, le=USER_SEARCH_LIMIT_MAX),
    authorization: str | None = Header(default=None),
):
    """아이디 검색 — 친구 추가 화면의 실시간 사람 목록. `{items, truncated}` 를 돌려준다.

    `/friends/search` 가 아닌 이유: 옛 서버는 그 경로를 `/friends/{friend_id}` 로 받아
    "search" 라는 사람을 찾는다. 이 경로는 옛 서버에서 404 라 앱이 "지원 안 함" 으로 읽는다.
    """
    username = await _me_or_pc(authorization)
    retry_after = claim_user_search_slot(username)
    if retry_after:
        raise HTTPException(
            status_code=429,
            detail="too many searches",
            headers={"Retry-After": str(retry_after)},
        )
    return await manager.search_users(username, q, limit)


@router.get("/friends/requests")
async def get_friend_requests(authorization: str | None = Header(default=None)):
    return await manager.list_friend_requests(await _me_or_pc(authorization))


@router.get("/friends/requests/sent")
async def get_sent_friend_requests(authorization: str | None = Header(default=None)):
    """내가 보낸 미수락 요청. `/friends/{friend_id}` 보다 **위**에 있어야 한다."""
    return await manager.list_sent_friend_requests(await _me_or_pc(authorization))


@router.delete("/friends/{friend_id}")
async def remove_friend(friend_id: str, authorization: str | None = Header(default=None)):
    """친구 삭제 — 양방향 Follow 제거. 멱등."""
    return await manager.remove_friend(await get_current_username(authorization), friend_id)


@router.get("/friends/{friend_id}")
async def get_friend_profile(friend_id: str, authorization: str | None = Header(default=None)):
    return await manager.get_friend_profile(await get_current_username(authorization), friend_id)


@router.post("/friends/contacts/sync")
async def sync_contacts(body: ContactsSyncReq, authorization: str | None = Header(default=None)):
    """연락처로 친구 자동 추가 (2026-10-30) — 가입한 사람을 알림 없이 추가 · 요청한다."""
    return await manager.sync_contacts(await get_current_username(authorization), body.phones)


@router.post("/friends/requests")
async def create_friend_request(
    body: AddFriendRequestPayload, authorization: str | None = Header(default=None)
):
    return await manager.create_friend_request(await _me_or_pc(authorization), body)


@router.post("/friends/requests/{request_id}/accept")
async def accept_friend_request(request_id: str, authorization: str | None = Header(default=None)):
    return await manager.accept_friend_request(await _me_or_pc(authorization), request_id)


@router.post("/friends/requests/{request_id}/reject")
async def reject_friend_request(request_id: str, authorization: str | None = Header(default=None)):
    return await manager.reject_friend_request(
        await get_current_username(authorization), request_id
    )


# --------------------------------------------------------------------------- #
# 한 방향 추가 취소 · 차단 (2026-10-27). /friends/ 밑에 두지 않는다 — GET · DELETE
# /friends/<x> 는 프로필 조회 · 친구 삭제가 받는다(옛 서버도 같다).
# --------------------------------------------------------------------------- #


@router.delete("/follows/{username}")
async def remove_follow(username: str, authorization: str | None = Header(default=None)):
    """추가 취소 · 보낸 요청 취소 — 내 쪽 Follow 만 지운다. 멱등."""
    return await manager.remove_follow(await get_current_username(authorization), username)


@router.post("/blocks")
async def block_user(body: BlockUserPayload, authorization: str | None = Header(default=None)):
    """차단 — 두 사람 사이 Follow 를 양쪽 다 지운다. 멱등."""
    return await manager.block_user(await _me_or_pc(authorization), body)


@router.post("/reports", status_code=201)
async def report_user(body: ReportUserPayload, authorization: str | None = Header(default=None)):
    """사용자 신고 → `{id}`. 대화 내용은 받지 않는다."""
    return await manager.report_user(await get_current_username(authorization), body)


@router.delete("/blocks/{username}")
async def unblock_user(username: str, authorization: str | None = Header(default=None)):
    """차단 해제 — 지운 친구 관계는 되살리지 않는다. 멱등."""
    return await manager.unblock_user(await _me_or_pc(authorization), username)


@router.get("/blocks")
async def list_blocks(authorization: str | None = Header(default=None)):
    """내가 차단한 사람 — 최근에 막은 순."""
    return await manager.list_blocks(await _me_or_pc(authorization))
