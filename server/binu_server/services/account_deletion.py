"""회원 탈퇴 (2026-12-10 · `DELETE /me`) — 유예 없이 바로, 되돌릴 수 없다.

단톡에서 먼저 나가고(기존 나가기 그대로 — 방장 승계 · "나갔습니다"), 나머지는 한 트랜잭션으로 지운다.
내부 아이디와 공개키만 `retired_usernames` 에 남는다. 중간에 실패하면 계정이 남아 있으므로 다시 누르면 된다.

남기는 것: 상대 휴대폰 · PC 의 대화, 상대가 아직 안 받은 암호문(만료되면 지운다), 보낸 사진 · 파일의 암호문
(상대가 아직 안 열었을 수 있다 — 주인 이름만 지운다), 다른 사람이 쓴 글.
"""

import asyncio
import logging
import uuid
from dataclasses import dataclass, field

from fastapi import HTTPException
from sqlalchemy import delete, select, update

from binu_server.db import epoch_messages as em
from binu_server.db import epoch_prekeys as ep
from binu_server.db import normal_devices as nd
from binu_server.db import normal_e2ee as ne
from binu_server.db.models import (
    Base,
    ChatLog,
    Follow,
    LiveActivityToken,
    MediaUpload,
    PeerKAuthorMeta,
    RetiredUsername,
    Room,
    RoomMember,
    User,
)
from binu_server.db.session import get_db
from binu_server.storage import get_large_media_storage

logger = logging.getLogger(__name__)

# `users` 외래키 없이 그 사람 것인 행을 가리키는 칸. 외래키가 있는 칸은 아래에서 메타데이터로 찾는다.
# 순서: 키 · 기기보다 거기 딸린 prekey 가 먼저(`normal_identities` 외래키).
# 새 표를 만들면 `tests/integration/test_account_deletion.py` 가 여기 넣을지 묻는다.
OWNED_COLUMNS = (
    ne.SignedPrekey.user_id,
    ne.OneTimePrekey.user_id,
    ne.NormalIdentity.user_id,
    ne.NormalModuleIdentity.user_id,
    ne.MessageQueue.recipient_id,
    ne.DeliveryToken.for_user_id,
    ne.PendingRelaySignal.recipient_id,
    nd.DeviceSignedPrekey.user_id,
    nd.DeviceOneTimePrekey.user_id,
    nd.NormalDevice.user_id,
    nd.PcPairing.approved_username,
    nd.DeviceQueueItem.recipient_user_id,
    nd.NormalReadCursor.reader_user_id,
    nd.NormalReadCursor.peer_user_id,
    PeerKAuthorMeta.user_id,
    PeerKAuthorMeta.peer_user_id,
    LiveActivityToken.activity_id,
    ChatLog.from_user,
    ep.EpochSignedPrekey.user_id,
    ep.EpochOneTimePrekey.user_id,
    ep.EpochPrekeyRecovery.user_id,
    em.EpochMessage.recipient_id,
    em.EpochMessage.sender_id,
)


def user_fk_columns() -> list:
    """`users.username` 을 외래키로 가리키는 모든 칸 — 운영 표의 CASCADE 설정에 기대지 않고 직접 지운다."""
    return [
        column
        for table in reversed(Base.metadata.sorted_tables)
        for column in table.columns
        if any(fk.column is User.__table__.c.username for fk in column.foreign_keys)
    ]


@dataclass
class Leftover:
    """DB 밖에 남은 것 — 응답을 보낸 뒤 치운다."""

    friends: set[str] = field(default_factory=set)
    large_media: list[str] = field(default_factory=list)


# 지금 탈퇴 중인 계정 — 두 번 눌린 요청이 단톡 나가기를 나란히 돌면 "나갔습니다" 가 두 번 간다.
# shortcut: 프로세스 하나 안에서만 막는다(접속 소켓 표와 같다). 서버를 여러 프로세스로 늘리면 DB 잠금으로 바꾼다.
_in_progress: set[str] = set()
# 탈퇴는 한 번에 한 명씩 — 서로 친구인 두 사람이 동시에 탈퇴하면 친구 행을 엇갈려 잠가 교착이 난다.
_one_at_a_time = asyncio.Lock()


async def delete_account(manager, username: str) -> Leftover:
    if username in _in_progress:
        raise HTTPException(status_code=409, detail="already deleting")
    _in_progress.add(username)
    try:
        async with _one_at_a_time:
            return await _delete_account(manager, username)
    finally:
        _in_progress.discard(username)


async def _delete_account(manager, username: str) -> Leftover:
    nickname = await manager._get_nickname(username)
    async with get_db() as db:
        groups = (
            (
                await db.execute(
                    select(RoomMember.room_id)
                    .join(Room, Room.id == RoomMember.room_id)
                    .where(RoomMember.username == username, Room.conversation_type == "group")
                )
            )
            .scalars()
            .all()
        )
    for room_id in groups:
        # 남은 멤버에게 알리는 모양은 앱의 나가기(`leave-notice-signal.ts`)와 같다.
        try:
            await manager.remove_group_member(room_id, username, username)
        except HTTPException:
            # 그 사이 방이 없어졌거나 내보내졌다. 여기서 404 를 그대로 내면 앱이 `/me` 404 = "계정 없음" 으로 읽고
            # 계정은 살아 있는데 휴대폰 대화를 지운다.
            continue
        notice = {"display_name": nickname, "kicked": False, "event_id": uuid.uuid4().hex}
        await manager._queue_signal_for_room(room_id, username, "room_leave", room_id, notice)

    left = Leftover()
    async with get_db() as db:
        # 지우는 사이 이 계정 앞으로 새 행(친구 추가 등)이 끼어들지 못하게 잠근다.
        await db.execute(select(User.username).where(User.username == username).with_for_update())
        for mine, other in (
            (Follow.follower_username, Follow.followee_username),
            (Follow.followee_username, Follow.follower_username),
        ):
            left.friends |= set((await db.execute(select(other).where(mine == username))).scalars())
        # 보낸 사진 · 파일은 상대가 받은 메시지의 일부다 — 암호문은 두고 주인만 뗀다(열쇠는 상대에게만 있다).
        await db.execute(
            update(ne.MediaAttachment)
            .where(ne.MediaAttachment.owner_user_id == username)
            .values(owner_user_id="")
        )
        left.large_media = await _hand_over_large_media(db, username)
        identity = await db.get(ne.NormalIdentity, username)
        identity_pub = identity.identity_pub_base64 if identity is not None else None
        await db.execute(
            update(Room)
            .where(Room.last_message_from == username)
            .values(last_message_text=None, last_message_from=None)
        )
        for column in OWNED_COLUMNS:
            await db.execute(delete(column.class_).where(column == username))
        for column in user_fk_columns():
            await db.execute(delete(column.table).where(column == username))
        await db.execute(delete(User).where(User.username == username))
        db.add(RetiredUsername(username=username.lower(), identity_pub_base64=identity_pub))
        await db.commit()
    logger.info("account deleted · groups=%d", len(groups))
    return left


async def _hand_over_large_media(db, username: str) -> list[str]:
    """큰 영상 행은 `owner` 가 외래키라 비울 수 없다 — 받는 사람(1:1) · 남은 멤버(단톡)에게 넘기고, 받을 사람이
    없거나 올리다 만 것만 지운다(파일을 지울 id 를 돌려준다). 행 · 파일은 31일 뒤 `main.py` 가 지운다."""
    rows = (await db.execute(select(MediaUpload).where(MediaUpload.owner == username))).scalars()
    gone = []
    for row in rows.all():
        heir = await db.scalar(
            select(User.username).where(User.username == row.room_id, User.username != username)
        ) or await db.scalar(
            select(RoomMember.username)
            .where(RoomMember.room_id == row.room_id, RoomMember.username != username)
            .limit(1)
        )
        if heir is None or row.status != "ready":
            gone.append(row.media_id)
        else:
            row.owner = heir
    await db.flush()
    return gone


async def clean_up(manager, username: str, left: Leftover) -> None:
    """소켓 끊기 · 친구 목록 갱신 · 파일 삭제. 응답 뒤에 돈다 — 먼저 끊으면 앱이 성공을 받기 전에 로그아웃된다."""
    # 순환 import 를 피해 여기서 부른다(라우터가 이 서비스를 부른다).
    from binu_server.api.routers.normal_e2ee.messages import disconnect_user_sockets

    # PC 메시지함 소켓은 5초마다 토큰을 다시 보므로 스스로 닫힌다(`normal_device_mailbox.REVALIDATE_SEC`).
    await manager.disconnect_all_sessions(username, superseded=False)
    await disconnect_user_sockets(username)
    for friend in left.friends:
        await manager.send_friend_removed(friend, username)
    manager.unlink_profile_image(username)
    # shortcut: 지우다 실패하거나 서버가 꺼지면 암호문 파일이 남는다(주인 · 열쇠는 이미 없다 · S3 는 30일 뒤 지운다).
    storage = get_large_media_storage()
    for media_id in left.large_media:
        try:
            await storage.delete(media_id)
        except Exception as exc:  # noqa: BLE001 — 하나가 실패해도 나머지는 지운다
            logger.warning("account media delete failed: %s", type(exc).__name__)
