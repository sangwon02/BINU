"""휴대폰 번호 + 인증번호 로그인·가입 — `/auth/phone/*` HTTP 계약 (2026-10-27).

새 앱은 비밀번호 없이 들어온다:
  1. ``/auth/phone/request`` — 번호로 인증번호 발송(가입 여부와 상관없이 같은 응답)
  2. ``/auth/phone/verify`` — 계정이 있으면 LOGGED_IN(토큰), 없으면 SIGNUP_REQUIRED(가입 티켓)
  3. ``/auth/phone/signup`` — 가입 티켓 + 이름(+선택 @아이디)으로 계정 생성 → 토큰

여기서 핀 고정하는 것:
  - 인증번호가 유일한 로그인 수단이라 생긴 스로틀(쿨다운 지속 · 시간당 발송 상한 ·
    오입력 잠금 'retry in {n}s'). 구 경로도 2026-10-29 부터 스로틀을 묻지만 오입력 상한은
    따로(SMS_LEGACY_MAX_FAILS_PER_HOUR)다 — 구 경로 시나리오는 test_sms_auth.py ·
    test_auth_recovery.py 가 본다
  - 로그인은 `/login/verify` 와 같은 단일 세션 정책(세대 +1 → 두 소켓 레지스트리 끊기)
  - purpose 격리 — 휴대폰 로그인 코드로 구 가입·로그인 게이트가 열리지 않고, 반대도 같다
  - 휴대폰 가입 계정은 구 `/login` 을 어떤 비밀번호로도 통과하지 못한다
  - 실패 문구 — 앱의 한국어 매퍼가 substring 으로 매칭하므로 계약이다

test_auth_endpoints.py 와 같은 SMS mock 하니스를 쓴다(dev_code 가 응답에 실려 온다).
"""

import os

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from binu_server.api.deps import JWT_EXPIRE_MIN, SESSION_SUPERSEDED_DETAIL, manager, verify_token
from binu_server.api.routers import auth as auth_router
from binu_server.db import models
from binu_server.security.passwords import BcryptPasswordHasher
from binu_server.services import phone_verification as pv
from binu_server.services.auth_tickets import SIGNUP_TICKET_TTL_SEC, signup_tickets
from binu_server.services.phone_verification import store as phone_store
from binu_server.services.profile_validation import validate_handle, validate_nickname
from binu_server.services.sms import SmsSender

from .test_auth_endpoints import login, register, verify_phone

# 로그인·가입 성공 응답의 키 — `/login/verify` 응답에 status 만 더한 모양이다.
SESSION_KEYS = {
    "status",
    "access_token",
    "token_type",
    "expires_in_minutes",
    "username",
    "nickname",
    "handle",
}

# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


class FakeClock:
    def __init__(self) -> None:
        self.t = 1_000_000.0

    def __call__(self) -> float:
        return self.t

    def advance(self, seconds: float) -> None:
        self.t += seconds


@pytest.fixture
def clock(monkeypatch):
    """인증 스토어와 가입 티켓 스토어의 시계를 가짜로 바꾼다(쿨다운·창·TTL 을 건너뛴다)."""
    fake = FakeClock()
    monkeypatch.setattr(phone_store, "_time", fake)
    monkeypatch.setattr(signup_tickets, "_time", fake)
    return fake


def _bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _wrong(code: str) -> str:
    """확실히 틀린 인증번호."""
    return "000000" if code != "000000" else "111111"


async def _request_code(client, phone: str) -> str:
    resp = await client.post("/auth/phone/request", json={"phone": phone})
    assert resp.status_code == 200, resp.text
    return resp.json()["dev_code"]  # mock 모드에서만 노출


async def _verify(client, phone: str, code: str):
    return await client.post("/auth/phone/verify", json={"phone": phone, "code": code})


async def _phone_auth(client, phone: str) -> dict:
    """발송 → 확인까지 마치고 확인 응답 body 를 돌려준다."""
    code = await _request_code(client, phone)
    resp = await _verify(client, phone, code)
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _signup_ticket(client, phone: str) -> str:
    body = await _phone_auth(client, phone)
    assert body["status"] == "SIGNUP_REQUIRED", body
    return body["signup_ticket"]


async def _signup(client, ticket: str, *, nickname="새 친구", handle=None, terms_agreed=True):
    payload = {"signup_ticket": ticket, "nickname": nickname, "terms_agreed": terms_agreed}
    if handle is not None:
        payload["handle"] = handle
    return await client.post("/auth/phone/signup", json=payload)


async def _users(client) -> list:
    async with client.session_factory() as db:
        return (await db.execute(select(models.User))).scalars().all()


# --------------------------------------------------------------------------- #
# POST /auth/phone/request
# --------------------------------------------------------------------------- #


async def test_request_invalid_number_is_400(client):
    for phone in ("02-123-4567", "12345", ""):
        resp = await client.post("/auth/phone/request", json={"phone": phone})
        assert resp.status_code == 400, phone
        assert resp.json() == {"detail": "invalid phone number"}


async def test_request_does_not_reveal_whether_number_is_registered(client):
    # 응답이 갈리면 번호만 넣어 보며 가입 여부를 캐낼 수 있다(계정 열거).
    await register(client, "alice", "pw", "01000000001")
    known = await client.post("/auth/phone/request", json={"phone": "01000000001"})
    unknown = await client.post("/auth/phone/request", json={"phone": "01000000002"})
    assert known.status_code == unknown.status_code == 200
    for body in (known.json(), unknown.json()):
        assert set(body) == {"status", "expires_in_sec", "dev_code"}
        assert body["status"] == "SENT"
        assert body["expires_in_sec"] == pv.CODE_TTL_SEC


async def test_request_hides_dev_code_without_flag(client, monkeypatch):
    # 플래그 없는 배포(= fail-closed sender)는 인증번호를 응답에 싣지 않는다 — 이 경로에선
    # 인증번호가 곧 계정이라 특히 중요하다.
    monkeypatch.setattr(auth_router, "sms_sender", SmsSender(mode="mock", expose_dev_code=False))
    resp = await client.post("/auth/phone/request", json={"phone": "01000000003"})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"status": "SENT", "expires_in_sec": pv.CODE_TTL_SEC}


async def test_request_resend_cooldown_is_429(client):
    await _request_code(client, "01000000004")
    again = await client.post("/auth/phone/request", json={"phone": "010-0000-0004"})
    assert again.status_code == 429
    detail = again.json()["detail"]
    # 문구는 기존 쿨다운과 같다 — 앱 매퍼가 'resend available in' 으로 매칭한다.
    assert detail.startswith("resend available in ") and detail.endswith("s")


async def test_request_cooldown_survives_successful_verify(client):
    phone = "01000000005"
    await _phone_auth(client, phone)
    again = await client.post("/auth/phone/request", json={"phone": phone})
    assert again.status_code == 429
    assert again.json()["detail"].startswith("resend available in ")

    # 구 가입 경로는 예전 그대로 — 인증 성공으로 코드가 지워지면 곧바로 다시 받을 수 있다.
    await verify_phone(client, phone)
    old = await client.post("/auth/sms/request", json={"phone": phone})
    assert old.status_code == 200, old.text


async def test_request_hourly_cap(client, clock):
    phone = "01000000006"
    for _ in range(pv.MAX_SENDS_PER_HOUR):
        await _request_code(client, phone)
        clock.advance(pv.RESEND_COOLDOWN_SEC)

    capped = await client.post("/auth/phone/request", json={"phone": phone})
    assert capped.status_code == 429
    # 가장 오래된 발송이 1시간 창을 벗어날 때까지 기다려야 한다.
    wait = pv.THROTTLE_WINDOW_SEC - pv.MAX_SENDS_PER_HOUR * pv.RESEND_COOLDOWN_SEC
    assert capped.json() == {"detail": f"resend available in {wait}s"}

    clock.advance(wait)
    await _request_code(client, phone)


# --------------------------------------------------------------------------- #
# POST /auth/phone/verify
# --------------------------------------------------------------------------- #


async def test_verify_existing_account_logs_in_and_supersedes_old_session(client, monkeypatch):
    reg = await register(client, "alice", "pw", "01000000011", nickname="앨리스")
    old_token = await login(client, "alice")  # 구 앱 기기의 로그인

    dropped: list[tuple[str, int | None]] = []

    async def _record_disconnect(username: str) -> None:
        # 끊는 순간의 DB 세대를 함께 남긴다 — 세대를 먼저 올렸는지(순서) 확인한다.
        dropped.append((username, await manager.get_session_epoch(username)))

    monkeypatch.setattr(manager, "disconnect_all_sessions", _record_disconnect)
    monkeypatch.setattr(auth_router, "disconnect_normal_e2ee_sockets", _record_disconnect)

    body = await _phone_auth(client, "010-0000-0011")

    assert set(body) == SESSION_KEYS
    assert body["status"] == "LOGGED_IN"
    assert body["username"] == "alice"
    assert body["nickname"] == "앨리스"
    assert body["handle"] == reg.json()["handle"]
    assert body["token_type"] == "bearer"
    assert body["expires_in_minutes"] == JWT_EXPIRE_MIN
    claims = verify_token(body["access_token"])
    assert claims["sub"] == "alice"
    # 두 소켓 레지스트리(레거시 /ws · 정상채팅)를 모두 끊고, 끊을 때는 이미 새 세대다.
    assert dropped == [("alice", claims["ses"]), ("alice", claims["ses"])]

    stale = await client.get("/friends", headers=_bearer(old_token))
    assert stale.status_code == 401
    assert stale.json() == {"detail": SESSION_SUPERSEDED_DETAIL}
    me = await client.get("/me", headers=_bearer(body["access_token"]))
    assert me.status_code == 200, me.text
    assert me.json()["username"] == "alice"


async def test_old_login_supersedes_phone_login_token(client):
    # 반대 방향 — 구 앱에서 로그인하면 새 앱 기기가 끊긴다.
    await register(client, "bobby", "pw", "01000000012")
    body = await _phone_auth(client, "01000000012")
    assert body["status"] == "LOGGED_IN"

    await login(client, "bobby")

    stale = await client.get("/friends", headers=_bearer(body["access_token"]))
    assert stale.status_code == 401
    assert stale.json() == {"detail": SESSION_SUPERSEDED_DETAIL}


async def test_verify_uses_canonical_username_for_legacy_rows(client):
    # 대문자가 섞인 레거시 행 — 토큰 sub 와 응답 username 은 DB 저장값이어야 한다.
    async with client.session_factory() as db:
        db.add(
            models.User(
                username="LegacyBob", password="x", nickname="밥", phone="01000000013", handle=None
            )
        )
        await db.commit()

    body = await _phone_auth(client, "01000000013")

    assert body["status"] == "LOGGED_IN"
    assert body["username"] == "LegacyBob"
    assert body["nickname"] == "밥"
    assert body["handle"] is None
    assert verify_token(body["access_token"])["sub"] == "LegacyBob"
    me = await client.get("/me", headers=_bearer(body["access_token"]))
    assert me.status_code == 200, me.text


async def test_verify_new_number_returns_signup_ticket(client):
    phone = "01000000014"
    code = await _request_code(client, phone)
    resp = await _verify(client, phone, code)
    assert resp.status_code == 200, resp.text
    body = resp.json()

    assert set(body) == {"status", "signup_ticket", "expires_in_sec", "suggested_handle"}
    assert body["status"] == "SIGNUP_REQUIRED"
    assert isinstance(body["signup_ticket"], str) and body["signup_ticket"]
    assert body["expires_in_sec"] == SIGNUP_TICKET_TTL_SEC
    assert body["suggested_handle"].startswith("user_")
    assert validate_handle(body["suggested_handle"]) == body["suggested_handle"]
    # 계정은 아직 없다 — 가입 단계에서 이름을 받아야 만든다.
    assert await _users(client) == []
    # 인증은 1회용 — 같은 코드로 다시 확인할 수 없다.
    again = await _verify(client, phone, code)
    assert again.status_code == 404
    assert again.json() == {"detail": "no verification in progress"}


async def test_verify_error_strings_match_sms_verify(client, clock, monkeypatch):
    # 잠금과 섞이지 않게 실패 상한을 넉넉히 둔다(잠금은 아래 테스트가 따로 본다).
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", 100)
    phone = "01000000015"

    no_code = await _verify(client, phone, "123456")
    assert no_code.status_code == 404
    assert no_code.json() == {"detail": "no verification in progress"}

    code = await _request_code(client, phone)
    wrong = await _verify(client, phone, _wrong(code))
    assert wrong.status_code == 400
    assert wrong.json() == {"detail": "code mismatch"}

    clock.advance(pv.CODE_TTL_SEC + 1)
    expired = await _verify(client, phone, code)
    assert expired.status_code == 410
    assert expired.json() == {"detail": "code expired"}

    code = await _request_code(client, phone)
    for _ in range(pv.MAX_ATTEMPTS - 1):
        resp = await _verify(client, phone, _wrong(code))
        assert resp.json() == {"detail": "code mismatch"}
    too_many = await _verify(client, phone, _wrong(code))
    assert too_many.status_code == 429
    assert too_many.json() == {"detail": "too many attempts"}


async def test_verify_locks_after_max_fails_across_codes(client, clock, monkeypatch):
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", pv.MAX_ATTEMPTS + 2)
    phone = "01000000016"

    code = await _request_code(client, phone)
    for _ in range(pv.MAX_ATTEMPTS):
        resp = await _verify(client, phone, _wrong(code))
    assert resp.json() == {"detail": "too many attempts"}

    # 코드를 새로 받아도 오입력 기록은 이어진다.
    clock.advance(pv.RESEND_COOLDOWN_SEC)
    code = await _request_code(client, phone)
    resp = await _verify(client, phone, _wrong(code))
    assert resp.status_code == 400
    assert resp.json() == {"detail": "code mismatch"}

    # 상한을 채운 오입력은 'code mismatch' 가 아니라 곧바로 잠금을 알린다. 첫 코드의
    # 오입력들이 1시간 창을 벗어날 때까지를 알려 주고, 코드별 시도 초과("too many
    # attempts")와 문구가 다르다.
    unlock_in = pv.THROTTLE_WINDOW_SEC - pv.RESEND_COOLDOWN_SEC
    reached = await _verify(client, phone, _wrong(code))
    assert reached.status_code == 429
    assert reached.json() == {"detail": f"too many attempts, retry in {unlock_in}s"}

    # 잠긴 뒤로는 맞는 코드도 받지 않는다.
    locked = await _verify(client, phone, code)
    assert locked.status_code == 429
    assert locked.json() == {"detail": f"too many attempts, retry in {unlock_in}s"}

    # 잠긴 동안은 쿨다운이 지나도 발송하지 않는다 — 보내 봐야 맞는 코드도 거절된다.
    clock.advance(pv.RESEND_COOLDOWN_SEC)
    unlock_in -= pv.RESEND_COOLDOWN_SEC
    sends_before = len(phone_store._throttles[(pv.PURPOSE_PHONE_AUTH, phone)].sends)
    refused = await client.post("/auth/phone/request", json={"phone": phone})
    assert refused.status_code == 429
    assert refused.json() == {"detail": f"resend available in {unlock_in}s"}
    assert len(phone_store._throttles[(pv.PURPOSE_PHONE_AUTH, phone)].sends) == sends_before
    locked = await _verify(client, phone, code)
    assert locked.json() == {"detail": f"too many attempts, retry in {unlock_in}s"}

    # 잠금은 휴대폰 로그인 목적에만 걸린다 — 구 가입 인증은 그대로 통과한다.
    await verify_phone(client, phone)

    # 첫 코드의 오입력들이 1시간 창을 벗어나면 풀린다.
    clock.advance(unlock_in)
    body = await _phone_auth(client, phone)
    assert body["status"] == "SIGNUP_REQUIRED"


async def test_verify_lock_is_reported_on_the_attempt_that_reaches_it(client, clock, monkeypatch):
    # 코드당 5회 · 시간당 10회일 때(2026-10-29 전 기본값) — 상한이 두 번째 코드에서 찰 때도
    # 잠금을 그 시도에서 알린다. 환경변수로 바뀌어 있어도 이 시나리오를 본다.
    monkeypatch.setattr(pv, "MAX_ATTEMPTS", 5)
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", 10)
    phone = "01000000019"

    # 첫 코드 5회 오입력 — 아직 잠기지 않았으니 코드별 시도 초과 그대로("다시 받아 주세요").
    code = await _request_code(client, phone)
    for _ in range(4):
        resp = await _verify(client, phone, _wrong(code))
        assert resp.status_code == 400
        assert resp.json() == {"detail": "code mismatch"}
    resp = await _verify(client, phone, _wrong(code))
    assert resp.status_code == 429
    assert resp.json() == {"detail": "too many attempts"}

    # 재발송 → 4회 오입력(누적 9회)까지는 평범한 오입력이다.
    clock.advance(pv.RESEND_COOLDOWN_SEC)
    code = await _request_code(client, phone)
    for _ in range(4):
        resp = await _verify(client, phone, _wrong(code))
        assert resp.status_code == 400
        assert resp.json() == {"detail": "code mismatch"}

    # 10번째 — 코드별 시도 초과와 번호 잠금이 겹친다. 잠금을 말해야 앱이 "다시 받아 주세요"
    # 대신 기다리라고 안내한다(재발송은 어차피 잠금으로 거절된다).
    unlock_in = pv.THROTTLE_WINDOW_SEC - pv.RESEND_COOLDOWN_SEC
    tenth = await _verify(client, phone, _wrong(code))
    assert tenth.status_code == 429
    assert tenth.json() == {"detail": f"too many attempts, retry in {unlock_in}s"}

    # 같은 대기 시간이 재발송 요청에도 이어진다.
    refused = await client.post("/auth/phone/request", json={"phone": phone})
    assert refused.status_code == 429
    assert refused.json() == {"detail": f"resend available in {unlock_in}s"}


def test_phone_auth_fail_cap_defaults_to_five():
    # 2026-10-29: 휴대폰 로그인도 구 경로처럼 1시간에 5번까지만 틀릴 수 있다.
    if "SMS_MAX_FAILS_PER_HOUR" not in os.environ:
        assert pv.MAX_FAILS_PER_HOUR == 5


async def test_default_caps_lock_on_the_fifth_wrong_code(client, clock, monkeypatch):
    # 기본값(코드당 5회 · 시간당 5회) — 첫 코드의 5번째 오입력이 곧 번호 잠금이다. 앱이 "다시
    # 받아 주세요" 가 아니라 기다리라고 안내하도록 잠금 문구로 답하고, 재발송도 같은 시간만큼 막는다.
    monkeypatch.setattr(pv, "MAX_ATTEMPTS", 5)
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", 5)
    phone = "01000000017"
    code = await _request_code(client, phone)
    for _ in range(4):
        resp = await _verify(client, phone, _wrong(code))
        assert resp.status_code == 400
        assert resp.json() == {"detail": "code mismatch"}
    fifth = await _verify(client, phone, _wrong(code))
    assert fifth.status_code == 429
    assert fifth.json() == {"detail": f"too many attempts, retry in {pv.THROTTLE_WINDOW_SEC}s"}

    clock.advance(pv.RESEND_COOLDOWN_SEC)
    unlock_in = pv.THROTTLE_WINDOW_SEC - pv.RESEND_COOLDOWN_SEC
    refused = await client.post("/auth/phone/request", json={"phone": phone})
    assert refused.status_code == 429
    assert refused.json() == {"detail": f"resend available in {unlock_in}s"}

    # 창이 지나면 다시 받아 로그인 · 가입을 이어 갈 수 있다.
    clock.advance(unlock_in)
    code = await _request_code(client, phone)
    ok = await _verify(client, phone, code)
    assert ok.status_code == 200, ok.text


async def test_non_ascii_code_is_mismatch_not_500(client):
    # 전각 숫자 붙여넣기 등 — 예전엔 compare_digest 가 TypeError 를 던져 500 이었다.
    phone = "01000000018"
    await _request_code(client, phone)
    for code in ("１２３４５６", "일이삼사오육"):
        resp = await _verify(client, phone, code)
        assert resp.status_code == 400, resp.text
        assert resp.json() == {"detail": "code mismatch"}
    # 짝 없는 서로게이트(JSON "\ud800")도 encode 에서 터지지 않는다.
    raw = await client.post(
        "/auth/phone/verify",
        content=b'{"phone": "%s", "code": "\\ud800"}' % phone.encode(),
        headers={"Content-Type": "application/json"},
    )
    assert raw.status_code == 400, raw.text
    assert raw.json() == {"detail": "code mismatch"}

    # 구 /auth/sms/verify 도 같은 비교를 탄다 — 500 이던 것이 문서대로 400 이 된다.
    req = await client.post("/auth/sms/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    old = await client.post("/auth/sms/verify", json={"phone": phone, "code": "１２３４５６"})
    assert old.status_code == 400, old.text
    assert old.json() == {"detail": "code mismatch"}


async def test_old_sms_endpoints_use_legacy_fail_cap_not_phone_auth_cap(client, clock, monkeypatch):
    # 구 /auth/sms/* 는 휴대폰 로그인 오입력 상한이 아니라 구 목적 상한을 본다(2026-10-29).
    # 시간당 발송 상한은 모든 목적에 같다.
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", 1)
    monkeypatch.setattr(pv, "LEGACY_MAX_FAILS_PER_HOUR", 3)
    monkeypatch.setattr(pv, "MAX_SENDS_PER_HOUR", 1)
    phone = "01000000017"

    req = await client.post("/auth/sms/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    code = req.json()["dev_code"]
    # 휴대폰 로그인 상한(1회)이었다면 첫 오입력에 잠겼다.
    for _ in range(2):
        bad = await client.post("/auth/sms/verify", json={"phone": phone, "code": _wrong(code)})
        assert bad.status_code == 400
        assert bad.json() == {"detail": "code mismatch"}
    ok = await client.post("/auth/sms/verify", json={"phone": phone, "code": code})
    assert ok.json() == {"verified": True}
    # 성공으로 쿨다운은 풀렸지만 시간당 발송 상한(1회)에 걸린다 — 구 앱이 아는 문구 그대로.
    again = await client.post("/auth/sms/request", json={"phone": phone})
    assert again.status_code == 429, again.text
    assert again.json() == {"detail": f"resend available in {pv.THROTTLE_WINDOW_SEC}s"}
    # 발송 기록은 목적별이다 — 같은 번호의 휴대폰 로그인 발송은 그대로 나간다.
    await _request_code(client, phone)


# --------------------------------------------------------------------------- #
# purpose 격리
# --------------------------------------------------------------------------- #


async def test_phone_auth_code_does_not_open_register_or_login_gates(client):
    phone = "01000000021"
    await register(client, "alice", "pw", phone)
    start = await client.post("/login", json={"username": "alice", "password": "pw"})
    ticket = start.json()["ticket"]
    code = await _request_code(client, phone)

    # 휴대폰 로그인 코드를 구 가입 검증 · 구 로그인 2단계에 들이밀어도 통하지 않는다.
    leaked = await client.post("/auth/sms/verify", json={"phone": phone, "code": code})
    assert leaked.status_code == 404
    assert leaked.json() == {"detail": "no verification in progress"}
    leaked_login = await client.post("/login/verify", json={"ticket": ticket, "code": code})
    assert leaked_login.status_code == 404
    assert leaked_login.json() == {"detail": "no verification in progress"}

    # 휴대폰 로그인을 끝까지 통과해도 구 가입 게이트는 닫혀 있다.
    done = await _verify(client, phone, code)
    assert done.json()["status"] == "LOGGED_IN"
    reg = await client.post(
        "/register", json={"username": "mallory", "password": "pw", "phone": phone}
    )
    assert reg.status_code == 403
    assert reg.json() == {"detail": "phone not verified"}

    # 계정 없는 번호도 마찬가지 — 가입 티켓을 받아도 구 /register 는 열리지 않는다.
    await _signup_ticket(client, "01000000022")
    reg = await client.post(
        "/register", json={"username": "mallory", "password": "pw", "phone": "01000000022"}
    )
    assert reg.status_code == 403
    assert reg.json() == {"detail": "phone not verified"}


async def test_register_and_login_codes_do_not_open_phone_auth(client):
    phone = "01000000023"
    req = await client.post("/auth/sms/request", json={"phone": phone})
    register_code = req.json()["dev_code"]
    leaked = await _verify(client, phone, register_code)
    assert leaked.status_code == 404
    assert leaked.json() == {"detail": "no verification in progress"}
    # 구 가입 인증을 끝내도 휴대폰 로그인 검증은 열리지 않는다.
    ok = await client.post("/auth/sms/verify", json={"phone": phone, "code": register_code})
    assert ok.status_code == 200, ok.text
    assert (await _verify(client, phone, register_code)).status_code == 404

    other = "01000000024"
    await register(client, "bobby", "pw", other)
    start = await client.post("/login", json={"username": "bobby", "password": "pw"})
    sms = await client.post("/login/sms/request", json={"ticket": start.json()["ticket"]})
    login_code = sms.json()["dev_code"]
    leaked = await _verify(client, other, login_code)
    assert leaked.status_code == 404
    assert leaked.json() == {"detail": "no verification in progress"}


# --------------------------------------------------------------------------- #
# POST /auth/phone/signup
# --------------------------------------------------------------------------- #


async def test_signup_creates_account_with_auto_handle(client):
    phone = "01000000031"
    ticket = await _signup_ticket(client, phone)

    resp = await _signup(client, ticket, nickname="  새 친구  ")

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == SESSION_KEYS
    assert body["status"] == "CREATED"
    # 아이디 · @아이디 모두 서버가 만든다 — 번호를 아이디로 쓰지 않는다.
    assert body["username"].startswith("u") and body["username"] != phone
    assert body["handle"].startswith("user_")
    assert body["nickname"] == "새 친구"
    assert body["expires_in_minutes"] == JWT_EXPIRE_MIN
    me = await client.get("/me", headers=_bearer(body["access_token"]))
    assert me.status_code == 200, me.text
    assert me.json()["username"] == body["username"]
    assert me.json()["handle"] == body["handle"]
    assert me.json()["nickname"] == "새 친구"
    assert me.json()["phone"] == phone

    # 티켓은 1회용이다.
    again = await _signup(client, ticket)
    assert again.status_code == 404
    assert again.json() == {"detail": "invalid or expired ticket"}
    assert len(await _users(client)) == 1


async def test_signup_with_custom_handle(client):
    ticket = await _signup_ticket(client, "01000000032")
    resp = await _signup(client, ticket, handle="my.handle")
    assert resp.status_code == 200, resp.text
    assert resp.json()["handle"] == "my.handle"


async def test_signup_blank_handle_means_auto(client):
    ticket = await _signup_ticket(client, "01000000033")
    resp = await _signup(client, ticket, handle="   ")
    assert resp.status_code == 200, resp.text
    assert resp.json()["handle"].startswith("user_")


async def test_signup_taken_handle_is_409_and_ticket_survives(client):
    first = await _signup_ticket(client, "01000000034")
    assert (await _signup(client, first, handle="taken.one")).status_code == 200

    ticket = await _signup_ticket(client, "01000000035")
    taken = await _signup(client, ticket, handle="taken.one")
    assert taken.status_code == 409
    assert taken.json() == {"detail": "handle already taken"}

    retry = await _signup(client, ticket, handle="free.one")
    assert retry.status_code == 200, retry.text
    assert retry.json()["status"] == "CREATED"
    assert retry.json()["handle"] == "free.one"


async def test_signup_invalid_handle_is_400_with_reason_and_ticket_survives(client):
    ticket = await _signup_ticket(client, "01000000036")
    for handle in ("Bad", "a..b", ".dot"):
        resp = await _signup(client, ticket, handle=handle)
        assert resp.status_code == 400, handle
        with pytest.raises(ValueError) as exc:
            validate_handle(handle)
        assert resp.json() == {"detail": str(exc.value)}

    ok = await _signup(client, ticket)
    assert ok.status_code == 200, ok.text


async def test_signup_invalid_nickname_is_400_and_ticket_survives(client):
    ticket = await _signup_ticket(client, "01000000037")
    for nickname in ("", "   ", "가" * 31):
        resp = await _signup(client, ticket, nickname=nickname)
        assert resp.status_code == 400, nickname
        with pytest.raises(ValueError) as exc:
            validate_nickname(nickname)
        assert resp.json() == {"detail": str(exc.value)}
    assert await _users(client) == []

    ok = await _signup(client, ticket, nickname="가" * 30)
    assert ok.status_code == 200, ok.text


async def test_signup_requires_terms(client):
    ticket = await _signup_ticket(client, "01000000038")
    missing = await client.post(
        "/auth/phone/signup", json={"signup_ticket": ticket, "nickname": "이름"}
    )
    assert missing.status_code == 400
    assert missing.json() == {"detail": "terms not agreed"}
    refused = await _signup(client, ticket, terms_agreed=False)
    assert refused.status_code == 400
    assert refused.json() == {"detail": "terms not agreed"}
    assert await _users(client) == []

    ok = await _signup(client, ticket)
    assert ok.status_code == 200, ok.text


async def test_signup_invalid_or_expired_ticket_is_404(client, clock):
    # 티켓 확인이 맨 먼저다 — 다른 입력이 틀려도 티켓이 없으면 404.
    for ticket in ("", "made-up-ticket"):
        resp = await _signup(client, ticket, nickname="", terms_agreed=False)
        assert resp.status_code == 404
        assert resp.json() == {"detail": "invalid or expired ticket"}

    # 로그인 티켓으로는 가입할 수 없다(스토어 분리).
    await register(client, "alice", "pw", "01000000039")
    start = await client.post("/login", json={"username": "alice", "password": "pw"})
    resp = await _signup(client, start.json()["ticket"])
    assert resp.status_code == 404
    assert resp.json() == {"detail": "invalid or expired ticket"}

    ticket = await _signup_ticket(client, "01000000040")
    clock.advance(SIGNUP_TICKET_TTL_SEC + 1)
    expired = await _signup(client, ticket)
    assert expired.status_code == 404
    assert expired.json() == {"detail": "invalid or expired ticket"}


async def test_signup_phone_taken_race_logs_into_that_account(client):
    phone = "01000000041"
    ticket = await _signup_ticket(client, phone)
    # 티켓을 받은 뒤 구 앱이 같은 번호로 먼저 가입했다.
    reg = await register(client, "oldapp", "pw", phone, nickname="구앱")
    assert reg.json()["status"] == "CREATED", reg.text
    old_token = reg.json()["access_token"]

    resp = await _signup(client, ticket, nickname="새앱")

    # 방금 번호를 가졌음을 증명했으니 그 계정으로 로그인한다 — 새 계정은 만들지 않는다.
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == SESSION_KEYS
    assert body["status"] == "LOGGED_IN"
    assert body["username"] == "oldapp"
    assert body["nickname"] == "구앱"
    assert len(await _users(client)) == 1
    stale = await client.get("/friends", headers=_bearer(old_token))
    assert stale.status_code == 401
    assert stale.json() == {"detail": SESSION_SUPERSEDED_DETAIL}
    # 티켓은 소비됐다.
    again = await _signup(client, ticket)
    assert again.status_code == 404


async def test_signup_unique_index_race_is_mapped(client, monkeypatch):
    """중복 검사와 INSERT 사이의 경합(부분 유니크 인덱스 IntegrityError)도 500 이 아니다."""
    ticket = await _signup_ticket(client, "01000000042")

    async def _race(*_args, **_kwargs):
        raise IntegrityError("INSERT INTO users", None, Exception("UNIQUE constraint failed"))

    monkeypatch.setattr(manager, "register_user", _race)
    # 번호는 아직 비어 있다 → @아이디를 골랐으면 그 충돌, 아니면 다시 보내라는 409.
    taken = await _signup(client, ticket, handle="mine")
    assert taken.status_code == 409
    assert taken.json() == {"detail": "handle already taken"}
    conflict = await _signup(client, ticket)
    assert conflict.status_code == 409
    assert conflict.json() == {"detail": "signup conflict"}

    # 그 사이 같은 번호의 계정이 생겼다면 PHONE_TAKEN 과 같다 — 그 계정으로 로그인.
    monkeypatch.undo()
    await register(client, "racer", "pw", "01000000042")
    monkeypatch.setattr(manager, "register_user", _race)
    resp = await _signup(client, ticket)
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "LOGGED_IN"
    assert resp.json()["username"] == "racer"


async def test_signup_created_issues_session_even_if_ticket_is_gone(client, clock, monkeypatch):
    """행을 만든 요청은 티켓 소비가 실패해도 세션을 받는다 — 계정만 생기고 404 가 나지 않는다."""
    original = manager.register_user
    after_insert = []

    async def _register_then(*args, **kwargs):
        result = await original(*args, **kwargs)
        after_insert.pop(0)()
        return result

    monkeypatch.setattr(manager, "register_user", _register_then)

    # 1) INSERT 가 끝나는 사이 티켓 TTL 이 다했다(peek 은 통과한 뒤).
    ticket = await _signup_ticket(client, "01000000044")
    after_insert.append(lambda: clock.advance(SIGNUP_TICKET_TTL_SEC + 1))
    expired = await _signup(client, ticket, nickname="끝자락")
    # 2) 같은 티켓의 다른 요청(PHONE_TAKEN 쪽)이 먼저 소비했다.
    ticket = await _signup_ticket(client, "01000000045")
    after_insert.append(lambda: signup_tickets.consume(ticket))
    taken = await _signup(client, ticket, nickname="연타")

    for resp, nickname in ((expired, "끝자락"), (taken, "연타")):
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert set(body) == SESSION_KEYS
        assert body["status"] == "CREATED"
        assert body["nickname"] == nickname
        me = await client.get("/me", headers=_bearer(body["access_token"]))
        assert me.status_code == 200, me.text
        assert me.json()["username"] == body["username"]
    assert len(await _users(client)) == 2


async def test_signup_token_passes_current_session_and_phone_login_supersedes_it(client, clock):
    phone = "01000000043"
    created = (await _signup(client, await _signup_ticket(client, phone))).json()
    token = created["access_token"]
    for path in ("/me", "/friends"):
        resp = await client.get(path, headers=_bearer(token))
        assert resp.status_code == 200, (path, resp.text)

    # 같은 번호로 다시 들어오면 그 계정으로 로그인하고, 가입 때 받은 토큰은 끊긴다.
    clock.advance(pv.RESEND_COOLDOWN_SEC)
    body = await _phone_auth(client, phone)
    assert body["status"] == "LOGGED_IN"
    assert body["username"] == created["username"]
    assert body["nickname"] == created["nickname"]
    assert body["handle"] == created["handle"]
    stale = await client.get("/me", headers=_bearer(token))
    assert stale.status_code == 401
    assert stale.json() == {"detail": SESSION_SUPERSEDED_DETAIL}


# --------------------------------------------------------------------------- #
# 구 앱 경로와의 공존
# --------------------------------------------------------------------------- #


async def test_phone_signup_account_cannot_use_old_password_login(client):
    phone = "01000000051"
    created = (await _signup(client, await _signup_ticket(client, phone))).json()

    # 비밀번호가 없는 계정 — 누구나 아는 값(예전 기본값 "default" 포함)으로도 통과하지 못한다.
    for password in ("pw", "default", "None", created["username"], phone):
        by_phone = await client.post("/login", json={"phone": phone, "password": password})
        assert by_phone.status_code == 401, password
        assert by_phone.json() == {"detail": "invalid credentials"}
        by_username = await client.post(
            "/login", json={"username": created["username"], "password": password}
        )
        assert by_username.status_code == 401, password
        assert by_username.json() == {"detail": "invalid credentials"}

    # DB 에는 bcrypt 형식 해시가 들어 있다 — 마이그레이션 스크립트가 평문으로 오인하지 않는다.
    (user,) = await _users(client)
    assert user.password.startswith("$2b$")
    hasher = BcryptPasswordHasher(rounds=4)
    for candidate in ("", "default", "None"):
        assert hasher.verify(candidate, user.password) is False


async def test_old_app_reset_password_unlocks_old_login_for_phone_account(client):
    # 구 앱 사용자가 휴대폰 가입 계정으로 들어오는 길 — 비밀번호 찾기로 실제 비밀번호를 정한다.
    phone = "01000000052"
    await _signup(client, await _signup_ticket(client, phone))

    req = await client.post("/auth/reset-password/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    ver = await client.post(
        "/auth/reset-password/verify", json={"phone": phone, "code": req.json()["dev_code"]}
    )
    assert ver.status_code == 200, ver.text
    done = await client.post(
        "/auth/reset-password/confirm",
        json={"reset_ticket": ver.json()["reset_ticket"], "new_password": "newpw"},
    )
    assert done.status_code == 200, done.text

    start = await client.post("/login", json={"phone": phone, "password": "newpw"})
    assert start.status_code == 200, start.text
    assert start.json()["status"] == "PHONE_VERIFICATION_REQUIRED"


async def test_old_register_and_login_flow_is_unchanged(client):
    reg = await register(client, "carol", "pw", "01000000053", nickname="캐럴")
    assert reg.status_code == 200, reg.text
    assert set(reg.json()) == {
        "status",
        "handle",
        "username",
        "access_token",
        "token_type",
        "expires_in_minutes",
    }

    start = await client.post("/login", json={"phone": "01000000053", "password": "pw"})
    ticket = start.json()["ticket"]
    sms = await client.post("/login/sms/request", json={"ticket": ticket})
    done = await client.post(
        "/login/verify", json={"ticket": ticket, "code": sms.json()["dev_code"]}
    )
    assert done.status_code == 200, done.text
    # `/login/verify` 응답 모양은 예전 그대로다(status 없음).
    assert set(done.json()) == SESSION_KEYS - {"status"}
    assert done.json()["username"] == "carol"
    assert done.json()["nickname"] == "캐럴"
