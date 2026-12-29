"""친구 요청 · 수락 · 거절 · 삭제의 응답과 WS 이벤트 고정 — 운영(main)과 같은 동작.

develop 에 잠깐 들어왔던 친구 교환(QR) 이 이 네 경로를 다시 짰다가 2026-10-24 에 빠졌다.
교환과 상관없는 기존 계약(응답 필드 · 상태 · 이벤트 · 409/404/403)이 운영과 그대로인지,
develop 에서 더한 것(받은 요청의 bio · 친구 요청 알림 · @핸들 프로필 조회 · 요청자에게 가는
거절 이벤트 friend.request.rejected)이 남았는지 본다.
교환 시절 테스트(tests/friend_exchange/test_friend_lifecycle_baseline.py)에서 옮겨 왔다.
친구 요청 알림 쿨다운(같은 사람에게 10분에 한 번, 2026-10-24)도 여기서 본다.

격리: test_friend_requests_sent.py 와 같은 self-contained 방식 — in-memory sqlite +
세션메이커 몽키패치, FK 켬. WS 전송과 FCM 알림은 기록만 한다.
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
from binu_server.schemas import AddFriendRequestPayload
from binu_server.services import friends as friends_service

JUN = "u_jun"
HANA = "u_hana"
MINA = "u_mina"

REQUEST_KEYS = {
    "request_id",
    "from_user_id",
    "username",
    "handle",
    "nickname",
    "profile_image_url",
    "status",
    "created_at",
}
EVENT_KEYS = {"request_id", "from_user_id", "username", "handle", "nickname"}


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
    # 알림 쿨다운 기록은 모듈 전역이다 — 앞 테스트가 남긴 기록이 뒤 테스트의 알림을 막지 않게.
    monkeypatch.setattr(friends_service, "_friend_request_push_sent_at", OrderedDict())

    async with factory() as s:
        s.add_all(
            [
                models.User(
                    username=name,
                    password="x",
                    nickname=name.split("_")[-1].capitalize(),
                    handle=name.replace("u_", "") + "_h",
                    bio=f"{name} 상태메시지",
                )
                for name in (JUN, HANA, MINA)
            ]
        )
        await s.commit()

    manager = ConnectionManager()
    events: list[tuple[str, dict]] = []
    pushes: list[dict] = []

    async def fake_send_user(username, payload):
        events.append((username, payload))

    async def fake_push(recipient_id, *, requester_label, request_id, follow_state="pending"):
        pushes.append(
            {
                "to": recipient_id,
                "label": requester_label,
                "request_id": request_id,
                "follow_state": follow_state,
            }
        )
        return 1

    manager.send_user = fake_send_user
    manager.push_friend_request = fake_push
    try:
        yield SimpleNamespace(manager=manager, sessionmaker=factory, events=events, pushes=pushes)
    finally:
        await engine.dispose()


@pytest.fixture
def clock(monkeypatch):
    """알림 쿨다운이 보는 time.monotonic 만 바꾼다 — 이벤트 루프의 시계는 건드리지 않는다."""
    now = SimpleNamespace(value=1_000.0)
    monkeypatch.setattr(friends_service, "time", SimpleNamespace(monotonic=lambda: now.value))
    return now


async def _settle() -> None:
    """create_friend_request 가 fire-and-forget 으로 띄운 알림 태스크가 끝나게 한다."""
    for _ in range(5):
        await asyncio.sleep(0)


async def _add_follow(factory, follower: str, followee: str) -> None:
    async with factory() as s:
        s.add(models.Follow(follower_username=follower, followee_username=followee))
        await s.commit()


async def _follows(factory) -> set[tuple[str, str]]:
    async with factory() as s:
        rows = await s.execute(
            select(models.Follow.follower_username, models.Follow.followee_username)
        )
        return {(a, b) for a, b in rows.all()}


def _events_of(env, type_: str) -> list[tuple[str, dict]]:
    return [(user, payload) for user, payload in env.events if payload.get("type") == type_]


# --------------------------------------------------------------------------- #
# 요청 생성
# --------------------------------------------------------------------------- #


async def test_create_makes_a_one_way_follow_notifies_and_pushes_the_target(env):
    body = await env.manager.create_friend_request(
        JUN, AddFriendRequestPayload(target_username=HANA)
    )
    await _settle()

    assert REQUEST_KEYS <= set(body)
    assert (body["request_id"], body["username"], body["status"]) == (
        f"follow-{JUN}-{HANA}",
        HANA,
        "pending",
    )
    assert await _follows(env.sessionmaker) == {(JUN, HANA)}
    [(recipient, event_)] = _events_of(env, "friend.request.created")
    assert recipient == HANA
    assert EVENT_KEYS <= set(event_["payload"])
    assert event_["payload"]["from_user_id"] == JUN
    # 공개 계정(HANA)에는 바로 추가된다 (2026-10-27) — 알림도 "추가했어요" 문구로 간다.
    assert body["follow_state"] == event_["payload"]["follow_state"] == "following"
    assert env.pushes == [
        {
            "to": HANA,
            "label": "Jun",
            "request_id": f"follow-{JUN}-{HANA}",
            "follow_state": "following",
        }
    ]


async def test_create_accepts_handles_case_insensitively(env):
    body = await env.manager.create_friend_request(
        JUN, AddFriendRequestPayload(target_username="HANA_H")
    )

    assert body["username"] == HANA


async def test_repeating_a_create_reports_already_without_an_event_or_push(env):
    await _add_follow(env.sessionmaker, JUN, HANA)

    body = await env.manager.create_friend_request(
        JUN, AddFriendRequestPayload(target_username=HANA)
    )
    await _settle()

    assert body["status"] == "already"
    assert _events_of(env, "friend.request.created") == []
    assert env.pushes == []


async def test_a_create_that_confirms_a_friendship_is_not_pushed(env):
    # HANA 가 먼저 보냈다. JUN 이 HANA 에게 보내면 친구가 확정된다 — 새 요청이 아니다.
    # 응답 · WS 이벤트는 운영(main)과 같다(pending · friend.request.created). 앱은 둘 다
    # 목록 새로고침으로만 쓴다.
    await _add_follow(env.sessionmaker, HANA, JUN)

    body = await env.manager.create_friend_request(
        JUN, AddFriendRequestPayload(target_username=HANA)
    )
    await _settle()

    assert body["status"] == "pending"
    assert await _follows(env.sessionmaker) == {(JUN, HANA), (HANA, JUN)}
    assert env.pushes == []


async def test_a_stray_exchange_code_from_an_old_build_is_ignored(env):
    # 교환 시절 dev 빌드는 body 에 exchange_code 를 실었다. 이제는 모르는 칸이라 버리고
    # 일반 요청으로 받는다.
    payload = AddFriendRequestPayload.model_validate(
        {"target_username": HANA, "exchange_code": "fx1.anything.mac"}
    )

    body = await env.manager.create_friend_request(JUN, payload)

    assert body["status"] == "pending"
    assert "exchange" not in body
    assert await _follows(env.sessionmaker) == {(JUN, HANA)}


async def _request_again_after_removing(env, requester: str, target: str) -> dict:
    """요청 → 삭제(DELETE /friends/{id}) → 다시 요청 — 알림 폭탄을 보내던 순서."""
    assert await env.manager.remove_friend(requester, target) == {"status": "ok"}
    body = await env.manager.create_friend_request(
        requester, AddFriendRequestPayload(target_username=target)
    )
    await _settle()
    return body


async def test_a_re_request_within_the_cooldown_is_still_created_but_not_pushed(env, clock):
    await env.manager.create_friend_request(JUN, AddFriendRequestPayload(target_username=HANA))
    await _settle()
    clock.value += friends_service.FRIEND_REQUEST_PUSH_COOLDOWN_SEC - 1

    body = await _request_again_after_removing(env, JUN, HANA)

    # 요청 · 응답 · WS 이벤트는 그대로다 — 알림만 한 번이다.
    assert (body["request_id"], body["status"]) == (f"follow-{JUN}-{HANA}", "pending")
    assert await _follows(env.sessionmaker) == {(JUN, HANA)}
    assert [r for r, _ in _events_of(env, "friend.request.created")] == [HANA, HANA]
    assert [p["to"] for p in env.pushes] == [HANA]


async def test_a_re_request_after_the_cooldown_is_pushed_again(env, clock):
    await env.manager.create_friend_request(JUN, AddFriendRequestPayload(target_username=HANA))
    await _settle()
    clock.value += friends_service.FRIEND_REQUEST_PUSH_COOLDOWN_SEC

    body = await _request_again_after_removing(env, JUN, HANA)

    assert body["status"] == "pending"
    assert [p["to"] for p in env.pushes] == [HANA, HANA]


async def test_the_push_cooldown_is_per_requester_and_target(env, clock):
    await env.manager.create_friend_request(JUN, AddFriendRequestPayload(target_username=HANA))
    await _request_again_after_removing(env, JUN, HANA)
    # 다른 받는 사람 · 다른 보낸 사람은 JUN → HANA 쿨다운과 상관없이 알린다.
    await env.manager.create_friend_request(JUN, AddFriendRequestPayload(target_username=MINA))
    await env.manager.create_friend_request(MINA, AddFriendRequestPayload(target_username=HANA))
    await _settle()

    assert [(p["to"], p["label"]) for p in env.pushes] == [
        (HANA, "Jun"),
        (MINA, "Jun"),
        (HANA, "Mina"),
    ]


def test_the_push_cooldown_record_is_bounded(clock, monkeypatch):
    sent_at = OrderedDict()
    monkeypatch.setattr(friends_service, "_friend_request_push_sent_at", sent_at)
    monkeypatch.setattr(friends_service, "_FRIEND_REQUEST_PUSH_MAX_KEYS", 3)
    claim = friends_service._claim_friend_request_push

    assert [claim(JUN, t) for t in ("a", "b", "c")] == [True, True, True]
    # 상한을 넘으면 쿨다운이 지난 기록부터 버린다.
    clock.value += friends_service.FRIEND_REQUEST_PUSH_COOLDOWN_SEC
    assert claim(JUN, "d") is True
    assert list(sent_at) == [(JUN, "d")]

    # 지난 기록이 없는데도 넘치면 가장 오래된 기록을 버린다.
    clock.value += 1
    assert [claim(JUN, t) for t in ("e", "f", "g")] == [True, True, True]
    assert list(sent_at) == [(JUN, "e"), (JUN, "f"), (JUN, "g")]
    assert claim(JUN, "e") is False


@pytest.mark.parametrize(
    ("target", "status_code"),
    [(JUN, 400), ("u_nobody", 404), ("   ", 400)],
)
async def test_create_validation(env, target, status_code):
    with pytest.raises(HTTPException) as exc:
        await env.manager.create_friend_request(
            JUN, AddFriendRequestPayload(target_username=target)
        )
    assert exc.value.status_code == status_code


# --------------------------------------------------------------------------- #
# 받은 요청 목록 · 프로필
# --------------------------------------------------------------------------- #


async def test_incoming_requests_carry_bio_and_no_exchange(env):
    await _add_follow(env.sessionmaker, JUN, HANA)

    [item] = await env.manager.list_friend_requests(HANA)

    assert (item["username"], item["bio"]) == (JUN, f"{JUN} 상태메시지")
    assert "exchange" not in item


async def test_profile_lookup_falls_back_to_the_handle(env):
    by_handle = await env.manager.get_friend_profile(JUN, "@HANA_H")
    by_username = await env.manager.get_friend_profile(JUN, HANA)

    assert by_handle["username"] == by_username["username"] == HANA
    assert "character" not in by_handle
    with pytest.raises(HTTPException) as exc:
        await env.manager.get_friend_profile(JUN, "@nobody_h")
    assert exc.value.status_code == 404


# --------------------------------------------------------------------------- #
# 수락 · 거절 · 삭제
# --------------------------------------------------------------------------- #


async def test_accept_makes_the_reciprocal_follow_and_notifies_the_requester(env):
    await _add_follow(env.sessionmaker, JUN, HANA)

    body = await env.manager.accept_friend_request(HANA, f"follow-{JUN}-{HANA}")

    assert REQUEST_KEYS <= set(body)
    assert (body["username"], body["status"]) == (JUN, "accepted")
    assert await _follows(env.sessionmaker) == {(JUN, HANA), (HANA, JUN)}
    [(recipient, event_)] = _events_of(env, "friend.request.accepted")
    assert recipient == JUN
    assert EVENT_KEYS <= set(event_["payload"])
    assert event_["payload"]["from_user_id"] == HANA


async def test_accept_retry_keeps_the_friendship(env):
    await _add_follow(env.sessionmaker, JUN, HANA)
    await env.manager.accept_friend_request(HANA, f"follow-{JUN}-{HANA}")

    body = await env.manager.accept_friend_request(HANA, f"follow-{JUN}-{HANA}")

    assert body["status"] == "accepted"
    assert await _follows(env.sessionmaker) == {(JUN, HANA), (HANA, JUN)}


async def test_accept_authorization_and_missing_requests(env):
    await _add_follow(env.sessionmaker, JUN, HANA)

    with pytest.raises(HTTPException) as exc:
        await env.manager.accept_friend_request(JUN, f"follow-{JUN}-{HANA}")
    assert exc.value.status_code == 403
    with pytest.raises(HTTPException) as exc:
        await env.manager.accept_friend_request(JUN, f"follow-{MINA}-{JUN}")
    assert exc.value.status_code == 404


async def test_reject_deletes_the_incoming_follow(env):
    await _add_follow(env.sessionmaker, JUN, HANA)

    body = await env.manager.reject_friend_request(HANA, f"follow-{JUN}-{HANA}")

    assert REQUEST_KEYS <= set(body)
    assert body["status"] == "rejected"
    assert await _follows(env.sessionmaker) == set()


async def test_reject_notifies_the_requester_without_exchange_fields(env):
    # develop 에서 들어온 거절 이벤트 — 요청자(JUN)의 '보낸 요청' 이 바로 다시 받아진다.
    # 교환 칸(exchange)은 싣지 않는다. 받은 사람(HANA)에게는 보내지 않는다.
    await _add_follow(env.sessionmaker, JUN, HANA)

    await env.manager.reject_friend_request(HANA, f"follow-{JUN}-{HANA}")

    [(recipient, event_)] = _events_of(env, "friend.request.rejected")
    assert recipient == JUN
    assert set(event_["payload"]) == EVENT_KEYS
    assert event_["payload"] == {
        "request_id": f"follow-{JUN}-{HANA}",
        "from_user_id": HANA,
        "username": HANA,
        "handle": "hana_h",
        "nickname": "Hana",
    }
    assert event_["ts"]


async def test_reject_succeeds_even_when_the_event_cannot_be_sent(env):
    await _add_follow(env.sessionmaker, JUN, HANA)

    async def broken_send_user(username, payload):
        raise RuntimeError("socket gone")

    env.manager.send_user = broken_send_user

    body = await env.manager.reject_friend_request(HANA, f"follow-{JUN}-{HANA}")

    assert body["status"] == "rejected"
    assert await _follows(env.sessionmaker) == set()


async def test_reject_cannot_undo_an_accepted_friendship(env):
    await _add_follow(env.sessionmaker, JUN, HANA)
    await _add_follow(env.sessionmaker, HANA, JUN)

    with pytest.raises(HTTPException) as exc:
        await env.manager.reject_friend_request(HANA, f"follow-{JUN}-{HANA}")
    assert exc.value.status_code == 409
    assert await _follows(env.sessionmaker) == {(JUN, HANA), (HANA, JUN)}
    assert _events_of(env, "friend.request.rejected") == []


async def test_reject_of_a_missing_request_sends_no_event(env):
    with pytest.raises(HTTPException) as exc:
        await env.manager.reject_friend_request(HANA, f"follow-{JUN}-{HANA}")
    assert exc.value.status_code == 404
    with pytest.raises(HTTPException) as exc:
        await env.manager.reject_friend_request(JUN, f"follow-{JUN}-{HANA}")
    assert exc.value.status_code == 403
    assert _events_of(env, "friend.request.rejected") == []


async def test_remove_friend_deletes_both_directions_idempotently(env):
    await _add_follow(env.sessionmaker, JUN, HANA)
    await _add_follow(env.sessionmaker, HANA, JUN)

    assert await env.manager.remove_friend(JUN, HANA) == {"status": "ok"}
    assert await env.manager.remove_friend(JUN, HANA) == {"status": "ok"}

    assert await _follows(env.sessionmaker) == set()
    removed = _events_of(env, "friend.removed")
    assert removed[0][0] == HANA
    assert removed[0][1]["payload"] == {"username": JUN}
