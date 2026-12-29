"""문자 발송 실패 시 폴백 — `BINU_SMS_FALLBACK_NEW_NUMBERS`.

솔라피가 한도 소진 등으로 발송을 거절해도, 켜 둔 서버는 **가입 안 된 번호**에만 인증번호를
응답(dev_code)에 실어 가입을 이어 준다. 가입된 번호는 그대로 502 — 번호만 알면 로그인되는
길을 열지 않는다. 끈 서버(기본)는 누구에게도 싣지 않는다.
"""

import asyncio
import threading

from binu_server.api.routers import auth as auth_router
from binu_server.api.routers import sms_auth as sms_auth_router
from binu_server.services.sms import SmsSender, SmsSendError

# 키가 없는 live sender — send_verification 이 네트워크 없이 SmsSendError 를 낸다.
_FAILING_ON = SmsSender(mode="live", api_key="", api_secret="", sender="", fallback_new_numbers=True)
_FAILING_OFF = SmsSender(mode="live", api_key="", api_secret="", sender="", fallback_new_numbers=False)


def _use(monkeypatch, sender):
    monkeypatch.setattr(auth_router, "sms_sender", sender)
    monkeypatch.setattr(sms_auth_router, "sms_sender", sender)


async def _register(client, phone, username):
    req = await client.post("/auth/sms/request", json={"phone": phone})
    await client.post("/auth/sms/verify", json={"phone": phone, "code": req.json()["dev_code"]})
    reg = await client.post(
        "/register",
        json={"username": username, "password": "pw", "nickname": "n", "phone": phone},
    )
    assert reg.json()["status"] == "CREATED", reg.text


async def test_new_number_gets_code_when_send_fails(client, monkeypatch):
    _use(monkeypatch, _FAILING_ON)

    phone_auth = await client.post("/auth/phone/request", json={"phone": "01011112222"})
    assert phone_auth.status_code == 200, phone_auth.text
    code = phone_auth.json()["dev_code"]
    # 그 코드로 실제 가입 단계까지 간다.
    verify = await client.post("/auth/phone/verify", json={"phone": "01011112222", "code": code})
    assert verify.status_code == 200, verify.text
    assert verify.json()["status"] == "SIGNUP_REQUIRED"

    legacy = await client.post("/auth/sms/request", json={"phone": "01011113333"})
    assert legacy.status_code == 200, legacy.text
    assert legacy.json()["dev_code"]


async def test_registered_number_still_fails(client, monkeypatch):
    phone = "01077776666"
    await _register(client, phone, "fallbackuser")
    _use(monkeypatch, _FAILING_ON)

    for path, body in (
        ("/auth/phone/request", {"phone": phone}),
        ("/auth/sms/request", {"phone": phone}),
        ("/auth/find-id/request", {"phone": phone}),
        ("/auth/reset-password/request", {"username": "fallbackuser", "phone": phone}),
    ):
        resp = await client.post(path, json=body)
        assert resp.status_code == 502, f"{path}: {resp.text}"
        assert "dev_code" not in resp.text


async def test_existing_account_purposes_never_fall_back_for_new_numbers(client, monkeypatch):
    _use(monkeypatch, _FAILING_ON)
    # ID 찾기는 가입된 계정용 — 가입 안 된 번호여도 폴백하지 않는다.
    resp = await client.post("/auth/find-id/request", json={"phone": "01022223333"})
    assert "dev_code" not in resp.text


async def test_flag_off_fails_for_everyone(client, monkeypatch):
    _use(monkeypatch, _FAILING_OFF)
    for path in ("/auth/phone/request", "/auth/sms/request"):
        resp = await client.post(path, json={"phone": "01033334444"})
        assert resp.status_code == 502, f"{path}: {resp.text}"


async def _fallback_code(client, phone):
    resp = await client.post("/auth/phone/request", json={"phone": phone})
    assert resp.status_code == 200, resp.text
    return resp.json()["dev_code"]


async def test_fallback_signup_completes(client, monkeypatch):
    _use(monkeypatch, _FAILING_ON)
    phone = "01011114444"
    code = await _fallback_code(client, phone)
    verify = await client.post("/auth/phone/verify", json={"phone": phone, "code": code})
    signup = await client.post(
        "/auth/phone/signup",
        json={"signup_ticket": verify.json()["signup_ticket"], "nickname": "새가입", "terms_agreed": True},
    )
    assert signup.status_code == 200, signup.text
    assert signup.json()["status"] == "CREATED"


async def test_fallback_code_cannot_log_into_account_created_later(client, monkeypatch):
    """남이 폴백 코드를 받아 둔 사이 번호 주인이 가입해도, 그 코드로는 못 들어온다."""
    _use(monkeypatch, _FAILING_ON)
    phone = "01011115555"
    code = await _fallback_code(client, phone)
    # 번호 주인이 구 앱 경로로 가입한다(목적이 달라 위 코드는 그대로 살아 있다).
    await _register(client, phone, "owner1")

    resp = await client.post("/auth/phone/verify", json={"phone": phone, "code": code})
    assert resp.status_code == 400, resp.text
    assert "access_token" not in resp.text


async def test_fallback_ticket_cannot_log_into_account_created_later(client, monkeypatch):
    """폴백 코드로 가입 티켓까지 받아 둔 경우도 같다 — 주인 계정으로 로그인되지 않는다."""
    _use(monkeypatch, _FAILING_ON)
    phone = "01011116666"
    code = await _fallback_code(client, phone)
    verify = await client.post("/auth/phone/verify", json={"phone": phone, "code": code})
    ticket = verify.json()["signup_ticket"]
    await _register(client, phone, "owner2")

    resp = await client.post(
        "/auth/phone/signup",
        json={"signup_ticket": ticket, "nickname": "남", "terms_agreed": True},
    )
    assert resp.status_code == 409, resp.text
    assert "access_token" not in resp.text


async def test_real_sms_clears_the_mark(client, monkeypatch):
    """문자가 다시 나가면 그 번호는 평소처럼 로그인된다."""
    phone = "01011117777"
    _use(monkeypatch, _FAILING_ON)
    await _fallback_code(client, phone)
    assert phone in auth_router._unproven_phones
    await _register(client, phone, "owner3")

    monkeypatch.undo()  # 기본 하니스 = 발송 성공
    monkeypatch.setattr(auth_router.store, "seconds_until_send", lambda *a, **k: 0)
    req = await client.post("/auth/phone/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    assert phone not in auth_router._unproven_phones
    ok = await client.post("/auth/phone/verify", json={"phone": phone, "code": req.json()["dev_code"]})
    assert ok.status_code == 200, ok.text
    assert ok.json()["status"] == "LOGGED_IN"


async def test_full_width_digits_never_fall_back(client, monkeypatch):
    _use(monkeypatch, _FAILING_ON)
    resp = await client.post("/auth/phone/request", json={"phone": "010１２３４５６７８"})
    assert "dev_code" not in resp.text


async def test_other_purpose_sms_does_not_clear_the_mark(client, monkeypatch):
    """다른 목적(ID 찾기)의 문자가 나가도 표식은 남는다 — 그 문자는 폴백 코드를 덮지 않는다."""
    _use(monkeypatch, _FAILING_ON)
    phone = "01011118888"
    code = await _fallback_code(client, phone)
    await _register(client, phone, "owner4")

    monkeypatch.undo()  # 기본 하니스 = 발송 성공
    find_id = await client.post("/auth/find-id/request", json={"phone": phone})
    assert find_id.status_code == 200, find_id.text
    assert phone in auth_router._unproven_phones

    resp = await client.post("/auth/phone/verify", json={"phone": phone, "code": code})
    assert resp.status_code == 400, resp.text
    assert "access_token" not in resp.text


async def test_late_success_does_not_clear_a_newer_fallback_mark(client, monkeypatch):
    """먼저 보낸 문자가 늦게 성공해도, 그 사이 나간 폴백 코드의 표식은 지워지지 않는다."""

    class _SlowThenFail:
        expose_dev_code = False
        fallback_new_numbers = True

        def __init__(self):
            self.entered = threading.Event()
            self.release = threading.Event()
            self.calls = 0

        def send_verification(self, phone, code):
            self.calls += 1
            if self.calls == 1:
                self.entered.set()
                self.release.wait(5)
                return
            raise SmsSendError("limit")

    sender = _SlowThenFail()
    _use(monkeypatch, sender)
    monkeypatch.setattr(auth_router.store, "seconds_until_send", lambda *a, **k: 0)
    phone = "01011119999"

    first = asyncio.create_task(client.post("/auth/phone/request", json={"phone": phone}))
    assert await asyncio.to_thread(sender.entered.wait, 5)
    code = await _fallback_code(client, phone)  # 두 번째 요청: 발송 실패 → 폴백
    sender.release.set()
    assert (await first).status_code == 200  # 첫 요청이 뒤늦게 성공

    verify = await client.post("/auth/phone/verify", json={"phone": phone, "code": code})
    ticket = verify.json()["signup_ticket"]
    await _register(client, phone, "owner5")

    resp = await client.post(
        "/auth/phone/signup",
        json={"signup_ticket": ticket, "nickname": "남", "terms_agreed": True},
    )
    assert resp.status_code == 409, resp.text
    assert "access_token" not in resp.text


async def test_legacy_request_full_width_digits_never_fall_back(client, monkeypatch):
    _use(monkeypatch, _FAILING_ON)
    resp = await client.post("/auth/sms/request", json={"phone": "010１２３４５６７８"})
    assert "dev_code" not in resp.text
