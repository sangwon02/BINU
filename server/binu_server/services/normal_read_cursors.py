"""PC 비누 · 일반 1:1 · 일반 단톡 읽음 커서 — 저장 · 조회 · 기기 알림 (2026-11-27 · 단톡 12-10).

휴대폰끼리의 읽음은 예전 그대로 `/signals` → 상대 `/ws` 로 간다. 서버 PC 기능이 켜져 있으면 그 위에
일반 1:1 커서를 표(`normal_read_cursors`)에 남기고, 값이 오르면 기기 메시지함 소켓으로 알린다.
  - 읽은 사람의 모든 기기(휴대폰 · PC): 내 안 읽은 수 맞추기
  - 상대의 PC: 상대가 보낸 메시지의 "1" 지우기 (상대 휴대폰은 기존 `/ws` 로 이미 받는다)

일반 단톡은 같은 표에 `peer_user_id` = 방 id 로 남긴다(방 id 66자 · 아이디 30자 이하라 겹치지 않는다).
옛 앱은 1:1 로 잘못 읽지 않게 알림 종류(`group_read_cursor`)와 조회 칸(`groups`)을 따로 쓴다.
"""

from __future__ import annotations

import logging
import re

from sqlalchemy import func, or_, select, update
from sqlalchemy.exc import IntegrityError

from binu_server.db.models import RoomMember
from binu_server.db.normal_devices import NormalReadCursor
from binu_server.db.session import get_db
from binu_server.helpers import now_utc
from binu_server.services import relationships
from binu_server.services.messaging import (
    READ_CURSOR_SIGNAL,
    _read_cursor_payload_value,
    peer_read_cursor_scope,
)

logger = logging.getLogger(__name__)

READ_CURSOR_FRAME = "read_cursor"
GROUP_READ_CURSOR_FRAME = "group_read_cursor"
NORMAL_GROUP_ID = re.compile(r"g_[0-9a-f]{64}")
LIST_LIMIT = 1000
GROUP_LIST_LIMIT = 5000
_MAX_SAFE_MS = 2**53 - 1


def normal_cursor_value(body) -> int | None:
    """`POST /signals` 본문이 일반 1:1 읽음 커서면 그 값(ms), 아니면 None. 비밀 1:1 · 단톡은 None."""
    if body.type != READ_CURSOR_SIGNAL or body.room_id is not None or not body.peer_user_id:
        return None
    payload = body.payload if isinstance(body.payload, dict) else {}
    if peer_read_cursor_scope(body.local_message_id, payload, "", body.peer_user_id) != "":
        return None
    return _up_to_ts(payload)


def group_cursor_value(body) -> int | None:
    """`POST /signals` 본문이 일반 단톡(`g_`) 읽음 커서면 그 값(ms), 아니면 None."""
    if body.type != READ_CURSOR_SIGNAL or not NORMAL_GROUP_ID.fullmatch(body.room_id or ""):
        return None
    return _up_to_ts(body.payload if isinstance(body.payload, dict) else {})


def _up_to_ts(payload: dict) -> int | None:
    parsed = _read_cursor_payload_value(payload)
    if parsed is None or not 0 < parsed[0] <= _MAX_SAFE_MS:
        return None
    return int(parsed[0])


async def advance(reader: str, peer: str, up_to_ts: int) -> bool:
    """커서를 올린다 — 올랐으면 True. 작거나 같은 값은 그대로 둔다."""
    for _ in range(2):
        async with get_db() as db:
            res = await db.execute(
                update(NormalReadCursor)
                .where(
                    NormalReadCursor.reader_user_id == reader,
                    NormalReadCursor.peer_user_id == peer,
                    NormalReadCursor.up_to_ts < up_to_ts,
                )
                .values(up_to_ts=up_to_ts, updated_at=now_utc())
            )
            if res.rowcount:
                await db.commit()
                return True
            if await db.get(NormalReadCursor, (reader, peer)) is not None:
                return False
            db.add(NormalReadCursor(reader_user_id=reader, peer_user_id=peer, up_to_ts=up_to_ts))
            try:
                await db.commit()
                return True
            except IntegrityError:
                await db.rollback()  # 같은 순간 다른 기기가 먼저 넣었다 — 한 번 더 올려 본다.
    return False


async def record(reader: str, peer: str, up_to_ts: int) -> None:
    """일반 1:1 읽음을 남기고, 올랐으면 기기들에 알린다. 차단한 사이면 남기지 않는다."""
    async with get_db() as db:
        if await relationships.is_blocked_either(db, reader, peer):
            return
    if not await advance(reader, peer, up_to_ts):
        return
    # 순환 import 회피 — 기기 소켓 목록은 라우터 모듈에 있다.
    from binu_server.api.routers.normal_device_mailbox import push_to_user_devices

    frame = {
        "type": READ_CURSOR_FRAME,
        "reader_user_id": reader,
        "peer_user_id": peer,
        "up_to_ts": up_to_ts,
    }
    await push_to_user_devices({reader}, frame)
    await push_to_user_devices({peer}, frame, pcs_only=True)


async def record_group(reader: str, group_id: str, up_to_ts: int) -> None:
    """일반 단톡 읽음을 남기고, 올랐으면 내 기기들과 멤버들의 PC 에 알린다(멤버 확인은 신호 릴레이가 했다)."""
    if not await advance(reader, group_id, up_to_ts):
        return
    from binu_server.api.routers.normal_device_mailbox import push_to_user_devices

    async with get_db() as db:
        rows = await db.execute(select(RoomMember.username).where(RoomMember.room_id == group_id))
        others = set(rows.scalars()) - {reader}
    frame = {
        "type": GROUP_READ_CURSOR_FRAME,
        "reader_user_id": reader,
        "group_id": group_id,
        "up_to_ts": up_to_ts,
    }
    await push_to_user_devices({reader}, frame)
    await push_to_user_devices(others, frame, pcs_only=True)


async def list_groups_for(user_id: str) -> list[dict]:
    """내가 들어 있는 일반 단톡의 멤버별 읽은 곳. 최근 것부터."""
    async with get_db() as db:
        rows = (
            await db.execute(
                select(NormalReadCursor)
                .where(
                    NormalReadCursor.peer_user_id.in_(
                        select(RoomMember.room_id).where(RoomMember.username == user_id)
                    )
                )
                .order_by(NormalReadCursor.updated_at.desc())
                .limit(GROUP_LIST_LIMIT)
            )
        ).scalars()
        return [
            {
                "reader_user_id": r.reader_user_id,
                "group_id": r.peer_user_id,
                "up_to_ts": r.up_to_ts,
            }
            for r in rows
        ]


async def list_for(user_id: str) -> list[dict]:
    """일반 1:1 — 내가 읽은 커서(reader = 나)와 상대가 나와의 대화를 읽은 커서(peer = 나). 최근 것부터."""
    async with get_db() as db:
        rows = (
            await db.execute(
                select(NormalReadCursor)
                .where(
                    or_(
                        NormalReadCursor.reader_user_id == user_id,
                        NormalReadCursor.peer_user_id == user_id,
                    ),
                    func.length(NormalReadCursor.peer_user_id) < 66,  # 단톡 줄(방 id)은 따로 준다
                )
                .order_by(NormalReadCursor.updated_at.desc())
                .limit(LIST_LIMIT)
            )
        ).scalars()
        return [
            {
                "reader_user_id": r.reader_user_id,
                "peer_user_id": r.peer_user_id,
                "up_to_ts": r.up_to_ts,
            }
            for r in rows
        ]
