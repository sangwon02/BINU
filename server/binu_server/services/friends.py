"""친구 그래프/요청/목록 메서드 (ConnectionManager 에서 추출한 FriendsMixin).

왜: 모놀리스 ConnectionManager 에서 "친구" 도메인 메서드만 떼어내 표면을 줄인다.
동작은 그대로 — 메서드 본문을 한 줄도 바꾸지 않고 옮기기만 한다. ConnectionManager
가 이 Mixin 을 상속하므로 self.send_user / self._get_nickname /
self._online_status_map 같은 공유 헬퍼·상태는 런타임에 그대로 해결된다(상속).

presence-broadcast 류(subscribe_presence_friends, online_friends_snapshot,
_online_status_map 등)는 이번 범위가 아니라 ConnectionManager 에 남아 있고,
list_friends 등이 self 로 호출하면 런타임에 해결된다.
"""

import asyncio
import logging
import math
import time
from collections import OrderedDict, deque
from datetime import date, timedelta

from fastapi import HTTPException
from sqlalchemy import and_, case, delete, exists, func, not_, or_, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import aliased

from binu_server.db.models import ContactAutoAddSeen, Follow, User, UserBlock, UserReport
from binu_server.db.session import get_db
from binu_server.helpers import now_utc
from binu_server.schemas import AddFriendRequestPayload, BlockUserPayload, ReportUserPayload
from binu_server.serialization import (
    build_follow_request_id,
    parse_follow_request_id,
    serialize_blocked_user,
    serialize_friend_profile,
    serialize_friend_request,
    serialize_friend_summary,
    serialize_user_search_result,
)
from binu_server.services import relationships
from binu_server.services.phone_verification import normalize_contact_phone

logger = logging.getLogger(__name__)

# 연락처 자동 추가 하루 한도 (2026-10-30 · `sync_contacts`). 남의 번호를 대량으로 넣어 가입자를
# 캐내지 못하게 사람마다 하루 부르는 횟수 · 확인하는 번호 수를 묶는다. 보통은 앱이 하루 한 번 연락처
# 전체(몇백 개)를 보낸다. 메모리 전용(uvicorn 단일 프로세스) — 재시작하면 풀린다(허용).
CONTACT_SYNC_MAX_CALLS_PER_DAY = 10
CONTACT_SYNC_MAX_NUMBERS_PER_DAY = 5_000
# 한 번에 받는 번호 수 — 스키마(`ContactsSyncReq`)와 같다.
CONTACT_SYNC_MAX_NUMBERS_PER_CALL = 2_000

USER_REPORTS_PER_DAY = 20


class ContactSyncBudget:
    """(사람, 날짜) → (부른 횟수, 확인한 번호 수). 날짜가 바뀌면 지난 날 기록은 버린다."""

    def __init__(self, today=date.today) -> None:
        self._today = today
        self._day: date | None = None
        self._used: dict[str, tuple[int, int]] = {}

    def take(self, username: str, numbers: int) -> int | None:
        """이번 부름에서 확인해도 되는 번호 수. 아무것도 할 수 없으면 None(429).

        남은 번호 한도가 보낸 수보다 적으면 **남은 만큼만** 준다 (2026-10-31). 예전엔 통째로 429 를
        돌려줘서, 연락처가 5000개를 넘는 사람은 세 번째 묶음이 매번 거절되고 그 뒤 번호는 영영 맞춰지지
        않았다. 하루 부름 횟수를 넘었거나 번호 한도가 이미 다 찼으면 None — 이때는 부름도 세지 않는다.
        """
        today = self._today()
        if today != self._day:
            self._day = today
            self._used = {}
        calls, total = self._used.get(username, (0, 0))
        if calls + 1 > CONTACT_SYNC_MAX_CALLS_PER_DAY:
            return None
        remaining = max(0, CONTACT_SYNC_MAX_NUMBERS_PER_DAY - total)
        if numbers > 0 and remaining == 0:
            return None
        granted = min(numbers, remaining)
        self._used[username] = (calls + 1, total + granted)
        return granted


contact_sync_budget = ContactSyncBudget()

# 친구 요청 알림 쿨다운 (2026-10-24) — 같은 (보낸 사람, 받는 사람) 쌍에는 이 시간에 한 번만
# FCM 을 띄운다. 요청 → 삭제(DELETE /friends/{id}) → 다시 요청을 되풀이하면 @핸들만 아는
# 누구에게든 알림을 퍼부을 수 있었다. 요청 생성 · WS 이벤트 · 응답은 그대로 — 알림만 거른다.
# uvicorn 단일 프로세스라 인메모리로 충분하다. 재시작하면 쿨다운이 풀린다(허용).
FRIEND_REQUEST_PUSH_COOLDOWN_SEC = 10 * 60
# 기록이 이만큼을 넘으면 쿨다운이 지난 것부터, 그래도 넘치면 오래된 것부터 버린다.
_FRIEND_REQUEST_PUSH_MAX_KEYS = 10_000

# (요청자, 받는 사람) → 마지막 알림 시각(time.monotonic). 기록할 때마다 맨 뒤로 옮겨서
# 순서 = 시각 순이다 — 앞에서부터 버리면 오래된 것부터 버려진다.
_friend_request_push_sent_at: OrderedDict[tuple[str, str], float] = OrderedDict()


def _claim_friend_request_push(requester: str, target: str) -> bool:
    """이 쌍에 지금 알림을 보내도 되면 시각을 남기고 True, 쿨다운 안이면 False."""
    sent_at = _friend_request_push_sent_at
    now = time.monotonic()
    key = (requester, target)
    last = sent_at.get(key)
    if last is not None and now - last < FRIEND_REQUEST_PUSH_COOLDOWN_SEC:
        return False
    sent_at[key] = now
    sent_at.move_to_end(key)
    if len(sent_at) > _FRIEND_REQUEST_PUSH_MAX_KEYS:
        # 시각 순이라 쿨다운이 지난 기록은 모두 앞쪽에 있다.
        while sent_at:
            oldest_at = next(iter(sent_at.values()))
            expired = now - oldest_at >= FRIEND_REQUEST_PUSH_COOLDOWN_SEC
            if not expired and len(sent_at) <= _FRIEND_REQUEST_PUSH_MAX_KEYS:
                break
            sent_at.popitem(last=False)
    return True


# 아이디 검색(GET /users/search) 속도 제한 (2026-10-27) — 사용자당 10초에 20번.
# 앱은 250ms 디바운스로 타이핑이 멈출 때마다 한 번 묻는다 — 그 정도는 넉넉히 받고, 접두어를
# 바꿔 가며 가입자를 훑는 스크립트만 막는다. 위 알림 쿨다운과 같은 이유로 인메모리다
# (uvicorn 단일 프로세스, 재시작하면 풀린다 — 허용).
USER_SEARCH_RATE_WINDOW_SEC = 10.0
USER_SEARCH_RATE_MAX = 20
# 기록하는 사람 수 상한. 넘치면 가장 오래 검색하지 않은 사람부터 버린다.
_USER_SEARCH_RATE_MAX_KEYS = 10_000

# username → 창 안의 검색 시각(time.monotonic). 검색할 때마다 맨 뒤로 옮겨서
# 순서 = 마지막 검색 순이다 — 앞에서부터 버리면 가장 오래 쉰 사람부터 버려진다.
_user_search_hits: OrderedDict[str, deque[float]] = OrderedDict()


def claim_user_search_slot(username: str) -> int:
    """지금 검색해도 되면 시각을 남기고 0, 넘쳤으면 다시 해도 되는 때까지 남은 초(1 이상).

    막힌 요청은 세지 않는다 — 계속 두드려도 창이 밀리지 않아 10초 안에 풀린다.
    """
    hits = _user_search_hits
    now = time.monotonic()
    cutoff = now - USER_SEARCH_RATE_WINDOW_SEC
    bucket = hits.get(username)
    if bucket is None:
        bucket = deque()
        hits[username] = bucket
    while bucket and bucket[0] <= cutoff:
        bucket.popleft()
    hits.move_to_end(username)
    if len(bucket) >= USER_SEARCH_RATE_MAX:
        return max(1, math.ceil(bucket[0] + USER_SEARCH_RATE_WINDOW_SEC - now))
    bucket.append(now)
    while len(hits) > _USER_SEARCH_RATE_MAX_KEYS:
        hits.popitem(last=False)
    return 0


# 검색어는 핸들 최대 길이(30)까지만 본다 — 그보다 긴 글자는 어떤 핸들과도 안 맞는다.
USER_SEARCH_QUERY_MAX_LEN = 30
# 이보다 짧은 검색어는 **정확히 같은 것만** 찾는다. 한 글자 접두/부분 일치는 사실상
# 가입자 목록 훑기라서다(친구 검색 `/friends?query=` 는 내 친구 안에서만 찾으니 다르다).
USER_SEARCH_PARTIAL_MIN_LEN = 2
USER_SEARCH_LIMIT_MAX = 30
# 접두 단계에서 이만큼 더 받아 와 관계(친구 > 받은 요청 > 보낸 요청 > 없음)로 다시 줄 세운다.
_USER_SEARCH_FETCH_MAX = 60
# 회원가입이 붙여 주는 자동 핸들(`user_` + 영숫자 6자, profile_validation.generate_unique_handle)
# 길이. 자동 핸들은 접두로 안 찾는다 — "user_" 한 번이면 그런 사람 전부가 나온다.
_AUTO_HANDLE_LEN = 11
_LIKE_ESCAPE = "\\"

# 같은 일치 순위 안에서의 관계 순서 — 아는 사람일수록 위.
_RELATION_ORDER = {"friend": 0, "incoming": 1, "requested": 2, "none": 3}


def normalize_user_search_query(raw: str | None) -> str:
    """검색어 정규화 — 앞뒤 공백, 맨 앞 `@` 하나, 대소문자를 떼고 30자로 자른다.

    `@` 는 프로필에 `@user_ab12cd` 로 보이는 걸 그대로 복사해 오는 사람이 많아서다
    (친구 추가 화면의 `normalizeFriendHandleInput` 과 같은 규칙).
    """
    q = (raw or "").strip()
    if q.startswith("@"):
        q = q[1:].strip()
    return q.lower()[:USER_SEARCH_QUERY_MAX_LEN]


def _escape_like(value: str) -> str:
    """LIKE 패턴 안에서 글자 그대로 읽히게 한다 — 이스케이프 문자 자신을 **먼저** 바꾼다.

    `_` 는 핸들에 흔한 글자인데 LIKE 에서는 '아무 한 글자' 라, 안 막으면 `user_` 가
    `userx…` 까지 맞는다.
    """
    return (
        value.replace(_LIKE_ESCAPE, _LIKE_ESCAPE * 2)
        .replace("%", _LIKE_ESCAPE + "%")
        .replace("_", _LIKE_ESCAPE + "_")
    )


class FriendsMixin:
    async def follow(self, user: str, target: str) -> str:
        if user == target:
            return "SELF"
        async with get_db() as db:
            user_row = (
                await db.execute(select(User).where(User.username == user))
            ).scalar_one_or_none()
            target_row = (
                await db.execute(select(User).where(User.username == target))
            ).scalar_one_or_none()
            if not user_row or not target_row:
                return "NOT_REGISTERED"
            # 차단 (2026-10-27) — 어느 쪽이 막았든 "없는 사람" 과 같은 답이다(차단을 드러내지 않는다).
            if await relationships.is_blocked_either(db, user, target):
                return "NOT_REGISTERED"
            existing = (
                await db.execute(
                    select(Follow).where(
                        and_(Follow.follower_username == user, Follow.followee_username == target)
                    )
                )
            ).scalar_one_or_none()
            if existing:
                return "ALREADY"
            db.add(Follow(follower_username=user, followee_username=target))
            await db.commit()
            # 관계가 바뀌었다 — '작성 중' 게이트 기억을 지운다 (2026-10-31 · presence.py).
            self.invalidate_typing_gate(user, target)
            return "FOLLOWED"

    async def unfollow(self, user: str, target: str) -> str:
        async with get_db() as db:
            deleted = (
                await db.execute(
                    delete(Follow)
                    .where(
                        and_(Follow.follower_username == user, Follow.followee_username == target)
                    )
                    .returning(Follow.id)
                )
            ).scalar_one_or_none()
            await db.commit()
            self.invalidate_typing_gate(user, target)
            return "UNFOLLOWED" if deleted else "NOT_FOLLOWING"

    async def list_following(self, user: str) -> list[str]:
        async with get_db() as db:
            rows = await db.execute(
                select(Follow.followee_username).where(Follow.follower_username == user)
            )
            return sorted([row[0] for row in rows.all()])

    async def list_followers(self, user: str) -> list[str]:
        async with get_db() as db:
            rows = await db.execute(
                select(Follow.follower_username).where(Follow.followee_username == user)
            )
            return sorted([row[0] for row in rows.all()])

    async def add_friend_by_username(self, user: str, target: str) -> str:
        """username(@핸들 또는 로그인 ID) 정확 매칭으로 친구 추가 (옛 WS `friend_add_by_username`).

        반환: 성공 시 상대의 username(PK). 실패 시 상태 코드:
          - USER_NOT_FOUND: 입력 비어있거나 매칭되는 사용자 없음 · 어느 쪽이든 차단.
          - CANNOT_ADD_SELF: 자기 자신.
          - ALREADY_FRIENDS: 이미 추가함(내 쪽 행이 있다).

        한 방향만 넣는다 (2026-10-27). 예전에는 양쪽 행을 한꺼번에 넣어 상대 동의 없이 친구가
        됐다 — 비공개 계정의 승인과 친구 전용 기능(비밀 대화 · 모듈 상태 · 단톡 초대)을 우회하는
        통로였다. 옛 클라가 기다리는 `ADDED` 응답은 그대로 준다(라우터).
        """
        target = (target or "").strip()
        if not target:
            return "USER_NOT_FOUND"
        async with get_db() as db:
            # username/handle 둘 다 대소문자 무시 매칭 — 옛 데이터(케이스 보존) 호환.
            lowered = target.lower()
            target_user = (
                await db.execute(
                    select(User).where(
                        or_(
                            func.lower(User.username) == lowered,
                            func.lower(User.handle) == lowered,
                        )
                    )
                )
            ).scalar_one_or_none()
            if not target_user:
                return "USER_NOT_FOUND"
            if target_user.username == user:
                return "CANNOT_ADD_SELF"
            if await relationships.is_blocked_either(db, user, target_user.username):
                return "USER_NOT_FOUND"
            existing = (
                await db.execute(
                    select(Follow).where(
                        and_(
                            Follow.follower_username == user,
                            Follow.followee_username == target_user.username,
                        )
                    )
                )
            ).scalar_one_or_none()
            if existing:
                return "ALREADY_FRIENDS"
            db.add(Follow(follower_username=user, followee_username=target_user.username))
            await db.commit()
            self.invalidate_typing_gate(user, target_user.username)
            return target_user.username

    async def list_friends(self, username: str, query: str | None = None) -> list[dict]:
        query_normalized = query.strip().lower() if query else None
        online_map = await self._online_status_map()
        async with get_db() as db:
            followed_usernames = {
                row[0]
                for row in (
                    await db.execute(
                        select(Follow.followee_username).where(Follow.follower_username == username)
                    )
                ).all()
            }
            if not followed_usernames:
                return []
            follower_usernames = {
                row[0]
                for row in (
                    await db.execute(
                        select(Follow.follower_username).where(Follow.followee_username == username)
                    )
                ).all()
            }
            mutual_usernames = followed_usernames.intersection(follower_usernames)
            if not mutual_usernames:
                return []
            users = (
                (
                    await db.execute(
                        select(User)
                        .where(
                            User.username.in_(mutual_usernames),
                            # 차단하면 Follow 를 양쪽 다 지우므로 원래 안 나온다 — 방어적으로 한 번 더.
                            relationships.not_blocked_with(username, User.username),
                        )
                        .order_by(User.nickname.asc(), User.username.asc())
                    )
                )
                .scalars()
                .all()
            )
            items = []
            for user in users:
                if (
                    query_normalized
                    and query_normalized not in (user.username or "").lower()
                    and query_normalized not in (user.nickname or "").lower()
                    # @핸들(고유번호)로도 찾는다. 부정조건 AND 체인이라 이 줄은
                    # 매칭을 **넓히기만** 한다. `or ""` 는 legacy NULL 행 방어.
                    and query_normalized not in (user.handle or "").lower()
                ):
                    continue
                items.append(
                    serialize_friend_summary(user, is_online=online_map.get(user.username, False))
                )
            return items

    async def search_users(self, username: str, raw_query: str | None, limit: int = 20) -> dict:
        """아이디 검색 — 친구 추가 화면에서 치는 동안 사람 목록을 띄운다 (2026-10-27).

        일치 규칙 (검색어는 `normalize_user_search_query` 를 거친다):
          - 정확히 같음: @핸들 · 내부 아이디(username) · 닉네임. 한 글자도 된다.
          - 두 글자부터: @핸들 접두, 닉네임 접두 · 부분 일치.
          - 자동 핸들(`user_` + 6자)은 정확히 같을 때만 — 접두로 열면 "user_" 한 번에
            자동 핸들 가입자가 전부 나온다.
          - 아이디는 접두로 안 찾는다. 화면에 안 보이는 내부 식별자다.
          - 닉네임이 아이디와 같은 사람은 닉네임으로 안 찾는다 — 가입 때 닉네임을 안 넣으면
            서버가 아이디를 넣어 둬서, 그 닉네임은 사실상 내부 아이디다.
          - 나 자신은 뺀다.
          - 나와 차단 관계(어느 쪽이든)인 사람은 뺀다 (2026-10-27). 막힌 사람에게 차단한
            사람이 "없는 사람" 처럼 보여야 해서다.

        `relation` 은 옛 앱이 아는 네 값 그대로이고, 한 방향 추가 · 비공개를 구분하는 값은
        `follow_relation` · `is_private` 에 따로 싣는다 (2026-10-27).

        순서: 정확한 핸들·아이디 → 핸들 접두 → 정확한 닉네임 → 닉네임 접두 → 닉네임 부분.
        같은 순위 안에서는 짧은 핸들 → 핸들 순이고, 그다음 관계(친구 > 받은 요청 > 보낸 요청
        > 없음)로 다시 줄 세운다. 친구 검색(`/friends?query=`)은 이름을 먼저 보지만 여기서는
        핸들이 먼저다 — 사람이 남에게 알려 주는 값이 @핸들이라서다.

        페이지는 없다 — `limit` 개까지만 주고, 더 있으면 `truncated` 로 알려 더 쳐 보게 한다.
        """
        q = normalize_user_search_query(raw_query)
        if not q:
            return {"items": [], "truncated": False}
        limit = max(1, min(int(limit), USER_SEARCH_LIMIT_MAX))

        handle_l = func.lower(User.handle)
        username_l = func.lower(User.username)
        nickname_l = func.lower(User.nickname)
        own_nickname = nickname_l != username_l
        exact_id = or_(handle_l == q, username_l == q)
        exact_nickname = and_(nickname_l == q, own_nickname)
        ranks = [(exact_id, 0), (exact_nickname, 2)]
        matches = [exact_id, exact_nickname]
        if len(q) >= USER_SEARCH_PARTIAL_MIN_LEN:
            # 패턴은 여기서 만들어 **바인딩**한다 — 검색어의 % · _ 는 글자 그대로다.
            escaped = _escape_like(q)
            prefix = f"{escaped}%"
            contains = f"%{escaped}%"
            # 자동 핸들 = `user_` 로 시작하는 11자 중 뒤 6자에 `.` · `_` 가 없는 것. 핸들 글자는
            # [a-z0-9._] 뿐이라 이것이 `^user_[a-z0-9]{6}$` 와 같다. 정규식 대신 LIKE 로 쓰는
            # 이유: sqlite(테스트)와 Postgres(운영) 양쪽에서 같은 SQL 로 돈다.
            tail = func.substr(handle_l, 6)
            auto_handle = and_(
                handle_l.like("user\\_%", escape=_LIKE_ESCAPE),
                func.length(User.handle) == _AUTO_HANDLE_LEN,
                not_(tail.like("%.%", escape=_LIKE_ESCAPE)),
                not_(tail.like("%\\_%", escape=_LIKE_ESCAPE)),
            )
            handle_prefix = and_(handle_l.like(prefix, escape=_LIKE_ESCAPE), not_(auto_handle))
            nickname_prefix = and_(nickname_l.like(prefix, escape=_LIKE_ESCAPE), own_nickname)
            nickname_contains = and_(nickname_l.like(contains, escape=_LIKE_ESCAPE), own_nickname)
            ranks = [(exact_id, 0), (handle_prefix, 1), (exact_nickname, 2), (nickname_prefix, 3)]
            matches += [handle_prefix, nickname_prefix, nickname_contains]
        match_rank = case(*ranks, else_=4).label("match_rank")

        online_map = await self._online_status_map()
        async with get_db() as db:
            rows = (
                await db.execute(
                    select(User, match_rank)
                    .where(
                        User.username != username,
                        or_(*matches),
                        relationships.not_blocked_with(username, User.username),
                    )
                    .order_by(
                        match_rank,
                        # 핸들 없는 legacy 행은 맨 뒤 — NULL 정렬 위치가 sqlite · Postgres 에서
                        # 달라서 길이로 먼저 가른다. 마지막 username 은 같은 값끼리 순서 고정용.
                        func.coalesce(func.length(User.handle), 999),
                        User.handle,
                        User.username,
                    )
                    .limit(min(limit * 2, _USER_SEARCH_FETCH_MAX))
                )
            ).all()
            usernames = [user.username for user, _ in rows]
            # 관계는 Follow 한 번으로 — 내가 건 것 · 나에게 건 것을 같이 받는다.
            follows = (
                (
                    await db.execute(
                        select(Follow.follower_username, Follow.followee_username).where(
                            or_(
                                and_(
                                    Follow.follower_username == username,
                                    Follow.followee_username.in_(usernames),
                                ),
                                and_(
                                    Follow.followee_username == username,
                                    Follow.follower_username.in_(usernames),
                                ),
                            )
                        )
                    )
                ).all()
                if usernames
                else []
            )
            me_private = await relationships.is_private(db, username)
        i_follow = {followee for follower, followee in follows if follower == username}
        follows_me = {follower for follower, followee in follows if followee == username}

        def relation_of(other: str) -> str:
            if other in i_follow and other in follows_me:
                return "friend"
            if other in follows_me:
                return "incoming"
            if other in i_follow:
                return "requested"
            return "none"

        ranked = sorted(
            ((user, int(rank), relation_of(user.username)) for user, rank in rows),
            # sorted 는 안정 정렬이라 같은 (순위, 관계) 안에서는 위 SQL 순서가 그대로 남는다.
            key=lambda item: (item[1], _RELATION_ORDER[item[2]]),
        )
        items = [
            serialize_user_search_result(
                user,
                relation,
                # 접속 상태는 친구에게만 — 모르는 사람의 접속 여부를 알려 주지 않는다.
                is_online=relation == "friend" and online_map.get(user.username, False),
                follow_relation=relationships.relation_kind(
                    i_follow=user.username in i_follow,
                    follows_me=user.username in follows_me,
                    viewer_private=me_private,
                    target_private=bool(user.is_private),
                ),
            )
            for user, _, relation in ranked[:limit]
        ]
        return {"items": items, "truncated": len(rows) > limit}

    async def list_friend_requests(self, username: str) -> list[dict]:
        """나를 추가했는데 내가 되걸지 않은 사람 — 최신 순.

        한 방향 추가 (2026-10-27) 이후에도 목록의 범위는 그대로다(옛 앱은 이걸 "받은 요청" 으로
        보여 주고, 수락 = 맞추가라 뜻이 맞는다). 항목마다 `follow_state` 를 싣는다 — 내가 비공개면
        "pending"(내 승인 대기), 공개면 "following"(이미 나를 추가한 사람). 새 앱은 pending 만
        요청 창으로 띄운다. 나와 차단 관계인 사람은 뺀다.

        되걸었는지는 NOT EXISTS 한 번으로 거른다 — 예전에는 사람마다 쿼리를 하나씩 더 했다(N+1).
        공개 계정은 승인 없이 추가되니 이 목록이 길어진다.
        """
        mine = aliased(Follow)
        reciprocal = exists().where(
            mine.follower_username == username,
            mine.followee_username == Follow.follower_username,
        )
        async with get_db() as db:
            followers = (
                await db.execute(
                    select(User, Follow.created_at)
                    .join(Follow, Follow.follower_username == User.username)
                    .where(
                        Follow.followee_username == username,
                        not_(reciprocal),
                        relationships.not_blocked_with(username, User.username),
                    )
                    .order_by(Follow.created_at.desc())
                )
            ).all()
            follow_state = relationships.edge_state(
                followee_private=await relationships.is_private(db, username), mutual=False
            )
            return [
                {
                    **serialize_friend_request(
                        user,
                        request_id=build_follow_request_id(user.username, username),
                        status="pending",
                        created_at=created_at.isoformat() if created_at else None,
                        follow_state=follow_state,
                    ),
                    # 앱의 Contact Request 모달 카드 셋째 줄(상태메시지)이다.
                    "bio": user.bio,
                }
                for user, created_at in followers
            ]

    async def list_sent_friend_requests(self, username: str) -> list[dict]:
        """내가 보낸 뒤 아직 수락되지 않은 친구 요청.

        `list_friend_requests` 의 **정확한 거울상**이다 — 그쪽은 나를 향한 Follow 중
        내가 되걸지 않은 것, 이쪽은 내가 건 Follow 중 상대가 되걸지 않은 것. 수락되면
        Follow 가 양방향이 되므로 이 목록에서 저절로 빠지고 친구 목록으로 옮겨간다.

        왜 필요했나 (2026-08-18): 요청을 보내고 나면 앱 어디에도 흔적이 없었다.
        데이터는 처음부터 있었고(Follow 행) 받은 쪽만 조회 경로가 있었다.

        직렬화 대상은 **상대**(target_user)다 — 받은 요청이 보낸 사람을 싣는 것과
        같은 규칙이고, 그래야 "내가 누구에게 보냈나" 가 읽힌다. request_id 도 같은
        방향(follow-{나}-{상대})이라 `create_friend_request` 응답과 일치한다.

        항목마다 `follow_state` (2026-10-27) — 상대가 비공개면 "pending"(승인 대기), 공개면
        "following"(이미 추가됨). 나와 차단 관계인 사람은 뺀다. 되걸었는지는 받은 요청과 같은
        NOT EXISTS 한 번으로 거른다.
        """
        theirs = aliased(Follow)
        reciprocal = exists().where(
            theirs.follower_username == Follow.followee_username,
            theirs.followee_username == username,
        )
        async with get_db() as db:
            targets = (
                await db.execute(
                    select(User, Follow.created_at)
                    .join(Follow, Follow.followee_username == User.username)
                    .where(
                        Follow.follower_username == username,
                        not_(reciprocal),
                        relationships.not_blocked_with(username, User.username),
                    )
                    .order_by(Follow.created_at.desc())
                )
            ).all()
            return [
                serialize_friend_request(
                    user,
                    request_id=build_follow_request_id(username, user.username),
                    status="pending",
                    created_at=created_at.isoformat() if created_at else None,
                    follow_state=relationships.edge_state(
                        followee_private=bool(user.is_private), mutual=False
                    ),
                )
                for user, created_at in targets
            ]

    async def send_friend_event(
        self, to: str, actor: str, event: dict, *, alert: bool = False
    ) -> None:
        """친구 관계가 바뀌었다 — `to` 의 휴대폰과 PC 에 알리고, `actor` 의 PC 도 목록을 다시 읽게 한다.

        PC 는 `/ws` 에 붙지 않는다. `alert` 는 PC 가 알림을 띄울 일인가(휴대폰은 FCM 이 따로 간다).
        """
        # 함수 안에서 — 라우터가 이 서비스를 되부르는 순환 import 를 피한다.
        from binu_server.api.routers.normal_device_mailbox import push_to_user_devices

        await self.send_user(to, event)
        await push_to_user_devices({to}, {**event, "alert": alert}, pcs_only=True)
        await push_to_user_devices({actor}, {"type": "friend.changed"}, pcs_only=True)

    async def send_friend_removed(self, to: str, username: str) -> None:
        """`to` 의 친구 목록에서 `username` 이 바로 빠지게 한다(삭제 · 차단 · 탈퇴)."""
        await self.send_friend_event(
            to,
            username,
            {
                "type": "friend.removed",
                "ts": now_utc().isoformat(),
                "payload": {"username": username},
            },
        )

    async def remove_friend(self, username: str, friend_id: str) -> dict:
        """친구 삭제 — **양방향** Follow 를 함께 지운다.

        ⚠️ 한쪽만 지우면 안 된다. 친구 목록은 상호 Follow 로 만들어지므로 내 쪽만
        지워도 서로의 목록에서는 사라진다. 그런데 상대의 Follow 행이 남아 있으면
        그 사람이 곧바로 **내 "받은 요청" 목록에 다시 뜬다**(나를 팔로우하는데 내가
        되걸지 않은 상태 = 받은 요청의 정의). 삭제한 사람이 요청으로 되살아나는 건
        사용자가 한 행동과 정반대다.

        기존 `unfollow` 는 한 방향만 지운다. 그건 "팔로우 취소" 의미라 그대로 두고,
        친구 삭제는 별도 동작으로 만든다.

        멱등하다 — 이미 친구가 아니어도 200 이다. 삭제는 "없는 상태로 만드는 것"
        이고, 재시도가 에러를 뱉으면 클라가 실패로 오인한다.
        """
        if not friend_id or friend_id == username:
            raise HTTPException(status_code=400, detail="invalid friend_id")
        async with get_db() as db:
            await db.execute(
                delete(Follow).where(
                    or_(
                        and_(
                            Follow.follower_username == username,
                            Follow.followee_username == friend_id,
                        ),
                        and_(
                            Follow.follower_username == friend_id,
                            Follow.followee_username == username,
                        ),
                    )
                )
            )
            await db.commit()
        self.invalidate_typing_gate(username, friend_id)
        # 상대 화면에서도 즉시 사라지게 알린다. 앱은 이미 이 이벤트를 구독하고 있다
        # (`FRIEND_REALTIME_EVENT_TYPES` 의 `friend.removed`).
        await self.send_friend_removed(friend_id, username)
        return {"status": "ok"}

    async def get_friend_profile(self, username: str, friend_id: str) -> dict:
        """username PK 로 먼저 찾고, 없으면 대소문자 무시 handle 로 찾는다.

        앱의 ``@`` 표시는 장식이라 서버에서도 떼고 찾는다. 친구 추가 화면이 입력한
        @핸들로 상대 미리보기를 이 경로에서 받는다(옛 서버는 404 — 앱이 그대로 견딘다).

        한 방향 추가 · 비공개 · 차단 (2026-10-27):
          - 상대가 나를 차단했으면 404 — 없는 사람과 똑같이 보인다.
          - 접속 상태 · 모듈 상태는 **친구(서로 추가)** 에게만. 예전에는 접속 상태는 아무에게나,
            모듈 상태는 내가 추가만 해도(승인 전 요청자까지) 보였다. 내 프로필은 그대로 보인다.
          - 관계 칸을 더 싣는다 — `is_private` · `follow_relation`(내가 막았으면 "blocked") ·
            `i_follow` · `follows_me` · `blocked_by_me` · `can_message`.
        """
        online_map = await self._online_status_map()
        async with get_db() as db:
            user = (
                await db.execute(select(User).where(User.username == friend_id))
            ).scalar_one_or_none()
            if user is None:
                handle = friend_id.strip().lstrip("@").lower()
                user = (
                    (
                        await db.execute(select(User).where(func.lower(User.handle) == handle))
                    ).scalar_one_or_none()
                    if handle
                    else None
                )
            if not user:
                raise HTTPException(status_code=404, detail="Friend not found")
            rel = await relationships.load_relation(db, username, user.username)
            if rel.blocked_me:
                raise HTTPException(status_code=404, detail="Friend not found")
            # 접속 · 모듈 상태는 **친구에게만** 보여 준다 — 비밀 대화 상대가 될 수 있는 사람만
            # 알아야 하는 정보다. 친구가 아니면 접속은 False, 모듈은 None("모름") 이다.
            visible = rel.mutual or user.username == username
            module_state = await self.module_state_of(user.username) if visible else None
            return serialize_friend_profile(
                user,
                is_online=visible and online_map.get(user.username, False),
                module_state=module_state,
                follow_relation=rel.follow_relation,
                i_follow=rel.i_follow,
                follows_me=rel.follows_me,
                blocked_by_me=rel.blocked_by_me,
                can_message=rel.can_message,
            )

    async def create_friend_request(
        self, username: str, payload: AddFriendRequestPayload, *, push: bool = True
    ) -> dict:
        """추가 · 친구 요청. `push=False` 면 받는 사람에게 FCM 알림을 보내지 않는다 — 연락처 자동 추가
        (2026-10-30 · `sync_contacts`)가 쓴다. WS 이벤트(앱 안 요청 목록 갱신)는 그대로 보낸다."""
        target_input = payload.target_username.strip()
        if not target_input:
            raise HTTPException(status_code=400, detail="target_username is required")
        async with get_db() as db:
            # username PK 또는 handle 매칭 — 둘 다 대소문자 무시.
            lowered_input = target_input.lower()
            target_user = (
                await db.execute(
                    select(User).where(
                        or_(
                            func.lower(User.username) == lowered_input,
                            func.lower(User.handle) == lowered_input,
                        )
                    )
                )
            ).scalar_one_or_none()
        if not target_user:
            raise HTTPException(status_code=404, detail="Target user not found")
        return await self._add_follow(username, target_user, push=push)

    async def _add_follow(self, username: str, target_user: User, *, push: bool) -> dict:
        """찾은 사람(`target_user`)을 추가한다 — `create_friend_request` 의 본체 (2026-10-31 분리).

        연락처 자동 추가(`sync_contacts`)는 번호로 찾은 User 행을 바로 넘긴다. 예전처럼 username 을
        `create_friend_request` 에 넘기면 "username 또는 handle" 로 다시 찾는데, 누군가의 handle 이 이
        사람의 username 과 같으면 두 행이 걸려 MultipleResultsFound(500)로 맞추기 전체가 죽었다.
        """
        target_username = target_user.username
        if target_username == username:
            raise HTTPException(status_code=400, detail="Cannot add yourself")
        async with get_db() as db:
            # 차단 (2026-10-27) — 상대가 나를 막았으면 없는 사람과 똑같이 404, 내가 막은
            # 사람이면 409 로 "먼저 차단을 풀라" 를 알린다.
            if await relationships.blocked_by(db, target_username, username):
                raise HTTPException(status_code=404, detail="Target user not found")
            if await relationships.blocked_by(db, username, target_username):
                raise HTTPException(status_code=409, detail="blocked")
            existing = (
                await db.execute(
                    select(Follow).where(
                        and_(
                            Follow.follower_username == username,
                            Follow.followee_username == target_username,
                        )
                    )
                )
            ).scalar_one_or_none()
            # 상대가 먼저 보낸 요청이 있으면 이번 요청으로 친구가 확정된다 — 새 요청이 아니다.
            confirms_friendship = await relationships.follows(db, target_username, username)
            # 이 추가의 결과 (2026-10-27) — 서로 추가가 됐으면 "friend", 비공개 계정이면 승인
            # 대기 "pending", 공개 계정이면 바로 추가된 "following". `status` 는 옛 앱 그대로다.
            follow_state = (
                relationships.FOLLOW_STATE_FRIEND
                if confirms_friendship
                else relationships.edge_state(
                    followee_private=bool(target_user.is_private), mutual=False
                )
            )
            if existing:
                return serialize_friend_request(
                    target_user,
                    request_id=build_follow_request_id(username, target_username),
                    status="already",
                    created_at=existing.created_at.isoformat() if existing.created_at else None,
                    follow_state=follow_state,
                )
            follow = Follow(
                follower_username=username, followee_username=target_username, created_at=now_utc()
            )
            db.add(follow)
            try:
                await db.commit()
            except IntegrityError:
                # 같은 추가가 거의 동시에 두 번 들어왔다(2026-10-31 · 설정의 연락처 스위치와 앱이 앞으로
                # 나올 때의 맞추기가 겹친 경우 등). 위의 "이미 있나" 확인과 INSERT 사이에 다른 쪽이 먼저
                # 넣었고, 유니크 인덱스(idx_follow_unique)가 막았다 — 500 대신 "이미 추가함" 으로 답한다.
                await db.rollback()
                existing = (
                    await db.execute(
                        select(Follow).where(
                            and_(
                                Follow.follower_username == username,
                                Follow.followee_username == target_username,
                            )
                        )
                    )
                ).scalar_one_or_none()
                if existing is None:
                    # 유니크 충돌이 아니었다(그 사이 상대 계정이 사라진 FK 위반 등) — 없는 사람으로.
                    raise HTTPException(status_code=404, detail="Target user not found") from None
                return serialize_friend_request(
                    target_user,
                    request_id=build_follow_request_id(username, target_username),
                    status="already",
                    created_at=existing.created_at.isoformat() if existing.created_at else None,
                    follow_state=follow_state,
                )
            # 관계가 바뀌었다 — '작성 중' 게이트 기억을 지운다 (2026-10-31 · presence.py). 커밋 바로 뒤에서
            # 지운다 — 아래 이름 조회 · 이벤트가 실패해도 지워지게.
            self.invalidate_typing_gate(username, target_username)
            created_at = follow.created_at.isoformat() if follow.created_at else None
        request_id = build_follow_request_id(username, target_username)
        nickname = await self._get_nickname(username)
        await self.send_friend_event(
            target_username,
            username,
            {
                "type": "friend.request.created",
                "ts": now_utc().isoformat(),
                "payload": {
                    "request_id": request_id,
                    "from_user_id": username,
                    "username": username,
                    "handle": await self._get_handle(username),
                    "nickname": nickname,
                    # 새 칸 (2026-10-27) — 옛 앱은 모르는 칸을 버리고 목록만 새로 받는다.
                    "follow_state": follow_state,
                },
            },
            # 연락처로 자동 추가된 것은 알리지 않는다(`push=False`).
            alert=push,
        )
        if (
            push
            and not confirms_friendship
            and _claim_friend_request_push(username, target_username)
        ):
            # 받는 사람에게 FCM 알림도 띄운다 (2026-10-23) — WS 이벤트는 앱이 살아 있을 때만
            # 닿는다. QR · 아이디 어느 쪽으로 보낸 요청이든 이 경로다. 응답은 기다리게 하지
            # 않는다(실패는 push_friend_request 가 삼킨다). 같은 요청을 다시 보낸 경우(already)와
            # 상대 요청을 받아 친구가 확정된 경우는 새 요청이 아니라 알리지 않는다.
            # 같은 사람에게는 FRIEND_REQUEST_PUSH_COOLDOWN_SEC 에 한 번만 (2026-10-24) — 요청 ·
            # 삭제를 되풀이해 알림 폭탄을 보내지 못하게. 요청 · WS 이벤트는 위에서 그대로 나갔다.
            # 공개 계정에 바로 추가된 경우는 "회원님을 추가했어요" 문구로 (2026-10-27) — 타입은
            # 그대로 friend_request 라 옛 앱도 받은 요청 화면을 연다.
            asyncio.create_task(
                self.push_friend_request(
                    target_username,
                    requester_label=nickname,
                    request_id=request_id,
                    follow_state=follow_state,
                )
            )
        return serialize_friend_request(
            target_user,
            request_id=request_id,
            status="pending",
            created_at=created_at,
            follow_state=follow_state,
        )

    async def sync_contacts(self, username: str, phones: list[str]) -> dict:
        """연락처로 친구 자동 추가 (2026-10-30 · `POST /friends/contacts/sync`).

        앱이 기기 연락처의 휴대폰 번호를 보내면 가입한 사람을 찾아 **알림 없이** 추가한다 — 공개
        계정은 바로 추가, 비공개 계정은 승인 대기 요청(카톡처럼 상대에게 알리지 않는다 · 사용자 결정).
        직접 누르는 추가와 같은 본체(`_add_follow`)라 차단 · 이미 추가함 · 맞추가 규칙이 같다.

        - 번호는 저장하지도 로그에 남기지도 않는다 — 찾는 데만 쓴다.
        - 남의 번호를 대량으로 넣어 가입자를 캐내지 못하게 하루 한도를 둔다
          (`CONTACT_SYNC_MAX_CALLS_PER_DAY` · `CONTACT_SYNC_MAX_NUMBERS_PER_DAY`). 부름 횟수를
          넘었거나 번호 한도가 다 찼으면 429. 번호 한도가 조금 남았으면 보낸 순서대로 남은 만큼만
          확인하고 `truncated: true` 를 싣는다(2026-10-31 · 앱은 나머지를 다음 날 보낸다).
        - 나 자신 · 한국 휴대폰도 해외 휴대폰(E.164)도 아닌 값은 버린다.
        - 한 번 맞춘 사람은 다시 추가하지 않는다(`ContactAutoAddSeen` · 2026-10-31) — 내가 지웠거나
          상대가 거절해도 다음 날 되살아나지 않게. 그런 사람은 `already` 로 센다.
        - `matched` = `added` 수 + `already` (2026-10-31). 차단 관계로 건너뛴 사람은 어디에도 세지
          않는다 — 예전엔 matched 에 들어가 "가입했고 나를 막았다" 가 드러났다(다른 API 는 막은 사람을
          없는 사람처럼 보인다).
        """
        # 보낸 순서를 지킨다 — 한도가 모자라 잘라야 할 때 앞에서부터 확인한다.
        # 한국 휴대폰(010…)과 해외 휴대폰(E.164 · +14155552671 · 2026-12-22)을 받는다.
        normalized = [
            p for p in dict.fromkeys(normalize_contact_phone(p) for p in phones) if p is not None
        ]
        granted = contact_sync_budget.take(username, len(normalized))
        if granted is None:
            raise HTTPException(status_code=429, detail="too many contact syncs today")
        truncated = granted < len(normalized)
        checked = normalized[:granted]
        if not checked:
            return {"matched": 0, "added": [], "already": 0, "truncated": truncated}
        try:
            users, seen, blocked = await self._contact_targets(username, checked)
        except SQLAlchemyError as exc:
            # DB 오류 문구(str(exc))에는 바인딩된 값이 실린다 — 번호 최대 100개가 그대로 서버 로그에
            # 남았다(2026-10-31 · 통합 점검). 오류 종류만 남기고 503 으로 답한다(앱은 실패로 보고 늦춰
            # 다시 한다). exc_info 를 붙이지 않는다 — 추적 정보에도 같은 문구가 실린다.
            logger.warning(
                "contacts sync lookup failed user=%s error=%s", username, type(exc).__name__
            )
            raise HTTPException(status_code=503, detail="contact sync unavailable") from None
        added: list[dict] = []
        already = len(seen)
        remember: list[str] = []
        for user in users:
            target = user.username
            if target in seen or target in blocked:
                continue
            try:
                result = await self._add_follow(username, user, push=False)
            except HTTPException:
                # 그 사이 생긴 차단(404 · 409) 등 — 조용히 건너뛴다(기록하지 않는다).
                continue
            except Exception:
                # 한 사람 때문에 맞추기 전체가 500 이 되면 앱이 앞으로 나올 때마다 다시 보낸다 —
                # 그 사람만 건너뛴다. 번호는 로그에 남기지 않는다.
                logger.warning(
                    "contacts sync add failed user=%s target=%s", username, target, exc_info=True
                )
                continue
            remember.append(target)
            if result.get("status") == "already":
                already += 1
                continue
            added.append(
                {
                    "username": result.get("username"),
                    "nickname": result.get("nickname"),
                    "follow_state": result.get("follow_state"),
                }
            )
        await self._remember_contact_targets(username, remember)
        logger.info(
            "contacts sync user=%s numbers=%d checked=%d added=%d already=%d truncated=%s",
            username,
            len(normalized),
            len(checked),
            len(added),
            already,
            truncated,
        )
        return {
            "matched": len(added) + already,
            "added": added,
            "already": already,
            "truncated": truncated,
        }

    async def _contact_targets(
        self, username: str, checked: list[str]
    ) -> tuple[list[User], set[str], set[str]]:
        """연락처 번호(`checked`)로 찾은 가입자 · 이미 맞춘 사람 · 차단 관계인 사람 (2026-10-31 분리).

        DB 오류는 부르는 쪽(`sync_contacts`)이 번호 없이 기록한다.
        """
        async with get_db() as db:
            # User 행을 통째로 받아 둔다 — 추가할 때 username 으로 다시 찾지 않는다(`_add_follow` 주석).
            users = (
                (
                    await db.execute(
                        select(User).where(and_(User.phone.in_(checked), User.username != username))
                    )
                )
                .scalars()
                .all()
            )
            names = [user.username for user in users]
            seen = (
                set(
                    (
                        await db.execute(
                            select(ContactAutoAddSeen.target).where(
                                and_(
                                    ContactAutoAddSeen.username == username,
                                    ContactAutoAddSeen.target.in_(names),
                                )
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                if names
                else set()
            )
            # 이미 맞춘 사람은 지금 차단 관계여도 already 로 센다 — 빼면 어제보다 수가 줄어 차단이 드러난다.
            blocked = await relationships.blocked_among(db, username, set(names) - seen)
        return list(users), seen, blocked

    async def _remember_contact_targets(self, username: str, targets: list[str]) -> None:
        """연락처 맞추기가 추가한(또는 이미 추가돼 있던) 사람을 적는다 (2026-10-31 · `ContactAutoAddSeen`).

        같은 사람의 맞추기가 동시에 돌아(기기 두 대 등) 먼저 적혔으면 유니크 충돌이 난다 — 그때는 이미
        적힌 것을 빼고 한 번 더 적는다. 그래도 실패하면 버린다(다음 맞추기가 다시 적는다).
        """
        if not targets:
            return
        for _attempt in range(2):
            async with get_db() as db:
                existing = set(
                    (
                        await db.execute(
                            select(ContactAutoAddSeen.target).where(
                                and_(
                                    ContactAutoAddSeen.username == username,
                                    ContactAutoAddSeen.target.in_(targets),
                                )
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                fresh = [t for t in dict.fromkeys(targets) if t not in existing]
                if not fresh:
                    return
                for target in fresh:
                    db.add(ContactAutoAddSeen(username=username, target=target))
                try:
                    await db.commit()
                    return
                except IntegrityError:
                    await db.rollback()
        logger.warning("contacts sync could not record seen targets user=%s", username)

    async def accept_friend_request(self, username: str, request_id: str) -> dict:
        requester_username, target_username = parse_follow_request_id(request_id)
        if target_username != username:
            raise HTTPException(status_code=403, detail="Request does not belong to current user")
        async with get_db() as db:
            requester = (
                await db.execute(select(User).where(User.username == requester_username))
            ).scalar_one_or_none()
            if not requester:
                raise HTTPException(status_code=404, detail="Requester not found")
            # 차단한 쌍에는 요청이 없다 (차단이 Follow 를 지운다) — 남아 있어도 없는 것으로 본다.
            if await relationships.is_blocked_either(db, username, requester_username):
                raise HTTPException(status_code=404, detail="Friend request not found")
            incoming = (
                await db.execute(
                    select(Follow).where(
                        and_(
                            Follow.follower_username == requester_username,
                            Follow.followee_username == username,
                        )
                    )
                )
            ).scalar_one_or_none()
            reciprocal = (
                await db.execute(
                    select(Follow).where(
                        and_(
                            Follow.follower_username == username,
                            Follow.followee_username == requester_username,
                        )
                    )
                )
            ).scalar_one_or_none()
            if not incoming:
                if reciprocal:
                    created_at = (
                        reciprocal.created_at.isoformat() if reciprocal.created_at else None
                    )
                    return serialize_friend_request(
                        requester,
                        request_id=request_id,
                        status="accepted",
                        created_at=created_at,
                        follow_state=relationships.FOLLOW_STATE_FRIEND,
                    )
                raise HTTPException(status_code=404, detail="Friend request not found")
            if not reciprocal:
                reciprocal = Follow(
                    follower_username=username,
                    followee_username=requester_username,
                    created_at=now_utc(),
                )
                db.add(reciprocal)
            await db.commit()
            created_at = incoming.created_at.isoformat() if incoming.created_at else None
        # 친구가 됐다 — '작성 중' 게이트 기억을 지운다 (2026-10-31 · presence.py).
        self.invalidate_typing_gate(username, requester_username)
        await self.send_friend_event(
            requester_username,
            username,
            {
                "type": "friend.request.accepted",
                "ts": now_utc().isoformat(),
                "payload": {
                    "request_id": request_id,
                    "from_user_id": username,
                    "username": username,
                    "handle": await self._get_handle(username),
                    "nickname": await self._get_nickname(username),
                },
            },
            alert=True,
        )
        return serialize_friend_request(
            requester,
            request_id=request_id,
            status="accepted",
            created_at=created_at,
            follow_state=relationships.FOLLOW_STATE_FRIEND,
        )

    async def reject_friend_request(self, username: str, request_id: str) -> dict:
        requester_username, target_username = parse_follow_request_id(request_id)
        if target_username != username:
            raise HTTPException(status_code=403, detail="Request does not belong to current user")
        async with get_db() as db:
            requester = (
                await db.execute(select(User).where(User.username == requester_username))
            ).scalar_one_or_none()
            if not requester:
                raise HTTPException(status_code=404, detail="Requester not found")
            incoming = (
                await db.execute(
                    select(Follow).where(
                        and_(
                            Follow.follower_username == requester_username,
                            Follow.followee_username == username,
                        )
                    )
                )
            ).scalar_one_or_none()
            if not incoming:
                raise HTTPException(status_code=404, detail="Friend request not found")
            reciprocal = (
                await db.execute(
                    select(Follow).where(
                        and_(
                            Follow.follower_username == username,
                            Follow.followee_username == requester_username,
                        )
                    )
                )
            ).scalar_one_or_none()
            if reciprocal:
                raise HTTPException(
                    status_code=409,
                    detail="Accepted friendship cannot be rejected through request lifecycle",
                )
            created_at = incoming.created_at.isoformat() if incoming.created_at else None
            await db.delete(incoming)
            await db.commit()
        self.invalidate_typing_gate(username, requester_username)
        # 요청자에게 거절을 알린다 — 앱은 이 이벤트로 '보낸 요청' 을 바로 다시 받는다
        # (develop 에서 들어온 일반 이벤트라 교환 코드와 함께 빼지 않는다. 교환 칸은 없음).
        # 커밋 뒤 최선 노력이다: 전송이 실패해도 이미 지운 요청을 API 실패로 뒤집지 않는다.
        # 옛 앱은 모르는 타입을 무시하고, 지금 앱은 목록 새로고침 신호로만 쓴다.
        try:
            await self.send_friend_event(
                requester_username,
                username,
                {
                    "type": "friend.request.rejected",
                    "ts": now_utc().isoformat(),
                    "payload": {
                        "request_id": request_id,
                        "from_user_id": username,
                        "username": username,
                        "handle": await self._get_handle(username),
                        "nickname": await self._get_nickname(username),
                    },
                },
            )
        except Exception:  # noqa: BLE001 — 실시간 알림은 최선 노력이다(앱은 조회로 복구).
            pass
        return serialize_friend_request(
            requester, request_id=request_id, status="rejected", created_at=created_at
        )

    # ------------------------------------------------------------------ #
    # 한 방향 추가 취소 · 차단 (2026-10-27)
    #
    # 경로는 /friends/ 밖에 둔다(/follows/{u} · /blocks). 이 서버와 옛 서버 모두 GET · DELETE
    # /friends/<x> 를 프로필 조회 · 친구 삭제로 받는데, "blocks" · "follows" 는 쓸 수 있는
    # 아이디다(`/users/search` 와 같은 이유).
    # ------------------------------------------------------------------ #

    async def remove_follow(self, username: str, target: str) -> dict:
        """추가 취소 · 보낸 요청 취소 (DELETE /follows/{username}) — **내 쪽 행만** 지운다.

        `remove_friend`(양방향)와 다르다. 상대가 나를 추가한 행은 남으므로, 친구였다면 상대는
        나를 계속 추가해 둔 채(내 쪽에서는 "나를 추가한 사람")가 된다. 멱등 — 행이 없어도 200.
        상대 목록이 바로 바뀌게 `friend.removed` 를 보낸다(옛 앱도 이미 새로고침 신호로 쓴다).
        """
        target = (target or "").strip()
        if not target or target == username:
            raise HTTPException(status_code=400, detail="invalid username")
        async with get_db() as db:
            await db.execute(
                delete(Follow).where(
                    Follow.follower_username == username,
                    Follow.followee_username == target,
                )
            )
            await db.commit()
        self.invalidate_typing_gate(username, target)
        await self.send_friend_removed(target, username)
        return {"status": "unfollowed"}

    async def block_user(self, username: str, payload: BlockUserPayload) -> dict:
        """차단 (POST /blocks) — 차단 행을 넣고 두 사람 사이 Follow 를 **양쪽 다** 지운다.

        한 트랜잭션이다 — 차단은 됐는데 친구가 남는 중간 상태가 없다. 풀어도 친구는 되살리지
        않는다. 멱등 — 이미 막았어도 200 이다. 상대 목록에서 내가 바로 빠지게 `friend.removed`
        를 보낸다(친구 삭제와 같은 신호라 차단 사실은 드러나지 않는다).
        """
        target_input = (payload.target_username or "").strip()
        if not target_input:
            raise HTTPException(status_code=400, detail="target_username is required")
        async with get_db() as db:
            # username PK 먼저, 없으면 대소문자 무시 @핸들 — 프로필 조회와 같은 순서.
            target_user = (
                await db.execute(select(User).where(User.username == target_input))
            ).scalar_one_or_none()
            handle = target_input.lstrip("@").lower()
            if target_user is None and handle:
                target_user = (
                    await db.execute(select(User).where(func.lower(User.handle) == handle))
                ).scalar_one_or_none()
            if not target_user:
                raise HTTPException(status_code=404, detail="Target user not found")
            target_username = target_user.username
            if target_username == username:
                raise HTTPException(status_code=400, detail="Cannot block yourself")
            # 응답은 커밋 **전에** 만든다 — 아래 동시 중복 차단의 롤백이 target_user 를 만료시키고,
            # 세션이 닫힌 뒤 읽으면 DetachedInstanceError(500)다. 차단은 이미 된 상태다.
            # 상대가 이미 나를 막았으면 닉네임 · 프로필 사진을 비운다 (2026-10-29).
            brief = serialize_blocked_user(
                target_user,
                blocked_me=await relationships.blocked_by(db, target_username, username),
            )
            brief.pop("blocked_at")
            if not await relationships.blocked_by(db, username, target_username):
                db.add(
                    UserBlock(
                        blocker_username=username,
                        blocked_username=target_username,
                        created_at=now_utc(),
                    )
                )
            await db.execute(
                delete(Follow).where(
                    or_(
                        and_(
                            Follow.follower_username == username,
                            Follow.followee_username == target_username,
                        ),
                        and_(
                            Follow.follower_username == target_username,
                            Follow.followee_username == username,
                        ),
                    )
                )
            )
            try:
                await db.commit()
            except IntegrityError:
                # 같은 차단이 동시에 두 번 들어왔다 — 먼저 들어간 쪽이 이미 막았다. Follow 삭제는
                # 그쪽 트랜잭션이 했다.
                await db.rollback()
        # 차단한 사람의 '작성 중' 이 기억된 게이트(최대 60초)로 계속 넘어오지 않게 바로 지운다
        # (2026-10-31 · presence.py `invalidate_typing_gate`).
        self.invalidate_typing_gate(username, target_username)
        await self.send_friend_removed(target_username, username)
        return {"status": "blocked", "user": brief}

    async def report_user(self, username: str, payload: ReportUserPayload) -> dict:
        """사용자 신고 (POST /reports · 2026-12-10). 하루 20건까지 — 라임이 제보와 같은 방식으로 센다."""
        if payload.target_username == username:
            raise HTTPException(status_code=400, detail="Cannot report yourself")
        async with get_db() as db:
            # 같은 사람의 동시 요청을 한 줄로 세운다(`services/ai_reports.py`).
            await db.execute(
                select(User.username)
                .where(User.username == username)
                .with_for_update(key_share=True)
            )
            if not await relationships.user_exists(db, payload.target_username):
                raise HTTPException(status_code=404, detail="Target user not found")
            recent = await db.scalar(
                select(func.count())
                .select_from(UserReport)
                .where(
                    UserReport.reporter_username == username,
                    UserReport.created_at > now_utc() - timedelta(days=1),
                )
            )
            if recent >= USER_REPORTS_PER_DAY:
                raise HTTPException(status_code=429, detail="too many reports")
            row = UserReport(reporter_username=username, **payload.model_dump())
            db.add(row)
            await db.commit()
            logger.info("user report stored id=%s reason=%s", row.id, row.reason)
            return {"id": row.id}

    async def unblock_user(self, username: str, target: str) -> dict:
        """차단 해제 (DELETE /blocks/{username}). 멱등. 지운 Follow 는 되살리지 않는다."""
        target = (target or "").strip()
        async with get_db() as db:
            await db.execute(
                delete(UserBlock).where(
                    UserBlock.blocker_username == username,
                    UserBlock.blocked_username == target,
                )
            )
            await db.commit()
        self.invalidate_typing_gate(username, target)
        return {"status": "unblocked"}

    async def list_blocks(self, username: str) -> list[dict]:
        """내가 차단한 사람 (GET /blocks) — 최근에 막은 순.

        그 사람도 나를 막았으면 닉네임 · 프로필 사진을 비운다 (2026-10-29 · `serialize_blocked_user`).
        그 판정은 같은 쿼리에서 한다(줄마다 따로 묻지 않는다).
        """
        reverse = aliased(UserBlock)
        blocked_me = exists().where(
            reverse.blocker_username == User.username,
            reverse.blocked_username == username,
        )
        async with get_db() as db:
            rows = (
                await db.execute(
                    select(User, UserBlock.created_at, blocked_me.label("blocked_me"))
                    .join(UserBlock, UserBlock.blocked_username == User.username)
                    .where(UserBlock.blocker_username == username)
                    .order_by(UserBlock.created_at.desc(), UserBlock.id.desc())
                )
            ).all()
        return [
            serialize_blocked_user(
                user,
                blocked_at=created_at.isoformat() if created_at else None,
                blocked_me=bool(hidden),
            )
            for user, created_at, hidden in rows
        ]
