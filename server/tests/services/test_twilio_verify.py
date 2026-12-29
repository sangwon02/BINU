"""Twilio Verify 호출 — 네트워크 없이 요청 모양과 오류 매핑을 고정한다."""

import base64
import io
import json
import urllib.error
import urllib.parse

import pytest

from binu_server.services import twilio_verify
from binu_server.services.sms import SmsSendError
from binu_server.services.twilio_verify import TwilioRejected

US = "+14155550123"


class _Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False


@pytest.fixture(autouse=True)
def _credentials(monkeypatch):
    monkeypatch.setenv("TWILIO_API_KEY_SID", "SKkey")
    monkeypatch.setenv("TWILIO_API_KEY_SECRET", "topsecret")
    monkeypatch.setenv("TWILIO_VERIFY_SERVICE_SID", "VAservice")


def _answer(monkeypatch, body, status=200):
    """urlopen 을 바꿔치기하고, 나간 요청을 담을 목록을 돌려준다."""
    sent = []

    def fake(request, timeout):
        sent.append(request)
        if isinstance(body, Exception):
            raise body
        raw = io.BytesIO(json.dumps(body).encode())
        if status >= 400:
            raise urllib.error.HTTPError(request.full_url, status, "err", {}, raw)
        return _Resp(raw.getvalue())

    monkeypatch.setattr(twilio_verify.urllib.request, "urlopen", fake)
    return sent


def test_start_request_shape(monkeypatch):
    sent = _answer(monkeypatch, {"status": "pending"}, 201)
    twilio_verify.start(US)
    (request,) = sent
    assert request.full_url == "https://verify.twilio.com/v2/Services/VAservice/Verifications"
    assert request.get_method() == "POST"
    assert urllib.parse.parse_qs(request.data.decode()) == {"To": [US], "Channel": ["sms"]}
    token = request.get_header("Authorization").removeprefix("Basic ")
    assert base64.b64decode(token) == b"SKkey:topsecret"


@pytest.mark.parametrize(
    ("code", "status", "detail"),
    [
        (60200, 400, "invalid phone number"),
        (60205, 400, "invalid phone number"),
        (60605, 400, "invalid phone number"),
        (60203, 429, "resend available in 600s"),
    ],
)
def test_number_problems_are_rejected(monkeypatch, code, status, detail):
    _answer(monkeypatch, {"code": code}, 403)
    with pytest.raises(TwilioRejected) as caught:
        twilio_verify.start(US)
    assert (caught.value.status_code, caught.value.detail) == (status, detail)


@pytest.mark.parametrize(
    ("body", "status"),
    [({"code": 20003}, 401), (["x"], 500), ([], 200), (TimeoutError("topsecret"), 0)],
)
def test_other_failures_are_plain_send_errors(monkeypatch, body, status):
    _answer(monkeypatch, body, status)
    with pytest.raises(SmsSendError) as caught:
        twilio_verify.start(US)
    assert not isinstance(caught.value, TwilioRejected)
    assert "topsecret" not in str(caught.value)


@pytest.mark.parametrize(
    ("body", "approved"),
    [({"status": "approved"}, True), ({"status": "pending"}, False)],
)
def test_check_result(monkeypatch, body, approved):
    sent = _answer(monkeypatch, body)
    assert twilio_verify.check(US, "123456") is approved
    assert sent[0].full_url.endswith("/VAservice/VerificationCheck")
    assert urllib.parse.parse_qs(sent[0].data.decode()) == {"To": [US], "Code": ["123456"]}


@pytest.mark.parametrize(("code", "status"), [(20404, 404), (60202, 429)])
def test_check_on_a_finished_verification_asks_for_a_new_code(monkeypatch, code, status):
    _answer(monkeypatch, {"code": code}, status)
    with pytest.raises(TwilioRejected) as caught:
        twilio_verify.check(US, "123456")
    assert (caught.value.status_code, caught.value.detail) == (410, "code expired")


def test_check_failure_is_not_a_wrong_code(monkeypatch):
    _answer(monkeypatch, {"code": 20429}, 429)
    with pytest.raises(SmsSendError) as caught:
        twilio_verify.check(US, "123456")
    assert not isinstance(caught.value, TwilioRejected)


@pytest.mark.parametrize("code", ["", "abc", "１２３４５６", "\ud800", "1" * 11])
def test_check_never_asks_about_a_non_code(monkeypatch, code):
    sent = _answer(monkeypatch, {"status": "approved"})
    assert twilio_verify.check(US, code) is False
    assert sent == []


def test_configured_needs_all_three(monkeypatch):
    assert twilio_verify.configured()
    monkeypatch.setenv("TWILIO_API_KEY_SECRET", " ")
    assert not twilio_verify.configured()
