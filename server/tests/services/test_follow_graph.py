"""한 방향 추가 · 비공개 계정 · 차단 (2026-10-27) — 서비스 계층 규칙.

여기서 고정하는 계약 (`services/relationships.py` 가 단일 출처):
  - Follow 행 A→B = "A 가 B 를 추가했다". 친구 = 양방향. 상태 칸은 없다 — 요청(pending) = B 가
    비공개이고 B→A 가 없는 A→B 행. 수락(기존 accept)은 B→A 를 넣어 친구로 만든다.
  - 요청 생성 응답 · WS 이벤트 · 알림에 `follow_state`, 목록 항목에 `follow_state`.
  - 비공개 전환은 행을 건드리지 않고 뜻만 바꾼다(공개→비공개 = 팔로워가 다시 대기, 반대 = 승인).
  - 프로필 · 검색의 새 칸(`follow_relation` · `is_private` · …), 접속 · 모듈 상태는 친구에게만.
  - 차단: Follow 양쪽 삭제 · 검색 제외 · 프로필 404 · 추가 404/409 · 목록 제외 · 풀어도 복구 없음.
  - 추가 취소(DELETE /follows/{u})는 내 쪽 행만.
  - peer 신호 게이트 — 일반 / 비밀 신호를 나눠 본다. 차단한 쌍은 조용히 버린다(막은 쪽의 비밀 신호만 403).

격리: test_friend_lifecycle.py 와 같은 self-contained 방식 — in-memory sqlite + 세션메이커
몽키패치, FK 켬. WS 전송과 FCM 알림은 기록만 한다.
"""

import asyncio
from collections import OrderedDict
from types import SimpleNamespace

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager
from binu_server.schemas import AddFriendRequestPayload, BlockUserPayload
from binu_server.services import friends as friends_service
from binu_server.services import relationships
from binu_server.services.messaging import is_secret_peer_signal, secret_direct_room_ids_for

JUN = "u_jun"
HANA = "u_hana"
MINA = "u_mina"
SORA = "u_sora"
_GROUP = "g_" + "e" * 64


@pytest_asyncio.fixture
async def env(monkeypatch):
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )

    @event.listens_for(engine.sync_engine, "connect")
    def _enable_fk(dbapi_conn, _record):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA foreign_keys=ON")
        cur.close()

    async with engine.begin() as conn:
        await conn.run_sync(models.Base.metadata.create_all)
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(database, "AsyncSessionLocal", factory)
    monkeypatch.setattr(friends_service, "_friend_request_push_sent_at", OrderedDict())
    monkeypatch.setattr(friends_service, "_user_search_hits", OrderedDict())

    async with factory() as s:
        s.add_all(
            [
                models.User(
                    username=name,
                    password="x",
                    nickname=name.split("_")[-1].capitalize(),
                    handle=name.replace("u_", "") + "_h",
                )
                for name in (JUN, HANA, MINA, SORA)
            ]
        )
        await s.commit()

    manager = ConnectionManager()
    events: list[tuple[str, dict]] = []
    pushes: list[dict] = []

    async def fake_send_user(username, payload):
        events.append((username, payload))

    async def fake_push(recipient_id, *, requester_label, request_id, follow_state="pending"):
        pushes.append({"to": recipient_id, "request_id": request_id, "follow_state": follow_state})
        return 1

    manager.send_user = fake_send_user
    manager.push_friend_request = fake_push
    try:
        yield SimpleNamespace(manager=manager, sessionmaker=factory, events=events, pushes=pushes)
    finally:
        await engine.dispose()


async def _settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


async def _follow(env, follower: str, followee: str) -> None:
    async with env.sessionmaker() as s:
        s.add(models.Follow(follower_username=follower, followee_username=followee))
        await s.commit()


async def _befriend(env, a: str, b: str) -> None:
    await _follow(env, a, b)
    await _follow(env, b, a)


async def _block_row(env, blocker: str, blocked: str) -> None:
    """차단 행만 넣는다(Follow 는 그대로) — 방어적 판정까지 보려고."""
    async with env.sessionmaker() as s:
        s.add(models.UserBlock(blocker_username=blocker, blocked_username=blocked))
        await s.commit()


async def _set_private(env, username: str, value: bool = True) -> None:
    assert await env.manager.change_privacy(username, value) == {"is_private": value}


async def _follows(env) -> set[tuple[str, str]]:
    async with env.sessionmaker() as s:
        rows = await s.execute(
            select(models.Follow.follower_username, models.Follow.followee_username)
        )
        return {(a, b) for a, b in rows.all()}


def _events_of(env, type_: str) -> list[tuple[str, dict]]:
    return [(user, payload) for user, payload in env.events if payload.get("type") == type_]


async def _add(env, me: str, target: str) -> dict:
    return await env.manager.create_friend_request(
        me, AddFriendRequestPayload(target_username=target)
    )


# --------------------------------------------------------------------------- #
# 순수 규칙
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    ("i_follow", "follows_me", "viewer_private", "target_private", "blocked", "expected"),
    [
        (True, True, False, False, False, "friend"),
        (True, True, True, True, False, "friend"),
        (True, False, False, True, False, "requested"),
        (True, False, True, False, False, "following"),
        (False, True, True, False, False, "incoming"),
        (False, True, False, True, False, "follower"),
        (False, False, True, True, False, "none"),
        (True, True, False, False, True, "blocked"),
    ],
)
def test_relation_kind_table(
    i_follow, follows_me, viewer_private, target_private, blocked, expected
):
    assert (
        relationships.relation_kind(
            i_follow=i_follow,
            follows_me=follows_me,
            viewer_private=viewer_private,
            target_private=target_private,
            blocked_by_me=blocked,
        )
        == expected
    )


def test_edge_state_is_pending_only_into_a_private_account_without_the_reverse_row():
    assert relationships.edge_state(followee_private=True, mutual=False) == "pending"
    assert relationships.edge_state(followee_private=True, mutual=True) == "following"
    assert relationships.edge_state(followee_private=False, mutual=False) == "following"


@pytest.mark.parametrize(
    ("signal_type", "local_message_id", "payload", "secret"),
    [
        ("secret_conversation_started", "u_hana", None, True),
        ("room_blast", "x", None, True),
        ("room_active", "x", {}, True),
        ("secret_media_save_request", "x", None, True),
        ("secret_media_save_response", "x", None, True),
        ("read_cursor", "u_hana", {"up_to_ts": 1}, False),
        ("read_cursor", "x", {"room_id": "sd_" + "a" * 64}, True),
        ("edit", "sd_" + "b" * 64, None, True),
        ("delete", "m1", {"room_id": "g_" + "a" * 64}, False),
        ("reaction", "m1", {"room_id": "sd_short"}, False),
    ],
)
def test_secret_peer_signal_classification(signal_type, local_message_id, payload, secret):
    assert is_secret_peer_signal(signal_type, local_message_id, payload) is secret


# --------------------------------------------------------------------------- #
# can_send_normal · can_use_secret (+ 한 번에 묻는 변형)
# --------------------------------------------------------------------------- #


async def test_message_rules_for_every_kind_of_pair(env):
    # JUN → HANA 한 방향 · MINA ↔ JUN 친구 · SORA 는 JUN 과 같은 방(그룹) 의 비친구.
    await _follow(env, JUN, HANA)
    await _befriend(env, MINA, JUN)
    async with env.sessionmaker() as s:
        s.add(models.Room(id=_GROUP, name="g", conversation_type="group"))
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id=_GROUP, username=JUN),
                models.RoomMember(room_id=_GROUP, username=SORA),
            ]
        )
        await s.commit()

    async with env.sessionmaker() as db:
        # 모두 공개 — 일반 1:1 은 차단만 아니면 된다(없는 사람도 예전처럼 통과).
        assert await relationships.can_send_normal(db, HANA, JUN)
        assert await relationships.can_send_normal(db, JUN, HANA)
        assert await relationships.can_send_normal(db, SORA, HANA)
        assert await relationships.can_send_normal(db, JUN, "ghost")
        assert await relationships.can_send_normal(db, JUN, JUN)
        # 비밀은 친구 또는 같은 방.
        assert await relationships.can_use_secret(db, MINA, JUN)
        assert await relationships.can_use_secret(db, SORA, JUN)
        assert not await relationships.can_use_secret(db, JUN, HANA)
        assert not await relationships.can_use_secret(db, JUN, JUN)

    await _set_private(env, JUN)
    async with env.sessionmaker() as db:
        # 비공개 JUN 에게는 JUN 이 추가한 사람(HANA · MINA)만 보낼 수 있다.
        assert await relationships.can_send_normal(db, HANA, JUN)
        assert await relationships.can_send_normal(db, MINA, JUN)
        assert not await relationships.can_send_normal(db, SORA, JUN)
        # 비공개인 나는 남에게 보낼 수 있다(받는 사람 규칙).
        assert await relationships.can_send_normal(db, JUN, SORA)

    await _block_row(env, JUN, MINA)
    async with env.sessionmaker() as db:
        assert not await relationships.can_send_normal(db, MINA, JUN)
        assert not await relationships.can_send_normal(db, JUN, MINA)
        assert not await relationships.can_use_secret(db, MINA, JUN)

        senders = {JUN, HANA, MINA, SORA, "ghost"}
        assert await relationships.can_send_normal_many(db, senders, JUN) == {
            s for s in senders if await relationships.can_send_normal(db, s, JUN)
        }
        assert await relationships.can_use_secret_many(db, senders, JUN) == {
            s for s in senders if await relationships.can_use_secret(db, s, JUN)
        }
        assert await relationships.can_send_normal_many(db, senders, JUN) == {JUN, HANA}
        assert await relationships.can_use_secret_many(db, senders, JUN) == {SORA}


async def test_secret_group_sharers_count_only_a_shared_sg_room(env):
    """비밀 단톡(`sg_`) 을 **같이** 쓰는 사람만 — 일반 단톡 · 서로 다른 비밀 단톡 · `sg_` 와 앞
    두 글자만 같은 방 id 는 아니다. `_` 를 LIKE 와일드카드로 읽으면 마지막 경우가 섞인다."""
    secret = "sg_" + "a" * 64
    other_secret = "sg_" + "b" * 64
    look_alike = "sgx" + "c" * 64
    rooms = {
        secret: (JUN, HANA),
        other_secret: (MINA,),
        _GROUP: (JUN, MINA),
        look_alike: (JUN, SORA),
    }
    async with env.sessionmaker() as s:
        s.add_all([models.Room(id=r, name="r", conversation_type="group") for r in rooms])
        await s.flush()
        s.add_all(
            [models.RoomMember(room_id=r, username=u) for r, users in rooms.items() for u in users]
        )
        await s.commit()

    async with env.sessionmaker() as db:
        everyone = {JUN, HANA, MINA, SORA}
        assert await relationships.secret_group_sharers(db, everyone, JUN) == {HANA}
        assert await relationships.secret_group_sharers(db, everyone, MINA) == set()
        assert await relationships.secret_group_sharers(db, set(), JUN) == set()
        # 같은 방 아무거나는 room_sharers 몫이다 — 비교용.
        assert await relationships.room_sharers(db, everyone, JUN) == {HANA, MINA, SORA}


# --------------------------------------------------------------------------- #
# 요청 생성 · 목록 · 수락 — 공개 / 비공개
# --------------------------------------------------------------------------- #


async def test_adding_a_public_account_is_an_immediate_follow(env):
    body = await _add(env, JUN, HANA)
    await _settle()

    assert (body["status"], body["follow_state"]) == ("pending", "following")
    [(_, created)] = _events_of(env, "friend.request.created")
    assert created["payload"]["follow_state"] == "following"
    assert env.pushes == [
        {"to": HANA, "request_id": f"follow-{JUN}-{HANA}", "follow_state": "following"}
    ]
    [incoming] = await env.manager.list_friend_requests(HANA)
    [sent] = await env.manager.list_sent_friend_requests(JUN)
    assert (incoming["username"], incoming["follow_state"]) == (JUN, "following")
    assert (sent["username"], sent["follow_state"]) == (HANA, "following")


async def test_adding_a_private_account_is_a_pending_request_until_accepted(env):
    await _set_private(env, HANA)

    body = await _add(env, JUN, HANA)
    await _settle()

    assert (body["status"], body["follow_state"]) == ("pending", "pending")
    assert env.pushes[0]["follow_state"] == "pending"
    [incoming] = await env.manager.list_friend_requests(HANA)
    [sent] = await env.manager.list_sent_friend_requests(JUN)
    assert incoming["follow_state"] == sent["follow_state"] == "pending"
    async with env.sessionmaker() as db:
        assert not await relationships.can_send_normal(db, JUN, HANA)

    accepted = await env.manager.accept_friend_request(HANA, f"follow-{JUN}-{HANA}")

    assert (accepted["status"], accepted["follow_state"]) == ("accepted", "friend")
    assert await _follows(env) == {(JUN, HANA), (HANA, JUN)}
    assert await env.manager.list_friend_requests(HANA) == []
    assert await env.manager.list_sent_friend_requests(JUN) == []
    async with env.sessionmaker() as db:
        assert await relationships.can_send_normal(db, JUN, HANA)


async def test_already_and_confirming_creates_carry_follow_state(env):
    await _set_private(env, HANA)
    await _add(env, JUN, HANA)

    again = await _add(env, JUN, HANA)
    assert (again["status"], again["follow_state"]) == ("already", "pending")

    # MINA 가 먼저 JUN 을 추가했다 — JUN 의 추가로 친구가 확정된다(알림 없음).
    await _follow(env, MINA, JUN)
    env.pushes.clear()
    confirmed = await _add(env, JUN, MINA)
    await _settle()
    assert (confirmed["status"], confirmed["follow_state"]) == ("pending", "friend")
    assert env.pushes == []
    again = await _add(env, JUN, MINA)
    assert (again["status"], again["follow_state"]) == ("already", "friend")


async def test_privacy_toggle_changes_the_meaning_of_existing_rows_only(env):
    # 공개일 때 들어온 팔로워(JUN)와 친구(MINA).
    await _follow(env, JUN, HANA)
    await _befriend(env, MINA, HANA)

    await _set_private(env, HANA)
    [incoming] = await env.manager.list_friend_requests(HANA)
    assert (incoming["username"], incoming["follow_state"]) == (JUN, "pending")
    [sent] = await env.manager.list_sent_friend_requests(JUN)
    assert sent["follow_state"] == "pending"
    async with env.sessionmaker() as db:
        assert not await relationships.can_send_normal(db, JUN, HANA)
        assert await relationships.can_send_normal(db, MINA, HANA)
    assert (await env.manager.get_me(HANA))["is_private"] is True

    # 다시 공개 — 대기 중이던 요청이 승인된 것과 같다. 행은 처음부터 그대로다.
    await _set_private(env, HANA, False)
    [incoming] = await env.manager.list_friend_requests(HANA)
    assert incoming["follow_state"] == "following"
    assert (await env.manager.get_me(HANA))["is_private"] is False
    assert await _follows(env) == {(JUN, HANA), (MINA, HANA), (HANA, MINA)}


async def test_request_lists_skip_reciprocated_rows_and_keep_newest_first(env):
    await _add(env, JUN, HANA)
    await _add(env, MINA, HANA)
    await _add(env, SORA, HANA)
    await _follow(env, HANA, MINA)  # MINA 는 친구가 됐다

    incoming = await env.manager.list_friend_requests(HANA)
    assert [item["username"] for item in incoming] == [SORA, JUN]
    assert all(item["bio"] is None for item in incoming)
    assert [i["username"] for i in await env.manager.list_sent_friend_requests(JUN)] == [HANA]
    assert await env.manager.list_sent_friend_requests(MINA) == []


# --------------------------------------------------------------------------- #
# 프로필 · 검색
# --------------------------------------------------------------------------- #


async def _relation_from(env, viewer: str, target: str) -> tuple:
    p = await env.manager.get_friend_profile(viewer, target)
    return (p["follow_relation"], p["i_follow"], p["follows_me"], p["can_message"])


async def test_profile_relation_matrix(env):
    await _befriend(env, JUN, MINA)
    await _follow(env, JUN, HANA)
    await _follow(env, SORA, JUN)

    assert await _relation_from(env, JUN, MINA) == ("friend", True, True, True)
    assert await _relation_from(env, JUN, HANA) == ("following", True, False, True)
    assert await _relation_from(env, HANA, JUN) == ("follower", False, True, True)
    assert await _relation_from(env, HANA, SORA) == ("none", False, False, True)

    await _set_private(env, HANA)
    await _set_private(env, JUN)
    # JUN → 비공개 HANA: 요청 상태 · 아직 보낼 수 없다.
    assert await _relation_from(env, JUN, HANA) == ("requested", True, False, False)
    # 비공개 JUN 을 SORA 가 추가했다: JUN 에게는 받은 요청. JUN 은 SORA(공개)에게 보낼 수 있다.
    assert await _relation_from(env, JUN, SORA) == ("incoming", False, True, True)
    assert await _relation_from(env, SORA, JUN) == ("requested", True, False, False)
    profile = await env.manager.get_friend_profile(SORA, JUN)
    assert (profile["is_private"], profile["blocked_by_me"]) == (True, False)


async def test_online_and_module_state_are_for_mutual_friends_only(env):
    await _befriend(env, JUN, MINA)
    await _follow(env, HANA, JUN)  # 한 방향 팔로워
    env.manager.user_conns[JUN].add(object())
    await env.manager.set_module_attached(JUN, True)

    friend_view = await env.manager.get_friend_profile(MINA, JUN)
    follower_view = await env.manager.get_friend_profile(HANA, JUN)
    stranger_view = await env.manager.get_friend_profile(SORA, JUN)
    own_view = await env.manager.get_friend_profile(JUN, JUN)

    assert (friend_view["is_online"], friend_view["module_state"]) == (True, "attached")
    assert (follower_view["is_online"], follower_view["module_state"]) == (False, None)
    assert (stranger_view["is_online"], stranger_view["module_state"]) == (False, None)
    assert (own_view["is_online"], own_view["module_state"]) == (True, "attached")


async def test_search_carries_follow_relation_and_privacy_and_keeps_the_old_relation(env):
    await _befriend(env, JUN, MINA)
    await _follow(env, JUN, HANA)
    await _follow(env, SORA, JUN)
    await _set_private(env, HANA)

    found = {}
    for handle in ("mina_h", "hana_h", "sora_h"):
        [item] = (await env.manager.search_users(JUN, handle, 20))["items"]
        found[item["username"]] = (item["relation"], item["follow_relation"], item["is_private"])

    assert found == {
        MINA: ("friend", "friend", False),
        HANA: ("requested", "requested", True),
        # 옛 `relation` 은 그대로 "incoming" — 공개인 JUN 에게는 한 방향 팔로워다.
        SORA: ("incoming", "follower", False),
    }


# --------------------------------------------------------------------------- #
# 차단
# --------------------------------------------------------------------------- #


async def test_block_deletes_follows_both_ways_and_unblock_does_not_restore(env):
    await _befriend(env, JUN, HANA)

    body = await env.manager.block_user(JUN, BlockUserPayload(target_username="@HANA_H"))

    assert body == {
        "status": "blocked",
        "user": {
            "user_id": HANA,
            "username": HANA,
            "handle": "hana_h",
            "nickname": "Hana",
            "profile_image_url": None,
        },
    }
    assert await _follows(env) == set()
    [(recipient, removed)] = _events_of(env, "friend.removed")
    assert (recipient, removed["payload"]) == (HANA, {"username": JUN})
    # 멱등.
    assert (await env.manager.block_user(JUN, BlockUserPayload(target_username=HANA)))[
        "status"
    ] == "blocked"
    [item] = await env.manager.list_blocks(JUN)
    assert set(item) == {
        "user_id",
        "username",
        "handle",
        "nickname",
        "profile_image_url",
        "blocked_at",
    }
    assert item["username"] == HANA and item["blocked_at"]

    assert await env.manager.unblock_user(JUN, HANA) == {"status": "unblocked"}
    assert await env.manager.unblock_user(JUN, HANA) == {"status": "unblocked"}
    assert await env.manager.list_blocks(JUN) == []
    assert await _follows(env) == set()


async def test_block_validation(env):
    with pytest.raises(HTTPException) as exc:
        await env.manager.block_user(JUN, BlockUserPayload(target_username=JUN))
    assert exc.value.status_code == 400
    with pytest.raises(HTTPException) as exc:
        await env.manager.block_user(JUN, BlockUserPayload(target_username="  "))
    assert exc.value.status_code == 400
    with pytest.raises(HTTPException) as exc:
        await env.manager.block_user(JUN, BlockUserPayload(target_username="u_nobody"))
    assert (exc.value.status_code, exc.value.detail) == (404, "Target user not found")


async def test_duplicate_block_racing_the_first_returns_the_same_body(env, monkeypatch):
    """차단을 두 번 연달아 눌러 둘 다 "아직 안 막음" 을 보고 들어온 경우 — 늦은 쪽 커밋이 유니크
    제약에 걸려 롤백된다. 롤백은 세션의 객체를 모두 만료시키므로 그 뒤 응답을 만들며 상대 User 를
    읽으면 500 이었다. 차단은 이미 됐으니 응답은 한 번 막았을 때와 같아야 한다.
    """
    # 운영 세션과 같은 설정 — autoflush 가 꺼져 있어 INSERT 가 커밋 때 나간다(거기서 유니크 위반).
    monkeypatch.setattr(
        database,
        "AsyncSessionLocal",
        async_sessionmaker(
            env.sessionmaker.kw["bind"],
            class_=AsyncSession,
            expire_on_commit=False,
            autoflush=False,
        ),
    )
    await _block_row(env, JUN, HANA)  # 먼저 들어온 요청이 이미 막았다.

    async def _checked_before_the_first_commit(_db, _blocker, _blocked):
        return False

    monkeypatch.setattr(relationships, "blocked_by", _checked_before_the_first_commit)

    body = await env.manager.block_user(JUN, BlockUserPayload(target_username=HANA))

    assert body == {
        "status": "blocked",
        "user": {
            "user_id": HANA,
            "username": HANA,
            "handle": "hana_h",
            "nickname": "Hana",
            "profile_image_url": None,
        },
    }
    async with env.sessionmaker() as s:
        rows = (await s.execute(select(models.UserBlock.blocked_username))).all()
    assert [row[0] for row in rows] == [HANA]


async def test_block_list_is_newest_first(env):
    await env.manager.block_user(JUN, BlockUserPayload(target_username=HANA))
    await env.manager.block_user(JUN, BlockUserPayload(target_username=MINA))
    assert [item["username"] for item in await env.manager.list_blocks(JUN)] == [MINA, HANA]
    assert await env.manager.list_blocks(HANA) == []


async def test_blocked_user_cannot_find_see_or_add_the_blocker(env):
    await env.manager.block_user(JUN, BlockUserPayload(target_username=HANA))

    # 검색: 양쪽 다 서로 안 보인다.
    assert (await env.manager.search_users(HANA, "jun_h", 20))["items"] == []
    assert (await env.manager.search_users(JUN, "hana_h", 20))["items"] == []
    # 프로필: 막힌 쪽은 404, 막은 쪽은 blocked 로 본다.
    with pytest.raises(HTTPException) as exc:
        await env.manager.get_friend_profile(HANA, JUN)
    assert (exc.value.status_code, exc.value.detail) == (404, "Friend not found")
    mine = await env.manager.get_friend_profile(JUN, HANA)
    assert (mine["follow_relation"], mine["blocked_by_me"], mine["can_message"]) == (
        "blocked",
        True,
        False,
    )
    # 추가: 막힌 쪽은 404, 막은 쪽은 409 "blocked".
    with pytest.raises(HTTPException) as exc:
        await _add(env, HANA, JUN)
    assert (exc.value.status_code, exc.value.detail) == (404, "Target user not found")
    with pytest.raises(HTTPException) as exc:
        await _add(env, JUN, HANA)
    assert (exc.value.status_code, exc.value.detail) == (409, "blocked")
    assert await _follows(env) == set()


async def test_lists_and_accept_ignore_a_blocked_pair_even_if_rows_remain(env):
    """차단은 Follow 를 지우지만, 남아 있어도(방어) 목록 · 수락에서 빠진다."""
    await _follow(env, HANA, JUN)
    await _follow(env, JUN, MINA)
    await _befriend(env, JUN, SORA)
    await _block_row(env, JUN, HANA)
    await _block_row(env, MINA, JUN)
    await _block_row(env, SORA, JUN)

    assert await env.manager.list_friend_requests(JUN) == []
    assert await env.manager.list_sent_friend_requests(JUN) == []
    assert await env.manager.list_friends(JUN) == []
    with pytest.raises(HTTPException) as exc:
        await env.manager.accept_friend_request(JUN, f"follow-{HANA}-{JUN}")
    assert (exc.value.status_code, exc.value.detail) == (404, "Friend request not found")


# --------------------------------------------------------------------------- #
# 추가 취소 (DELETE /follows/{u})
# --------------------------------------------------------------------------- #


async def test_unfollow_removes_only_my_row_idempotently(env):
    await _befriend(env, JUN, HANA)

    assert await env.manager.remove_follow(JUN, HANA) == {"status": "unfollowed"}
    assert await env.manager.remove_follow(JUN, HANA) == {"status": "unfollowed"}

    assert await _follows(env) == {(HANA, JUN)}
    removed = _events_of(env, "friend.removed")
    assert [(r, e["payload"]) for r, e in removed] == [(HANA, {"username": JUN})] * 2
    # 이제 HANA 는 JUN 을 추가해 둔 사람 — JUN 에게는 받은 요청(공개라 following)으로 보인다.
    [incoming] = await env.manager.list_friend_requests(JUN)
    assert (incoming["username"], incoming["follow_state"]) == (HANA, "following")


async def test_unfollow_cancels_a_pending_request(env):
    await _set_private(env, HANA)
    await _add(env, JUN, HANA)

    await env.manager.remove_follow(JUN, HANA)

    assert await env.manager.list_friend_requests(HANA) == []
    assert await _follows(env) == set()


@pytest.mark.parametrize("target", ["", "   ", JUN])
async def test_unfollow_validation(env, target):
    with pytest.raises(HTTPException) as exc:
        await env.manager.remove_follow(JUN, target)
    assert exc.value.status_code == 400


# --------------------------------------------------------------------------- #
# 옛 WS 친구 경로
# --------------------------------------------------------------------------- #


async def test_legacy_add_by_username_is_one_way_and_hides_blocks(env):
    assert await env.manager.add_friend_by_username(JUN, "hana_h") == HANA
    assert await _follows(env) == {(JUN, HANA)}

    await _block_row(env, MINA, JUN)
    assert await env.manager.add_friend_by_username(JUN, MINA) == "USER_NOT_FOUND"
    assert await env.manager.follow(JUN, MINA) == "NOT_REGISTERED"
    assert await env.manager.follow(MINA, JUN) == "NOT_REGISTERED"
    assert await _follows(env) == {(JUN, HANA)}


# --------------------------------------------------------------------------- #
# peer 신호 게이트 — 일반 / 비밀
# --------------------------------------------------------------------------- #


async def _relay(env, sender: str, peer: str, signal_type: str, lmid: str, payload=None):
    return await env.manager._queue_signal_for_peer(peer, sender, signal_type, lmid, payload)


async def test_normal_peer_signals_follow_the_message_rule(env):
    await _follow(env, JUN, HANA)  # 한 방향

    # 공개 HANA 에게, 그리고 HANA → JUN(공개) 답장 쪽도 일반 신호는 간다.
    assert await _relay(env, JUN, HANA, "read_cursor", HANA, {"up_to_ts": 1}) is False
    assert await _relay(env, HANA, JUN, "reaction", "m1", {"emoji": "x"}) is False

    # 비공개 HANA 는 JUN 을 추가하지 않았다 — 403.
    await _set_private(env, HANA)
    with pytest.raises(HTTPException) as exc:
        await _relay(env, JUN, HANA, "edit", "m1")
    assert (exc.value.status_code, exc.value.detail) == (403, "Peer relation not established")
    # 비공개인 HANA 가 공개 JUN 에게 보내는 것은 된다.
    assert await _relay(env, HANA, JUN, "delete", "m1") is False
    # 없는 사람 앞으로는 예전처럼 403.
    with pytest.raises(HTTPException):
        await _relay(env, JUN, "ghost", "read_cursor", "ghost", {"up_to_ts": 1})


async def test_secret_peer_signals_need_friends_or_a_shared_room(env):
    await _follow(env, JUN, HANA)  # 한 방향
    sd = secret_direct_room_ids_for(JUN, HANA)[0]

    for signal_type, lmid, payload in [
        ("secret_conversation_started", HANA, {"created_by": JUN}),
        ("read_cursor", sd, {"up_to_ts": 1}),
        ("read_cursor", HANA, {"up_to_ts": 1, "room_id": sd}),
    ]:
        with pytest.raises(HTTPException) as exc:
            await _relay(env, JUN, HANA, signal_type, lmid, payload)
        assert exc.value.status_code == 403, signal_type

    await _follow(env, HANA, JUN)  # 친구가 됐다
    assert await _relay(env, JUN, HANA, "secret_conversation_started", HANA, {}) is False
    assert await _relay(env, JUN, HANA, "read_cursor", sd, {"up_to_ts": 1}) is False


@pytest.mark.parametrize(("blocker", "blocked"), [(JUN, HANA), (HANA, JUN)])
async def test_blocked_peer_signals_are_dropped_but_the_blockers_secret_ones_get_403(
    env, blocker, blocked
):
    await _befriend(env, JUN, HANA)
    await _block_row(env, blocker, blocked)
    live = []

    class _WS:
        async def send_json(self, data):
            live.append(data)

    env.manager.user_conns[HANA].add(_WS())
    sd = secret_direct_room_ids_for(JUN, HANA)[0]

    assert await _relay(env, JUN, HANA, "read_cursor", HANA, {"up_to_ts": 5}) is False
    for signal_type, lmid, payload in [
        ("secret_conversation_started", HANA, {}),
        ("room_blast", sd, {"room_id": sd}),
        ("read_cursor", sd, {"up_to_ts": 5}),
    ]:
        if blocker == JUN:
            # 막은 쪽이 보낸 비밀 신호는 예전(관계 없음)처럼 403 — 앱이 재시도를 멈춘다.
            with pytest.raises(HTTPException) as exc:
                await _relay(env, JUN, HANA, signal_type, lmid, payload)
            assert (exc.value.status_code, exc.value.detail) == (
                403,
                "Peer relation not established",
            ), signal_type
        else:
            # 막힌 쪽이 보낸 것은 조용히 버린다 — 403 이면 차단을 알아챈다.
            assert await _relay(env, JUN, HANA, signal_type, lmid, payload) is False, signal_type

    assert live == []
    assert env.manager.peer_read_cursors == {}
