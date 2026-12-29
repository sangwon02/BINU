"""친구 그래프 관계 규칙 — 추가(follow) · 비공개 계정 · 차단 판정의 단일 출처 (2026-10-27).

그래프:
  - Follow 행 A→B = "A 가 B 를 추가했다". **친구** = 양방향(서로 추가).
  - 요청 상태 칸은 없다. **요청(pending)** = B 가 비공개이고 B→A 가 없는 A→B 행.
    수락(기존 accept)은 B→A 를 넣어 친구로 만든다 — 지금의 요청 · 수락 흐름 그대로다.
  - 모든 계정은 공개로 시작한다(`users.is_private` FALSE). 그래서 예전의 미수락 요청(되걸지
    않은 행)은 배포와 함께 활성 follow 가 된다. 비공개→공개는 대기 중 요청을 모두 승인한 것과
    같고, 공개→비공개는 친구 아닌 팔로워를 다시 요청으로 돌린다(행은 그대로, 뜻만 바뀐다).
  - 차단(`user_blocks`)은 한 방향 행이고, 판정은 양쪽 방향을 다 본다. 차단하면 Follow 를 양쪽
    다 지우므로(`FriendsMixin.block_user`) 친구 판정은 차단을 따로 볼 필요가 없지만, 여기
    함수들은 방어적으로 차단을 먼저 본다.

규칙 (S = 보내는 사람, R = 받는 사람):
  - `can_send_normal(S, R)` = 차단 없음 AND (R 이 S 를 추가함 OR R 이 공개). 서버 규칙은
    **막을 것만 막는다** — 차단한 쌍과, 비공개 계정에게 승인받지 않은 사람. 없는 R 은 예전처럼
    통과(메시지 큐는 원래 아무 이름이나 받았다). 나에게 보내기는 막지 않는다.
  - `can_use_secret(S, R)` = 차단 없음 AND (친구 OR 방을 하나라도 같이 씀) — 예전 peer 축
    게이트에 차단만 더한 것이다. 자기 자신은 아니다.
  - `can_invite_to_group_many(A, 초대받는 사람들, room_id)` = 단톡 직접 초대 (A = 초대하는 사람).
    친구는 어느 단톡이든 된다. 일반 단톡(`g_`)은 A 가 추가한 공개 계정도 된다(차단 없을 때).
    비밀 단톡(`sg_`)은 친구만이다.

일반 · 비밀 메시징, 미디어, peer 신호, 프레즌스, 단톡 초대, 프로필 · 검색이 모두 이 함수를
부른다. Follow 쿼리를 곳곳에 다시 쓰면 라이브 · 재생 · 미디어가 서로 다른 답을 낸다.
트랜잭션 경계는 호출자가 정한다 — 모두 열린 AsyncSession 을 받는다.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

from sqlalchemy import and_, not_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from binu_server.db.models import Follow, RetiredUsername, RoomMember, User, UserBlock

# 요청 목록 항목의 간선 상태(`follow_state`) — 친구가 아닌 한 방향 행 하나의 뜻.
FOLLOW_STATE_PENDING = "pending"
FOLLOW_STATE_FOLLOWING = "following"
# 요청을 만든 응답에만 쓰는 값 — 이번 추가로 서로 추가한 사이가 됐다.
FOLLOW_STATE_FRIEND = "friend"

# 보는 사람 V 기준 상대 T 와의 관계(`follow_relation`). 검색 · 프로필의 새 칸이다.
# 옛 `relation`(friend · incoming · requested · none)은 뜻을 바꾸지 않고 그대로 둔다.
RELATION_FRIEND = "friend"  # 서로 추가
RELATION_REQUESTED = "requested"  # 내가 비공개 T 를 추가했고 아직 승인 전
RELATION_FOLLOWING = "following"  # 내가 공개 T 를 추가했다(T 는 나를 추가하지 않음)
RELATION_INCOMING = "incoming"  # 비공개인 나를 T 가 추가했고 내가 아직 승인 전
RELATION_FOLLOWER = "follower"  # 공개인 나를 T 가 추가했다(나는 T 를 추가하지 않음)
RELATION_NONE = "none"
RELATION_BLOCKED = "blocked"  # 내가 T 를 차단했다(프로필에만)


def edge_state(*, followee_private: bool, mutual: bool) -> str:
    """한 방향 행 follower→followee 의 상태 — 친구가 아니고 받는 쪽이 비공개면 요청이다."""
    return FOLLOW_STATE_PENDING if followee_private and not mutual else FOLLOW_STATE_FOLLOWING


def relation_kind(
    *,
    i_follow: bool,
    follows_me: bool,
    viewer_private: bool,
    target_private: bool,
    blocked_by_me: bool = False,
) -> str:
    """`follow_relation` 값 — 위 RELATION_* 표 그대로."""
    if blocked_by_me:
        return RELATION_BLOCKED
    if i_follow and follows_me:
        return RELATION_FRIEND
    if i_follow:
        return RELATION_REQUESTED if target_private else RELATION_FOLLOWING
    if follows_me:
        return RELATION_INCOMING if viewer_private else RELATION_FOLLOWER
    return RELATION_NONE


@dataclass(frozen=True, slots=True)
class Relation:
    """보는 사람(viewer) → 상대(target) 관계 한 벌 — 프로필이 한 번에 쓴다."""

    i_follow: bool
    follows_me: bool
    blocked_by_me: bool
    blocked_me: bool
    viewer_private: bool
    target_private: bool

    @property
    def mutual(self) -> bool:
        return self.i_follow and self.follows_me

    @property
    def blocked(self) -> bool:
        return self.blocked_by_me or self.blocked_me

    @property
    def follow_relation(self) -> str:
        return relation_kind(
            i_follow=self.i_follow,
            follows_me=self.follows_me,
            viewer_private=self.viewer_private,
            target_private=self.target_private,
            blocked_by_me=self.blocked_by_me,
        )

    @property
    def can_message(self) -> bool:
        """`can_send_normal(viewer, target)` 와 같은 답."""
        return not self.blocked and (self.follows_me or not self.target_private)


# --------------------------------------------------------------------------- #
# 한 쌍
# --------------------------------------------------------------------------- #


async def user_exists(db: AsyncSession, username: str) -> bool:
    row = (await db.execute(select(User.username).where(User.username == username))).first()
    return row is not None


async def is_retired(db: AsyncSession, username: str) -> bool:
    """탈퇴한 계정의 내부 아이디인가 (`services/account_deletion.py`)."""
    return await db.get(RetiredUsername, username.lower()) is not None


async def follows(db: AsyncSession, follower: str, followee: str) -> bool:
    """follower 가 followee 를 추가했나 (한 방향)."""
    row = (
        await db.execute(
            select(Follow.id).where(
                Follow.follower_username == follower,
                Follow.followee_username == followee,
            )
        )
    ).first()
    return row is not None


async def is_mutual(db: AsyncSession, a: str, b: str) -> bool:
    """서로 추가한 사이(친구)인가 — 행 두 개를 한 번에 센다."""
    if a == b:
        return False
    rows = (
        await db.execute(
            select(Follow.follower_username).where(
                or_(
                    and_(Follow.follower_username == a, Follow.followee_username == b),
                    and_(Follow.follower_username == b, Follow.followee_username == a),
                )
            )
        )
    ).all()
    return {row[0] for row in rows} == {a, b}


async def is_private(db: AsyncSession, username: str) -> bool:
    """비공개 계정인가. 없는 사람은 공개로 본다(예전처럼 막지 않는다).

    탈퇴한 사람은 비공개로 본다 — 추가한 사람이 없으니 아무도 보낼 수 없고(403), 큐에 쌓이지 않는다.
    """
    value = (
        await db.execute(select(User.is_private).where(User.username == username))
    ).scalar_one_or_none()
    if value is None:
        return await is_retired(db, username)
    return bool(value)


async def blocked_by(db: AsyncSession, blocker: str, blocked: str) -> bool:
    """blocker 가 blocked 를 차단했나 (한 방향)."""
    row = (
        await db.execute(
            select(UserBlock.id).where(
                UserBlock.blocker_username == blocker,
                UserBlock.blocked_username == blocked,
            )
        )
    ).first()
    return row is not None


async def is_blocked_either(db: AsyncSession, a: str, b: str) -> bool:
    """두 사람 사이에 어느 쪽으로든 차단이 있나."""
    if a == b:
        return False
    row = (
        await db.execute(
            select(UserBlock.id)
            .where(
                or_(
                    and_(UserBlock.blocker_username == a, UserBlock.blocked_username == b),
                    and_(UserBlock.blocker_username == b, UserBlock.blocked_username == a),
                )
            )
            .limit(1)
        )
    ).first()
    return row is not None


async def shares_room(db: AsyncSession, a: str, b: str) -> bool:
    """두 사람이 방(RoomMember)을 하나라도 같이 쓰나. 자기 자신은 False."""
    if a == b:
        return False
    a_rooms = select(RoomMember.room_id).where(RoomMember.username == a)
    row = (
        await db.execute(
            select(RoomMember.room_id)
            .where(RoomMember.username == b, RoomMember.room_id.in_(a_rooms))
            .limit(1)
        )
    ).first()
    return row is not None


async def _follows_or_public(db: AsyncSession, sender: str, recipient: str) -> bool:
    """차단을 뺀 일반 메시지 규칙 — R 이 S 를 추가했거나 R 이 공개."""
    if await follows(db, recipient, sender):
        return True
    return not await is_private(db, recipient)


async def can_send_normal(db: AsyncSession, sender: str, recipient: str) -> bool:
    """일반 1:1 을 보내도 되나 — 차단 없음 AND (R 이 S 를 추가함 OR R 이 공개)."""
    if sender == recipient:
        return True
    if await is_blocked_either(db, sender, recipient):
        return False
    return await _follows_or_public(db, sender, recipient)


async def can_use_secret(db: AsyncSession, sender: str, recipient: str) -> bool:
    """비밀 1:1 축을 써도 되나 — 차단 없음 AND (친구 OR 같은 방). 자기 자신은 아니다."""
    if sender == recipient:
        return False
    if await is_blocked_either(db, sender, recipient):
        return False
    if await is_mutual(db, sender, recipient):
        return True
    return await shares_room(db, sender, recipient)


async def edge_follow_state(db: AsyncSession, follower: str, followee: str) -> str:
    """follower→followee 행의 상태 — `edge_state` 를 DB 에서 읽어 판정한다."""
    return edge_state(
        followee_private=await is_private(db, followee),
        mutual=await follows(db, followee, follower),
    )


async def load_relation(db: AsyncSession, viewer: str, target: str) -> Relation:
    """viewer → target 관계 한 벌 — Follow · 차단 · 비공개를 쿼리 세 번으로 읽는다."""
    if viewer == target:
        private = await is_private(db, viewer)
        return Relation(False, False, False, False, private, private)
    edges = {
        (row[0], row[1])
        for row in (
            await db.execute(
                select(Follow.follower_username, Follow.followee_username).where(
                    or_(
                        and_(
                            Follow.follower_username == viewer,
                            Follow.followee_username == target,
                        ),
                        and_(
                            Follow.follower_username == target,
                            Follow.followee_username == viewer,
                        ),
                    )
                )
            )
        ).all()
    }
    blocks = {
        (row[0], row[1])
        for row in (
            await db.execute(
                select(UserBlock.blocker_username, UserBlock.blocked_username).where(
                    or_(
                        and_(
                            UserBlock.blocker_username == viewer,
                            UserBlock.blocked_username == target,
                        ),
                        and_(
                            UserBlock.blocker_username == target,
                            UserBlock.blocked_username == viewer,
                        ),
                    )
                )
            )
        ).all()
    }
    private = await private_among(db, (viewer, target))
    return Relation(
        i_follow=(viewer, target) in edges,
        follows_me=(target, viewer) in edges,
        blocked_by_me=(viewer, target) in blocks,
        blocked_me=(target, viewer) in blocks,
        viewer_private=viewer in private,
        target_private=target in private,
    )


async def follow_relation(db: AsyncSession, viewer: str, target: str) -> str:
    return (await load_relation(db, viewer, target)).follow_relation


# --------------------------------------------------------------------------- #
# 목록용 (한 번에 여러 사람)
# --------------------------------------------------------------------------- #


def not_blocked_with(me: str, username_column):
    """SQL 조건 — `username_column` 이 나와 어느 쪽으로든 차단 관계가 아니다.

    검색 · 요청 목록 · 친구 목록이 WHERE 에 붙여 쓴다(사람 수만큼 따로 묻지 않는다).
    """
    blocked_by_me = select(UserBlock.blocked_username).where(UserBlock.blocker_username == me)
    blocked_me = select(UserBlock.blocker_username).where(UserBlock.blocked_username == me)
    return and_(not_(username_column.in_(blocked_by_me)), not_(username_column.in_(blocked_me)))


async def blocked_among(db: AsyncSession, me: str, others: Iterable[str]) -> set[str]:
    """`others` 중 나와 어느 쪽으로든 차단 관계인 사람."""
    candidates = set(others) - {me}
    if not candidates:
        return set()
    rows = (
        await db.execute(
            select(UserBlock.blocker_username, UserBlock.blocked_username).where(
                or_(
                    and_(
                        UserBlock.blocker_username == me,
                        UserBlock.blocked_username.in_(candidates),
                    ),
                    and_(
                        UserBlock.blocked_username == me,
                        UserBlock.blocker_username.in_(candidates),
                    ),
                )
            )
        )
    ).all()
    return {blocked if blocker == me else blocker for blocker, blocked in rows}


async def private_among(db: AsyncSession, usernames: Iterable[str]) -> set[str]:
    """`usernames` 중 비공개 계정."""
    names = set(usernames)
    if not names:
        return set()
    rows = (
        await db.execute(
            select(User.username).where(User.username.in_(names), User.is_private.is_(True))
        )
    ).all()
    return {row[0] for row in rows}


async def mutual_friends(db: AsyncSession, username: str) -> set[str]:
    """서로 추가한 사람 전부 (내가 추가한 사람 ∩ 나를 추가한 사람)."""
    back = select(Follow.follower_username).where(Follow.followee_username == username)
    rows = (
        await db.execute(
            select(Follow.followee_username).where(
                Follow.follower_username == username,
                Follow.followee_username.in_(back),
            )
        )
    ).all()
    return {row[0] for row in rows} - {username}


async def followed_among(db: AsyncSession, follower: str, followees: Iterable[str]) -> set[str]:
    """`followees` 중 `follower` 가 추가한 사람 (한 방향). 비공개 계정으로 향한 요청도 들어 있다."""
    names = set(followees)
    if not names:
        return set()
    rows = (
        await db.execute(
            select(Follow.followee_username).where(
                Follow.follower_username == follower,
                Follow.followee_username.in_(names),
            )
        )
    ).all()
    return {row[0] for row in rows}


async def room_sharers(db: AsyncSession, candidates: Iterable[str], username: str) -> set[str]:
    """`candidates` 중 `username` 과 방을 하나라도 같이 쓰는 사람. 자기 자신은 뺀다."""
    names = set(candidates) - {username}
    if not names:
        return set()
    my_rooms = select(RoomMember.room_id).where(RoomMember.username == username)
    rows = (
        await db.execute(
            select(RoomMember.username)
            .where(RoomMember.username.in_(names), RoomMember.room_id.in_(my_rooms))
            .distinct()
        )
    ).all()
    return {row[0] for row in rows}


# 비밀 단톡 방 id 접두 — `sg_<hex64>` (db/models.py rooms.id 주석).
SECRET_GROUP_ROOM_PREFIX = "sg_"
# 일반 단톡 방 id 접두 — `g_<hex64>`.
NORMAL_GROUP_ROOM_PREFIX = "g_"


async def secret_group_sharers(
    db: AsyncSession, candidates: Iterable[str], username: str
) -> set[str]:
    """`candidates` 중 `username` 과 **비밀 단톡(`sg_`)** 을 하나라도 같이 쓰는 사람. 자기 자신은 뺀다.

    `room_sharers` 의 비밀 단톡 한정판이다 (2026-10-27). 차단해도 단톡은 그대로여야 하는데,
    1:1 축 신호 중 비밀 단톡 키에까지 영향을 주는 것(K_author 생존 증명)을 어디까지 보낼지
    고를 때 쓴다(`kauthor._blocked_outside_secret_groups`).
    """
    names = set(candidates) - {username}
    if not names:
        return set()
    # `_` 는 LIKE 의 한 글자 와일드카드라 autoescape 로 글자 그대로 비교한다.
    in_secret_group = RoomMember.room_id.startswith(SECRET_GROUP_ROOM_PREFIX, autoescape=True)
    my_rooms = select(RoomMember.room_id).where(RoomMember.username == username, in_secret_group)
    rows = (
        await db.execute(
            select(RoomMember.username)
            .where(
                RoomMember.username.in_(names),
                RoomMember.room_id.in_(my_rooms),
                in_secret_group,
            )
            .distinct()
        )
    ).all()
    return {row[0] for row in rows}


async def can_send_normal_many(
    db: AsyncSession, senders: Iterable[str], recipient: str
) -> set[str]:
    """`senders` 중 `can_send_normal(s, recipient)` 가 True 인 사람 — 같은 규칙을 한 번에."""
    candidates = set(senders)
    if not candidates:
        return set()
    allowed = candidates & {recipient}
    rest = candidates - allowed
    if not rest:
        return allowed
    rest -= await blocked_among(db, recipient, rest)
    if not rest:
        return allowed
    if not await is_private(db, recipient):
        return allowed | rest
    followed = (
        await db.execute(
            select(Follow.followee_username).where(
                Follow.follower_username == recipient,
                Follow.followee_username.in_(rest),
            )
        )
    ).all()
    return allowed | (rest & {row[0] for row in followed})


async def can_use_secret_many(db: AsyncSession, senders: Iterable[str], recipient: str) -> set[str]:
    """`senders` 중 `can_use_secret(s, recipient)` 가 True 인 사람 — 같은 규칙을 한 번에."""
    candidates = set(senders) - {recipient}
    if not candidates:
        return set()
    candidates -= await blocked_among(db, recipient, candidates)
    if not candidates:
        return set()
    allowed = candidates & await mutual_friends(db, recipient)
    rest = candidates - allowed
    if rest:
        allowed |= await room_sharers(db, rest, recipient)
    return allowed


async def can_invite_to_group_many(
    db: AsyncSession, actor: str, invitees: Iterable[str], *, room_id: str
) -> set[str]:
    """`invitees` 중 `actor` 가 단톡 `room_id` 에 직접 초대할 수 있는 사람. 자기 자신은 뺀다.

    - 서로 추가한 친구 → 어느 단톡이든 된다.
    - 일반 단톡(`g_`) → 친구가 아니어도 내가 추가한 **공개 계정**이면 된다. 어느 쪽이든 차단이
      있으면 안 된다. 비공개 계정으로 향한 행은 아직 요청이라 치지 않는다(`edge_state`) — 공개일 때
      추가했어도 지금 비공개면 마찬가지다. 나를 추가하기만 한 사람도 안 된다.
    - 비밀 단톡(`sg_`) · 그 밖의 방 → 친구만. 일반 단톡의 완화를 일부러 넘기지 않는다.

    친구 판정에는 차단을 따로 묻지 않는다 — 차단하면 Follow 가 양쪽 다 지워진다(`block_user`).
    쿼리는 사람 수와 상관없이 많아야 네 번이고, 모두 친구이거나 비밀 단톡이면 한 번이다.
    """
    candidates = set(invitees) - {actor}
    if not candidates:
        return set()
    allowed = candidates & await mutual_friends(db, actor)
    rest = candidates - allowed
    if not rest or not room_id.startswith(NORMAL_GROUP_ROOM_PREFIX):
        return allowed
    rest = await followed_among(db, actor, rest)
    rest -= await private_among(db, rest)
    rest -= await blocked_among(db, actor, rest)
    return allowed | rest
