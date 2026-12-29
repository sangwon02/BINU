"""Google Play 검토용 번호 — 문자 없이 고정 인증번호로 로그인 · 가입 (2026-11-23).

검토자는 실제 문자를 받을 수 없어 Play 가 "로그인 세부정보 누락" 으로 막았다. `BINU_REVIEW_CODE`
(숫자 6자리)를 넣으면 `BINU_REVIEW_PHONE`(기본 010-0000-0000) **한 번호만** 문자를 보내지 않고
그 인증번호를 발급한다. 없으면 꺼져 있고, 다른 번호는 언제나 예전과 같다.
"""

import pytest

from binu_server.api.routers import auth as auth_router
from binu_server.api.routers import sms_auth as sms_auth_router
from binu_server.services import phone_verification as pv
from binu_server.services.auth_tickets import signup_tickets
from binu_server.services.sms import SmsSender

REVIEW_PHONE = "01000000000"
REVIEW_CODE = "246810"


class RecordingSender(SmsSender):
    """실제로 보내지 않고 보낸 번호만 적는다. 응답에 인증번호를 싣지 않는다(운영과 같다)."""

    def __init__(self) -> None:
        super().__init__(mode="mock", expose_dev_code=False)
        self.sent: list[str] = []

    def send_verification(self, phone: str, code: str) -> None:
        self.sent.append(phone)


@pytest.fixture
def sender(monkeypatch):
    s = RecordingSender()
    monkeypatch.setattr(auth_router, "sms_sender", s)
    monkeypatch.setattr(sms_auth_router, "sms_sender", s)
    return s


class FakeClock:
    def __init__(self) -> None:
        self.t = 1_000_000.0

    def __call__(self) -> float:
        return self.t

    def advance(self, seconds: float) -> None:
        self.t += seconds


@pytest.fixture
def clock(monkeypatch):
    """인증 스토어 · 가입 티켓의 시계를 가짜로 — 재발송 쿨다운을 건너뛴다."""
    fake = FakeClock()
    monkeypatch.setattr(pv.store, "_time", fake)
    monkeypatch.setattr(signup_tickets, "_time", fake)
    return fake


@pytest.fixture
def review_on(monkeypatch):
    monkeypatch.setenv("BINU_REVIEW_CODE", REVIEW_CODE)
    monkeypatch.delenv("BINU_REVIEW_PHONE", raising=False)


async def _phone_request(client, phone: str):
    return await client.post("/auth/phone/request", json={"phone": phone})


async def _phone_verify(client, phone: str, code: str):
    return await client.post("/auth/phone/verify", json={"phone": phone, "code": code})


async def test_review_number_signs_up_and_logs_in_with_the_fixed_code(
    client, sender, review_on, clock
):
    # 앱이 보내는 하이픈 번호도 같은 번호로 본다.
    resp = await _phone_request(client, "010-0000-0000")
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"status": "SENT", "expires_in_sec": pv.CODE_TTL_SEC}
    assert sender.sent == []  # 문자를 보내지 않는다

    verified = await _phone_verify(client, REVIEW_PHONE, REVIEW_CODE)
    assert verified.status_code == 200, verified.text
    assert verified.json()["status"] == "SIGNUP_REQUIRED"
    signup = await client.post(
        "/auth/phone/signup",
        json={
            "signup_ticket": verified.json()["signup_ticket"],
            "nickname": "Reviewer",
            "terms_agreed": True,
        },
    )
    assert signup.status_code == 200, signup.text

    # 다음 로그인도 같은 인증번호로 된다 — 가입 직후 계정이 "문자를 받은 적 없는" 번호로 막히지 않는다.
    clock.advance(pv.RESEND_COOLDOWN_SEC + 1)
    again = await _phone_request(client, REVIEW_PHONE)
    assert again.status_code == 200, again.text
    logged_in = await _phone_verify(client, REVIEW_PHONE, REVIEW_CODE)
    assert logged_in.status_code == 200, logged_in.text
    assert logged_in.json()["status"] == "LOGGED_IN"
    assert sender.sent == []


async def test_review_number_rejects_a_wrong_code(client, sender, review_on):
    assert (await _phone_request(client, REVIEW_PHONE)).status_code == 200
    wrong = await _phone_verify(client, REVIEW_PHONE, "135790")
    assert wrong.status_code == 400
    assert wrong.json() == {"detail": "code mismatch"}


async def test_password_login_second_step_accepts_the_fixed_code(client, sender, review_on):
    # 구 가입 게이트(/auth/sms/*)도 같은 번호 · 같은 인증번호로 통과한다.
    req = await client.post("/auth/sms/request", json={"phone": REVIEW_PHONE})
    assert req.status_code == 200, req.text
    assert "dev_code" not in req.json()
    ok = await client.post("/auth/sms/verify", json={"phone": REVIEW_PHONE, "code": REVIEW_CODE})
    assert ok.status_code == 200, ok.text
    reg = await client.post(
        "/register",
        json={
            "username": "playreviewer",
            "password": "Review1234!",
            "nickname": "",
            "phone": REVIEW_PHONE,
        },
    )
    assert reg.status_code in (200, 201), reg.text

    start = await client.post(
        "/login", json={"username": "playreviewer", "password": "Review1234!"}
    )
    assert start.status_code == 200, start.text
    ticket = start.json()["ticket"]
    sent = await client.post("/login/sms/request", json={"ticket": ticket})
    assert sent.status_code == 200, sent.text
    done = await client.post("/login/verify", json={"ticket": ticket, "code": REVIEW_CODE})
    assert done.status_code == 200, done.text
    assert done.json()["access_token"]
    assert sender.sent == []


async def test_other_numbers_still_get_a_real_random_code(client, sender, review_on):
    resp = await _phone_request(client, "01000000001")
    assert resp.status_code == 200, resp.text
    assert sender.sent == ["01000000001"]
    # 검토용 인증번호로는 다른 번호에 들어가지 못한다.
    wrong = await _phone_verify(client, "01000000001", REVIEW_CODE)
    assert wrong.status_code == 400


@pytest.mark.parametrize("code", [None, "", "12345", "1234567", "12ab56"])
async def test_review_bypass_is_off_without_a_valid_code(client, sender, monkeypatch, code):
    if code is None:
        monkeypatch.delenv("BINU_REVIEW_CODE", raising=False)
    else:
        monkeypatch.setenv("BINU_REVIEW_CODE", code)
    resp = await _phone_request(client, REVIEW_PHONE)
    assert resp.status_code == 200, resp.text
    assert sender.sent == [REVIEW_PHONE]  # 꺼져 있으면 예전처럼 실제로 보낸다


async def test_review_phone_can_be_changed(client, sender, monkeypatch):
    monkeypatch.setenv("BINU_REVIEW_CODE", REVIEW_CODE)
    monkeypatch.setenv("BINU_REVIEW_PHONE", "010-9999-0000")
    assert (await _phone_request(client, "01099990000")).status_code == 200
    assert (await _phone_request(client, REVIEW_PHONE)).status_code == 200
    assert sender.sent == [REVIEW_PHONE]  # 기본 번호는 더 이상 검토용이 아니다
