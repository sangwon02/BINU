"""미국(+1) 번호 로그인 · 가입 — `/auth/phone/*` (2026-12-17).

한국 번호는 솔라피, 미국 번호는 Twilio Verify. 인증번호를 Twilio 가 만들고 확인하므로, 확인 결과가
우리 스토어의 규칙(1회용 · 오입력 잠금 · 만료)을 그대로 타는지 본다.
"""

import pytest

from binu_server.api.routers import auth as auth_router
from binu_server.services import phone_verification as pv
from binu_server.services import twilio_verify
from binu_server.services.phone_verification import store as phone_store
from binu_server.services.sms import SmsSender, SmsSendError
from binu_server.services.sms_daily_quota import sms_daily_quota
from binu_server.services.twilio_verify import TwilioRejected

US = "+14155550123"
CODE = "246810"


class FakeSolapi(SmsSender):
    def __init__(self, **kwargs):
        super().__init__(mode="live", api_key="k", api_secret="s", sender="070", **kwargs)
        self.sent = []

    def send_verification(self, phone, code):
        self.sent.append(phone)


class FakeTwilio:
    """번호마다 인증번호 하나 — 맞히면 사라진다(진짜와 같다)."""

    def __init__(self):
        self.pending = {}
        self.checks = 0
        self.start_error = None
        self.check_error = None

    def start(self, phone):
        if self.start_error:
            raise self.start_error
        self.pending[phone] = CODE

    def check(self, phone, code):
        self.checks += 1
        if self.check_error:
            raise self.check_error
        if self.pending.get(phone) != code:
            return False
        del self.pending[phone]
        return True


@pytest.fixture
def solapi(monkeypatch):
    sender = FakeSolapi(fallback_new_numbers=True)
    monkeypatch.setattr(auth_router, "sms_sender", sender)
    return sender


@pytest.fixture
def twilio(monkeypatch, solapi):
    fake = FakeTwilio()
    monkeypatch.setattr(twilio_verify, "start", fake.start)
    monkeypatch.setattr(twilio_verify, "check", fake.check)
    monkeypatch.setattr(twilio_verify, "configured", lambda: True)
    return fake


async def _request(client, phone=US):
    return await client.post("/auth/phone/request", json={"phone": phone})


async def _verify(client, code, phone=US):
    return await client.post("/auth/phone/verify", json={"phone": phone, "code": code})


async def test_sign_up_then_sign_in(client, solapi, twilio):
    req = await _request(client, "+1 (415) 555-0123")
    assert req.status_code == 200, req.text
    assert "dev_code" not in req.json()
    assert solapi.sent == []

    verified = await _verify(client, CODE)
    assert verified.json()["status"] == "SIGNUP_REQUIRED", verified.text
    signup = await client.post(
        "/auth/phone/signup",
        json={
            "signup_ticket": verified.json()["signup_ticket"],
            "nickname": "Alex",
            "terms_agreed": True,
        },
    )
    assert signup.json()["status"] == "CREATED", signup.text

    phone_store.reset()  # 재발송 쿨다운을 건너뛴다
    await _request(client)
    again = await _verify(client, CODE)
    assert again.json()["status"] == "LOGGED_IN", again.text
    assert again.json()["username"] == signup.json()["username"]


async def test_korean_number_still_goes_to_solapi(client, solapi, twilio):
    assert (await _request(client, "010-1234-5678")).status_code == 200
    assert solapi.sent == ["01012345678"]
    assert twilio.pending == {}
    await _verify(client, "000000", "01012345678")
    assert twilio.checks == 0


async def test_code_works_once(client, twilio):
    await _request(client)
    assert (await _verify(client, CODE)).status_code == 200
    second = await _verify(client, CODE)
    assert second.status_code == 404
    assert twilio.checks == 1  # 받아 둔 코드가 없으면 Twilio 에 묻지 않는다


async def test_wrong_codes_lock_the_number(client, twilio):
    await _request(client)
    for _ in range(pv.MAX_FAILS_PER_HOUR - 1):
        assert (await _verify(client, "000000")).json()["detail"] == "code mismatch"
    last = await _verify(client, "000000")
    assert last.status_code == 429
    assert "retry in" in last.json()["detail"]
    checks = twilio.checks
    assert (await _verify(client, CODE)).status_code == 429
    assert twilio.checks == checks


async def test_failed_check_is_not_counted_as_wrong(client, twilio):
    await _request(client)
    twilio.check_error = SmsSendError("Twilio HTTP 500")
    for _ in range(pv.MAX_FAILS_PER_HOUR + 1):
        assert (await _verify(client, CODE)).status_code == 502
    twilio.check_error = None
    assert (await _verify(client, CODE)).status_code == 200


async def test_expired_code(client, twilio, monkeypatch):
    await _request(client)
    now = phone_store._time()
    monkeypatch.setattr(phone_store, "_time", lambda: now + pv.CODE_TTL_SEC + 1)
    assert (await _verify(client, CODE)).status_code == 410
    assert twilio.checks == 0


async def test_code_finished_on_twilio_side_is_not_a_wrong_guess(client, twilio):
    await _request(client)
    twilio.check_error = TwilioRejected(410, "code expired")
    for _ in range(pv.MAX_FAILS_PER_HOUR + 1):
        resp = await _verify(client, CODE)
        assert (resp.status_code, resp.json()["detail"]) == (410, "code expired")
    twilio.check_error = None
    assert (await _verify(client, CODE)).status_code == 200


async def test_lock_filled_while_asking_twilio_still_holds(client, twilio, monkeypatch):
    """동시에 여러 번 찍어도 잠금을 넘지 못한다 — 묻는 사이 잠기면 맞는 번호도 거절한다."""
    await _request(client)

    def check(phone, code):
        phone_store._throttles[(pv.PURPOSE_PHONE_AUTH, phone)].fails.extend(
            [phone_store._time()] * pv.MAX_FAILS_PER_HOUR
        )
        return True

    monkeypatch.setattr(twilio_verify, "check", check)
    resp = await _verify(client, CODE)
    assert resp.status_code == 429, resp.text
    assert "retry in" in resp.json()["detail"]


async def test_resend_while_asking_twilio_keeps_a_right_code_right(client, twilio, monkeypatch):
    await _request(client)

    def check(phone, code):
        phone_store.issue(phone, "999999", purpose=pv.PURPOSE_PHONE_AUTH)
        return True

    monkeypatch.setattr(twilio_verify, "check", check)
    assert (await _verify(client, CODE)).json()["status"] == "SIGNUP_REQUIRED"


@pytest.mark.parametrize(
    ("error", "status"),
    [
        (TwilioRejected(400, "invalid phone number"), 400),  # 캐나다 등 안 보내는 나라
        (SmsSendError("Twilio HTTP 403 (code=60410)"), 502),  # 사기 방지에 막힘
        (SmsSendError("Twilio request failed: TimeoutError"), 502),
    ],
)
async def test_us_number_never_falls_back(client, twilio, error, status):
    """폴백(문자 없이 코드를 응답에 싣기)이 켜져 있어도 미국 번호에는 쓰지 않는다."""
    twilio.start_error = error
    resp = await _request(client)
    assert resp.status_code == status
    assert "dev_code" not in resp.text
    assert not any(sms_daily_quota._counts.values())


async def test_off_without_credentials(client, solapi, monkeypatch):
    """값을 넣기 전의 운영 서버 — 폴백이 켜져 있어도 미국 번호는 예전처럼 거절한다."""
    for name in ("TWILIO_API_KEY_SID", "TWILIO_API_KEY_SECRET", "TWILIO_VERIFY_SERVICE_SID"):
        monkeypatch.delenv(name, raising=False)
    resp = await _request(client)
    assert (resp.status_code, resp.json()["detail"]) == (400, "invalid phone number")
    assert "dev_code" not in resp.text


async def test_mock_server_accepts_us_numbers(client):
    req = await _request(client)
    verified = await _verify(client, req.json()["dev_code"])
    assert verified.json()["status"] == "SIGNUP_REQUIRED", verified.text


@pytest.mark.parametrize("phone", ["14155550123", "4155550123", "+11155550123", "+1415555012"])
async def test_not_a_us_number(client, phone):
    assert (await _request(client, phone)).status_code == 400


async def test_legacy_paths_stay_korea_only(client, twilio):
    for path in ("/auth/sms/request", "/auth/find-id/request"):
        assert (await client.post(path, json={"phone": US})).status_code == 400
