"""문자 발송 실패는 종류와 상관없이 SmsSendError — 라우터가 502(또는 폴백)로 바꾼다.

urllib 은 요청을 보내는 구간의 오류만 URLError 로 감싼다. 응답 대기 시간 초과 · 연결 끊김 ·
깨진 응답은 그대로 올라와, 예전엔 502 "sms send failed" 대신 500 이 나갔다.
"""

import http.client
import io
import urllib.error

import pytest

from binu_server.services import sms
from binu_server.services.sms import SmsSender, SmsSendError


@pytest.mark.parametrize(
    "error",
    [
        TimeoutError("timed out"),
        ConnectionResetError("reset"),
        http.client.RemoteDisconnected("closed"),
        http.client.IncompleteRead(b""),
        ValueError("bad json"),
    ],
)
def test_every_send_failure_becomes_sms_send_error(monkeypatch, error):
    def boom(*_args, **_kwargs):
        raise error

    monkeypatch.setattr(sms.urllib.request, "urlopen", boom)
    sender = SmsSender(mode="live", api_key="k", api_secret="s", sender="07000000000")
    with pytest.raises(SmsSendError):
        sender.send_verification("01012345678", "123456")


def _live():
    return SmsSender(mode="live", api_key="k", api_secret="s", sender="07000000000")


def test_error_text_never_carries_the_exception_content(monkeypatch):
    """예외 내용(헤더 값 · 응답 본문)은 502 응답으로 나가는 문자열에 싣지 않는다."""

    def boom(*_args, **_kwargs):
        raise ValueError("Invalid header value b'HMAC-SHA256 apiKey=TOPSECRET, signature=abc'")

    monkeypatch.setattr(sms.urllib.request, "urlopen", boom)
    with pytest.raises(SmsSendError) as caught:
        _live().send_verification("01012345678", "123456")
    assert "TOPSECRET" not in str(caught.value)
    assert str(caught.value) == "SOLAPI request failed: ValueError"


def test_http_error_with_unreadable_body_is_still_sms_send_error(monkeypatch):
    class _Broken(io.BytesIO):
        def read(self, *_args):
            raise TimeoutError("timed out")

    def boom(*_args, **_kwargs):
        raise urllib.error.HTTPError("https://x", 500, "err", {}, _Broken())

    monkeypatch.setattr(sms.urllib.request, "urlopen", boom)
    with pytest.raises(SmsSendError):
        _live().send_verification("01012345678", "123456")


@pytest.mark.parametrize("body", [b"null", b"[]", b'"ok"'])
def test_non_object_response_is_sms_send_error(monkeypatch, body):
    class _Resp(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *_exc):
            return False

    monkeypatch.setattr(sms.urllib.request, "urlopen", lambda *_a, **_k: _Resp(body))
    with pytest.raises(SmsSendError):
        _live().send_verification("01012345678", "123456")
