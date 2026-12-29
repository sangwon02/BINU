"""nearby 라우터: /nearby/code, /nearby/resolve — 주변 친구 찾기 임시 코드 (2026-10-30).

아이폰은 블루투스 광고에 username(13자)을 다 못 실어 짧은 임시 코드를 알린다. 받는 쪽은 그 코드를
여기서 username 으로 바꾼 뒤 예전처럼 프로필을 본다. 자세한 사정은 `services/nearby_codes.py`.
"""

from fastapi import APIRouter, Header
from sqlalchemy import select

from binu_server.api.deps import get_current_username
from binu_server.db.models import UserBlock
from binu_server.db.session import get_db
from binu_server.schemas import NearbyResolveReq
from binu_server.services.nearby_codes import is_code, nearby_codes

router = APIRouter()


@router.post("/nearby/code")
async def issue_nearby_code(authorization: str | None = Header(default=None)):
    """내 임시 코드 — Find 화면을 여는 동안 블루투스로 알릴 값. 수명이 넉넉하면 같은 코드다."""
    username = await get_current_username(authorization)
    code, expires_in = nearby_codes.issue(username)
    return {"code": code, "expires_in_sec": expires_in}


@router.post("/nearby/resolve")
async def resolve_nearby_codes(
    body: NearbyResolveReq, authorization: str | None = Header(default=None)
):
    """들은 코드 → username. 지난 · 모르는 코드, 나 자신, **나를 차단한 사람**은 빼고 준다 —
    빠진 코드는 레이더에 세우지 않는다(프로필이 404 인 사람과 같다).

    내가 차단한 사람은 준다 (2026-10-31). 안드로이드는 username 을 그대로 알려 차단한 사람도 레이더에
    "차단됨" 으로 서는데(프로필이 `blocked_by_me` 를 싣는다), 아이폰 코드만 여기서 빠져 같은 사람이
    폰에 따라 보이기도 하고 안 보이기도 했다. 나를 차단한 사람은 프로필도 404 라 예전처럼 뺀다.
    """
    username = await get_current_username(authorization)
    found = nearby_codes.lookup(code for code in body.codes if is_code(code))
    others = {code: owner for code, owner in found.items() if owner != username}
    if others:
        async with get_db() as db:
            rows = await db.execute(
                select(UserBlock.blocker_username).where(
                    UserBlock.blocked_username == username,
                    UserBlock.blocker_username.in_(set(others.values())),
                )
            )
            blocked_me = {row[0] for row in rows.all()}
        others = {code: owner for code, owner in others.items() if owner not in blocked_me}
    return {"users": others}
