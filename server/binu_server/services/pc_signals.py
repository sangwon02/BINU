"""PC 비누 · 일반채팅 반응 · 모두에게 삭제를 PC 에도 (2026-12-10).

휴대폰끼리는 예전 그대로 `/signals` → 상대 `/ws` 로 간다. PC 기능이 켜져 있으면 같은 신호를 기기 메시지함
(`normal_device_queue`, route = "signal")에도 넣는다 — PC 가 꺼져 있어도 7일 안에 켜면 받는다.
  - 받는 쪽: 상대 · 단톡 멤버의 PC, 보낸 사람의 다른 기기(PC 에서 했으면 내 휴대폰도)
  - 내용은 `/signals` 가 이미 서버에 주던 것(어느 메시지 · 어떤 반응)뿐이고 본문은 없다
작성자 확인(삭제는 쓴 사람만)은 휴대폰처럼 받는 앱이 한다.
"""

from __future__ import annotations

import re

from sqlalchemy import select

from binu_server.db.models import RoomMember
from binu_server.db.normal_devices import PHONE_DEVICE_ID, NormalDevice
from binu_server.db.session import get_db
from binu_server.helpers import now_utc
from binu_server.services import relationships
from binu_server.services.messaging import is_secret_peer_signal
from binu_server.services.normal_devices import load_device_list
from binu_server.services.normal_read_cursors import NORMAL_GROUP_ID

_MESSAGE_ID = re.compile(r"[0-9a-f]{32}")


def normal_action(body) -> dict | None:
    """`POST /signals` 본문이 일반 1:1 · 일반 단톡의 반응 · 삭제면 기기에 줄 내용, 아니면 None."""
    if body.type not in ("reaction", "delete") or not _MESSAGE_ID.fullmatch(body.local_message_id):
        return None
    payload = body.payload if isinstance(body.payload, dict) else {}
    out: dict = {"type": body.type, "id": body.local_message_id}
    if body.room_id is not None:
        if not NORMAL_GROUP_ID.fullmatch(body.room_id):
            return None
        out["group"] = body.room_id
    elif body.peer_user_id and not is_secret_peer_signal(
        body.type, body.local_message_id, payload
    ):
        out["to"] = body.peer_user_id
    else:
        return None
    if body.type == "reaction":
        emoji = payload.get("emoji")
        if emoji is not None and not (isinstance(emoji, str) and 0 < len(emoji) <= 32):
            return None
        out["emoji"] = emoji
    return out


async def deliver(sender: str, sender_device: str, action: dict) -> None:
    """상대 · 멤버의 PC 들과 보낸 사람의 다른 기기들에 넣고, 붙어 있으면 바로 보낸다."""
    async with get_db() as db:
        if "group" in action:
            rows = await db.execute(
                select(RoomMember.username).where(RoomMember.room_id == action["group"])
            )
            others = set(rows.scalars()) - {sender}
        elif await relationships.is_blocked_either(db, sender, action["to"]):
            others = set()
        else:
            others = {action["to"]}
        # PC 를 연결한 사람만 기기 목록을 계산한다(대부분은 없다).
        linked = await db.execute(
            select(NormalDevice.user_id)
            .where(
                NormalDevice.user_id.in_(others | {sender}),
                NormalDevice.kind == "pc",
                NormalDevice.revoked_at.is_(None),
                NormalDevice.expires_at > now_utc(),
            )
            .distinct()
        )
        targets: list[tuple[str, str]] = []
        for user in linked.scalars().all():
            listed = await load_device_list(db, user)
            if listed is None or not listed["normal_md_v2"]:
                continue
            for d in listed["devices"]:
                skip = sender_device if user == sender else PHONE_DEVICE_ID
                if d["device_id"] != skip:
                    targets.append((user, d["device_id"]))
    if targets:
        # 순환 import 회피 — 기기 소켓 목록은 라우터 모듈에 있다.
        from binu_server.api.routers.normal_device_mailbox import enqueue_signal

        await enqueue_signal(sender, sender_device, targets, action)
