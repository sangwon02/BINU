from sqlmodel import select

from binu_server.db.models import ConversationPolicy, Room
from binu_server.db.session import get_db


def build_default_conversation_policy(room_id: str) -> ConversationPolicy:
    return ConversationPolicy(
        room_id=room_id,
        disappearing_enabled=False,
        default_disappear_after_sec=None,
        read_receipt_enabled=True,
        tap_to_reveal_enabled=False,
        screen_lock_required=False,
        block_capture=False,
        block_download=False,
    )


async def ensure_room_policy(db, room_id: str) -> ConversationPolicy:
    result = await db.execute(
        select(ConversationPolicy).where(ConversationPolicy.room_id == room_id)
    )
    policy = result.scalar_one_or_none()
    if policy:
        return policy

    policy = build_default_conversation_policy(room_id)
    db.add(policy)
    await db.flush()
    return policy


async def ensure_binu3_lite_v2_baseline() -> int:
    created = 0
    async with get_db() as db:
        room_ids = (
            (await db.execute(select(Room.id).order_by(Room.created_at.asc(), Room.id.asc())))
            .scalars()
            .all()
        )

        for room_id in room_ids:
            result = await db.execute(
                select(ConversationPolicy).where(ConversationPolicy.room_id == room_id)
            )
            if result.scalar_one_or_none():
                continue

            db.add(build_default_conversation_policy(room_id))
            created += 1

        await db.commit()

    return created
