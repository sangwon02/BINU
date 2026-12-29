"""연락처로 친구 자동 추가 (2026-10-30) — `POST /friends/contacts/sync`.

- 기기 연락처의 번호로 가입한 사람을 찾아 **알림 없이** 추가한다. 공개 계정은 바로 추가(following),
  비공개 계정은 승인 대기 요청(pending) — 상대에게 FCM 을 보내지 않는다(사용자 결정 · 카톡처럼).
- 번호는 하이픈 · +82 를 정리해 맞춘다. 한국 휴대폰 꼴이 아닌 값 · 나 자신은 버린다.
- 이미 추가한 사람은 already 로 센다(다시 만들지 않는다). 차단 관계는 조용히 건너뛴다.
- 사람마다 하루 한도를 넘기면 429. 직접 누르는 추가는 예전처럼 알린다.
- (2026-10-31) 한 번 맞춘 사람은 지워도 · 거절해도 · 요청을 취소해도 다음 맞추기가 되살리지 않는다.
  matched 는 added + already 다(막은 사람을 세지 않는다). 번호 한도가 조금 남았으면 남은 만큼만 보고
  truncated 를 싣는다. handle 이 남의 username 과 같아도 500 이 나지 않는다. 같은 추가가 겹쳐 유니크
  충돌이 나도 already 다. 번호 한 개가 32자를 넘으면 422.
"""

import logging

import pytest
from sqlalchemy import select
from sqlalchemy.exc import OperationalError

from binu_server.db.models import Follow, User
from binu_server.db.session import get_db
from binu_server.realtime.manager import manager as realtime_manager
from binu_server.services import friends as friends_module
from binu_server.services import relationships
from binu_server.services.friends import ContactSyncBudget
from tests.integration.test_friend_request_push import (
    _login,
    _register,
    _request,
    _settle,
    _Spy,
    _verify_phone,
)


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(autouse=True)
def _fresh_budget(monkeypatch):
    monkeypatch.setattr(friends_module, "contact_sync_budget", ContactSyncBudget())


async def _sync(client, token: str, phones: list[str]):
    return await client.post(
        "/friends/contacts/sync", json={"phones": phones}, headers=_auth(token)
    )


async def test_adds_people_in_my_contacts_without_pushing(client, monkeypatch):
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_friend_request", spy)
    await _register(client, "ctme", "나", "01000003001")
    await _register(client, "ctpub", "공개", "01000003002")
    await _register(client, "ctpriv", "비공개", "01000003003")
    await _register(client, "ctnone", "연락처에 없음", "01000003004")
    priv = await _login(client, "ctpriv")
    assert (
        await client.patch("/me/privacy", json={"is_private": True}, headers=_auth(priv))
    ).status_code == 200
    me = await _login(client, "ctme")

    resp = await _sync(
        client,
        me,
        ["010-0000-3002", "+82 10 0000 3003", "01000003001", "02-123-4567", "not a number"],
    )
    assert resp.status_code == 200, resp.text
    await _settle()
    body = resp.json()
    assert body["matched"] == 2
    assert body["already"] == 0
    by_name = {a["username"]: a["follow_state"] for a in body["added"]}
    assert by_name == {"ctpub": "following", "ctpriv": "pending"}
    # 알림은 보내지 않는다.
    assert spy.calls == []

    # 다시 보내면 이미 추가한 사람은 already 로 센다.
    again = await _sync(client, me, ["01000003002", "01000003003"])
    assert again.json() == {"matched": 2, "added": [], "already": 2, "truncated": False}


async def test_blocked_people_are_skipped(client, monkeypatch):
    monkeypatch.setattr(realtime_manager, "push_friend_request", _Spy())
    await _register(client, "ctblk1", "하나", "01000003011")
    await _register(client, "ctblk2", "둘", "01000003012")
    other = await _login(client, "ctblk2")
    assert (
        await client.post("/blocks", json={"target_username": "ctblk1"}, headers=_auth(other))
    ).status_code == 200
    me = await _login(client, "ctblk1")
    resp = await _sync(client, me, ["01000003012"])
    # 막은 사람은 matched 에도 세지 않는다 (2026-10-31) — 수로 "가입했고 나를 막았다" 가 드러나지 않게.
    assert resp.json() == {"matched": 0, "added": [], "already": 0, "truncated": False}


async def test_db_error_answers_503_without_logging_numbers(client, monkeypatch, caplog):
    """(2026-10-31) DB 오류 문구에는 바인딩된 값(보낸 번호)이 실린다 — 로그에 번호를 남기지 않고 503."""
    await _register(client, "ctdberr", "오류", "01000003041")
    await _register(client, "ctdbhit", "맞음", "01000003042")
    me = await _login(client, "ctdberr")
    numbers = ["01000003042", "01077770001", "01077770002"]

    async def broken(*_args, **_kwargs):
        raise OperationalError(
            "SELECT users.username FROM users WHERE users.phone IN (...)",
            tuple(numbers),
            ConnectionResetError("connection reset"),
        )

    monkeypatch.setattr(relationships, "blocked_among", broken)
    # 운영 로그 수준(INFO) — DEBUG 는 테스트용 aiosqlite 가 쿼리 값을 찍는다(운영은 Postgres · INFO).
    caplog.set_level(logging.INFO)

    resp = await _sync(client, me, numbers)

    assert resp.status_code == 503
    assert "contacts sync lookup failed" in caplog.text
    for number in numbers:
        assert number not in caplog.text


async def test_daily_limit_and_manual_requests_still_push(client, monkeypatch):
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_friend_request", spy)
    monkeypatch.setattr(friends_module, "CONTACT_SYNC_MAX_CALLS_PER_DAY", 2)
    await _register(client, "ctlim", "한도", "01000003021")
    await _register(client, "ctman", "직접", "01000003022")
    me = await _login(client, "ctlim")
    assert (await _sync(client, me, [])).status_code == 200
    assert (await _sync(client, me, [])).status_code == 200
    assert (await _sync(client, me, [])).status_code == 429

    # 직접 누르는 추가는 예전처럼 알린다.
    assert (await _request(client, me, "ctman")).status_code == 200
    await _settle()
    assert [c["to"] for c in spy.calls] == ["ctman"]


async def test_auth_required_and_too_many_numbers(client):
    assert (await client.post("/friends/contacts/sync", json={"phones": []})).status_code == 401
    await _register(client, "ctbig", "많이", "01000003031")
    me = await _login(client, "ctbig")
    too_many = [f"0100000{i:04d}" for i in range(2_001)]
    assert (await _sync(client, me, too_many)).status_code == 422
    # 번호 한 개가 32자를 넘으면 서비스에 닿기 전에 422 (2026-10-31).
    assert (await _sync(client, me, ["0" * 33])).status_code == 422
    assert (await _sync(client, me, ["0" * 32])).status_code == 200


async def _follows(follower: str, followee: str) -> bool:
    async with get_db() as db:
        return await relationships.follows(db, follower, followee)


async def test_removed_rejected_or_cancelled_people_are_not_added_again(client, monkeypatch):
    """(2026-10-31) 삭제 · 거절 · 취소는 Follow 행만 지운다 — 다음 날 맞추기가 되살리면 안 된다."""
    monkeypatch.setattr(realtime_manager, "push_friend_request", _Spy())
    await _register(client, "ctagme", "나", "01000003041")
    await _register(client, "ctagfr", "지울 친구", "01000003042")
    await _register(client, "ctagcx", "취소할 사람", "01000003043")
    await _register(client, "ctagpv", "거절할 비공개", "01000003044")
    priv = await _login(client, "ctagpv")
    assert (
        await client.patch("/me/privacy", json={"is_private": True}, headers=_auth(priv))
    ).status_code == 200
    me = await _login(client, "ctagme")
    phones = ["01000003042", "01000003043", "01000003044", "01000003045"]

    first = (await _sync(client, me, phones)).json()
    assert sorted(a["username"] for a in first["added"]) == ["ctagcx", "ctagfr", "ctagpv"]

    # 친구 삭제 · 추가 취소 · 비공개 상대의 거절.
    assert (await client.delete("/friends/ctagfr", headers=_auth(me))).status_code == 200
    assert (await client.delete("/follows/ctagcx", headers=_auth(me))).status_code == 200
    rejected = await client.post(
        "/friends/requests/follow-ctagme-ctagpv/reject", headers=_auth(priv)
    )
    assert rejected.status_code == 200, rejected.text
    for target in ("ctagfr", "ctagcx", "ctagpv"):
        assert not await _follows("ctagme", target)

    # 그 사이 연락처에 있던 번호로 새로 가입한 사람은 추가된다.
    await _register(client, "ctagnew", "새로 가입", "01000003045")
    again = (await _sync(client, me, phones)).json()
    assert [a["username"] for a in again["added"]] == ["ctagnew"]
    assert again["already"] == 3
    assert again["matched"] == 4
    for target in ("ctagfr", "ctagcx", "ctagpv"):
        assert not await _follows("ctagme", target)

    # 직접 누르는 추가는 예전처럼 된다(기록이 막지 않는다).
    assert (await _request(client, me, "ctagfr")).status_code == 200
    assert await _follows("ctagme", "ctagfr")


async def test_already_followed_people_are_remembered_too(client, monkeypatch):
    """직접 추가해 둔 사람도 첫 맞추기에서 기록한다 — 나중에 지우면 맞추기가 되살리지 않는다."""
    monkeypatch.setattr(realtime_manager, "push_friend_request", _Spy())
    await _register(client, "ctremme", "나", "01000003051")
    await _register(client, "ctremb", "직접 추가", "01000003052")
    me = await _login(client, "ctremme")
    assert (await _request(client, me, "ctremb")).status_code == 200
    first = (await _sync(client, me, ["01000003052"])).json()
    assert first == {"matched": 1, "added": [], "already": 1, "truncated": False}
    assert (await client.delete("/follows/ctremb", headers=_auth(me))).status_code == 200
    again = (await _sync(client, me, ["01000003052"])).json()
    assert again["added"] == []
    assert not await _follows("ctremme", "ctremb")


async def test_handle_equal_to_another_username_does_not_break_sync(client, monkeypatch):
    """(2026-10-31) 누군가의 handle 이 찾은 사람의 username 과 같아도 500 이 아니다 — 번호로 찾은
    행을 그대로 쓴다(예전엔 username 으로 다시 찾다가 두 행이 걸려 MultipleResultsFound)."""
    monkeypatch.setattr(realtime_manager, "push_friend_request", _Spy())
    await _register(client, "cthdme", "나", "01000003061")
    await _register(client, "cthdx", "엑스", "01000003062")
    await _verify_phone(client, "01000003063")
    clash = await client.post(
        "/register",
        json={
            "username": "cthdy",
            "password": "pw",
            "nickname": "와이",
            "phone": "01000003063",
            "handle": "cthdx",
        },
    )
    assert clash.status_code == 200, clash.text
    me = await _login(client, "cthdme")
    resp = await _sync(client, me, ["01000003062"])
    assert resp.status_code == 200, resp.text
    assert [a["username"] for a in resp.json()["added"]] == ["cthdx"]


async def test_one_failing_target_does_not_fail_the_whole_sync(client, monkeypatch):
    monkeypatch.setattr(realtime_manager, "push_friend_request", _Spy())
    await _register(client, "ctfailme", "나", "01000003071")
    await _register(client, "ctfaila", "실패", "01000003072")
    await _register(client, "ctfailb", "성공", "01000003073")
    original = realtime_manager._add_follow

    async def flaky(username, target_user, *, push):
        if target_user.username == "ctfaila":
            raise RuntimeError("boom")
        return await original(username, target_user, push=push)

    monkeypatch.setattr(realtime_manager, "_add_follow", flaky)
    me = await _login(client, "ctfailme")
    resp = await _sync(client, me, ["01000003072", "01000003073"])
    assert resp.status_code == 200, resp.text
    assert [a["username"] for a in resp.json()["added"]] == ["ctfailb"]


async def test_concurrent_duplicate_add_maps_to_already(client, monkeypatch):
    """(2026-10-31) "이미 있나" 확인과 INSERT 사이에 같은 추가가 먼저 들어가면 유니크 인덱스가
    막는다 — 500(IntegrityError) 대신 already 로 답한다."""
    monkeypatch.setattr(realtime_manager, "push_friend_request", _Spy())
    await _register(client, "ctraceme", "나", "01000003081")
    await _register(client, "ctraceb", "상대", "01000003082")
    original = relationships.follows
    raced = {"done": False}

    async def follows_with_race(db, follower, followee):
        # 확인이 끝난 직후 · INSERT 직전 자리 — 다른 요청이 먼저 넣은 것처럼 만든다.
        if not raced["done"] and (follower, followee) == ("ctraceb", "ctraceme"):
            raced["done"] = True
            async with get_db() as other:
                other.add(Follow(follower_username="ctraceme", followee_username="ctraceb"))
        return await original(db, follower, followee)

    monkeypatch.setattr(relationships, "follows", follows_with_race)
    me = await _login(client, "ctraceme")
    resp = await _request(client, me, "ctraceb")
    assert resp.status_code == 200, resp.text
    assert raced["done"] is True
    assert resp.json()["status"] == "already"
    async with get_db() as db:
        rows = (
            await db.execute(
                select(Follow).where(
                    Follow.follower_username == "ctraceme", Follow.followee_username == "ctraceb"
                )
            )
        ).all()
    assert len(rows) == 1


async def test_partial_budget_checks_what_is_left_and_says_truncated(client, monkeypatch):
    """(2026-10-31) 번호 한도가 조금 남았으면 보낸 순서대로 남은 만큼만 확인하고 truncated 를
    싣는다(예전엔 통째로 429 라 5000개 넘는 연락처의 뒷부분은 영영 맞춰지지 않았다)."""
    monkeypatch.setattr(realtime_manager, "push_friend_request", _Spy())
    monkeypatch.setattr(friends_module, "CONTACT_SYNC_MAX_NUMBERS_PER_DAY", 3)
    await _register(client, "cttrme", "나", "01000003091")
    await _register(client, "cttra", "앞", "01000003092")
    await _register(client, "cttrb", "뒤", "01000003093")
    me = await _login(client, "cttrme")

    first = (await _sync(client, me, ["01000003094", "01000003095"])).json()
    assert first == {"matched": 0, "added": [], "already": 0, "truncated": False}
    # 남은 한도 1 — 앞의 번호만 확인한다.
    second = await _sync(client, me, ["01000003092", "01000003093"])
    assert second.status_code == 200, second.text
    assert second.json()["truncated"] is True
    assert [a["username"] for a in second.json()["added"]] == ["cttra"]
    # 한도가 다 찼다 — 429.
    assert (await _sync(client, me, ["01000003093"])).status_code == 429


def test_budget_grants_what_is_left():
    budget = ContactSyncBudget()
    assert budget.take("u", 4_000) == 4_000
    assert budget.take("u", 2_000) == 1_000
    assert budget.take("u", 1) is None
    # 빈 부름은 번호 한도와 상관없이 부름 횟수만 센다.
    assert budget.take("u", 0) == 0
    # 다른 사람은 따로 센다.
    assert budget.take("v", 2_000) == 2_000


async def test_overseas_mobile_numbers_are_matched_in_e164(client, monkeypatch):
    """(2026-12-22) 해외 휴대폰 — 앱이 E.164(+국가번호)로 보내면 같은 꼴로 저장된 가입자를 찾는다.

    가입자 번호는 DB 에 직접 넣는다 — 미국 번호 가입이 저장하는 꼴(``+1…``)과 같다(`test_us_phone_auth.py`).
    """
    monkeypatch.setattr(realtime_manager, "push_friend_request", _Spy())
    await _register(client, "ctusme", "나", "01000003071")
    await _register(client, "ctusfr", "미국 친구", "01000003072")
    async with get_db() as db:
        user = (await db.execute(select(User).where(User.username == "ctusfr"))).scalar_one()
        user.phone = "+14155552671"
    me = await _login(client, "ctusme")

    resp = await _sync(
        client,
        me,
        # 공백 · 하이픈이 섞여도, 같은 번호가 두 번 와도 하나로 맞춘다. +82 유선 · 꼴이 틀린 값은 버린다.
        ["+1 415-555-2671", "+14155552671", "+82 2 123 4567", "+0123456789", "+1 555"],
    )
    assert resp.status_code == 200, resp.text
    await _settle()
    body = resp.json()
    assert [a["username"] for a in body["added"]] == ["ctusfr"]
    assert body["matched"] == 1


def test_normalize_contact_phone():
    from binu_server.services.phone_verification import normalize_contact_phone

    # 한국 휴대폰은 지금처럼 010 꼴.
    assert normalize_contact_phone("010-1234-5678") == "01012345678"
    assert normalize_contact_phone("+82 10 1234 5678") == "01012345678"
    # 해외는 E.164.
    assert normalize_contact_phone("+1 (415) 555-2671") == "+14155552671"
    assert normalize_contact_phone("+44 7911 123456") == "+447911123456"
    # 버리는 것: 한국 유선, 국가번호 없는 해외 번호(앱이 붙여 보낸다), 0 으로 시작하는 국가번호, 너무 짧거나 긴 값.
    assert normalize_contact_phone("+82 2 123 4567") is None
    assert normalize_contact_phone("02-123-4567") is None
    assert normalize_contact_phone("(415) 555-2671") is None
    assert normalize_contact_phone("+0123456789") is None
    assert normalize_contact_phone("+1 555") is None
    assert normalize_contact_phone("+1234567890123456") is None
    assert normalize_contact_phone("") is None
