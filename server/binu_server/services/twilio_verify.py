"""Twilio Verify — 미국(+1) 번호 인증 (2026-12-17).

왜: 솔라피는 2024-11-08 부터 +1 로 문자를 보내지 못한다. 한국 번호는 그대로 솔라피(`sms.py`)를 쓰고
미국 번호의 실발송(SMS_MODE=live)만 여기로 온다.

솔라피와 다른 점: 인증번호를 **Twilio 가 만들고 Twilio 가 확인한다**. 그래서 보낼 때(`start`) 우리
코드를 넘기지 않고, 확인할 때(`check`) 사용자가 넣은 값을 물어본다. 쿨다운 · 만료 · 오입력 잠금은
한국 번호와 똑같이 우리 스토어가 본다(`routers/auth.py::_code_for_store`).

값 셋은 env 에서만 읽는다. 하나라도 없으면 꺼진 것이고, 그때 미국 번호는 예전처럼 400 이다.
"""

import base64
import http.client
import json
import logging
import os
import re
import urllib.error
import urllib.parse
import urllib.request

from binu_server.services.phone_verification import mask_phone
from binu_server.services.sms import SmsSendError

logger = logging.getLogger(__name__)

TWILIO_VERIFY_URL = "https://verify.twilio.com/v2/Services"
_HTTP_TIMEOUT_SEC = 10

# 번호 자체가 문제인 오류: 잘못된 번호 · 유선 전화 · 보내지 않는 나라(캐나다 등도 +1 이다).
_NUMBER_ERRORS = {60200, 60205, 60605}
_MAX_SENDS_ERROR = 60203  # 10분 안에 5번 넘게 보냈다
_MAX_CHECKS_ERROR = 60202


class TwilioRejected(SmsSendError):
    """Twilio 장애가 아니라 사용자가 고칠 수 있는 거절 — 라우터가 이 상태코드 · 문구로 답한다."""

    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


class _TwilioHttpError(SmsSendError):
    def __init__(self, status: int, code: int | None) -> None:
        super().__init__(f"Twilio HTTP {status} (code={code})")
        self.status = status
        self.code = code


def _credentials() -> tuple[str, str, str]:
    key, secret, service = (
        (os.getenv(name) or "").strip()
        for name in ("TWILIO_API_KEY_SID", "TWILIO_API_KEY_SECRET", "TWILIO_VERIFY_SERVICE_SID")
    )
    return key, secret, service


def configured() -> bool:
    return all(_credentials())


def _post(path: str, form: dict[str, str]) -> dict:
    """Verify API 호출(blocking). 오류 문자열에는 종류와 번호만 싣는다 — 502 응답으로 나간다."""
    key, secret, service = _credentials()
    token = base64.b64encode(f"{key}:{secret}".encode()).decode()
    request = urllib.request.Request(
        f"{TWILIO_VERIFY_URL}/{service}/{path}",
        data=urllib.parse.urlencode(form).encode(),
        method="POST",
        headers={"Authorization": f"Basic {token}"},
    )
    try:
        with urllib.request.urlopen(request, timeout=_HTTP_TIMEOUT_SEC) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        try:
            code = json.loads(exc.read().decode("utf-8")).get("code")
        except (OSError, ValueError, AttributeError, http.client.HTTPException):
            code = None
        raise _TwilioHttpError(exc.code, code) from exc
    except (OSError, ValueError, http.client.HTTPException) as exc:
        raise SmsSendError(f"Twilio request failed: {type(exc).__name__}") from exc
    if not isinstance(payload, dict):
        raise SmsSendError("Twilio request failed: unexpected response")
    return payload


def start(phone: str) -> None:
    """인증번호 문자를 보낸다. 실패 시 SmsSendError(번호 문제면 TwilioRejected)."""
    try:
        _post("Verifications", {"To": phone, "Channel": "sms"})
    except _TwilioHttpError as exc:
        if exc.code in _NUMBER_ERRORS:
            raise TwilioRejected(400, "invalid phone number") from exc
        if exc.code == _MAX_SENDS_ERROR:
            raise TwilioRejected(429, "resend available in 600s") from exc
        raise
    logger.info("SMS(twilio) sent → %s", mask_phone(phone))


def check(phone: str, code: str) -> bool:
    """사용자가 넣은 인증번호가 맞는가. 물어보지 못했으면 SmsSendError(오입력으로 세지 않는다).

    Twilio 는 10분 안의 재발송에 **같은 번호**를 보내고 만료는 첫 발송부터 센다 — 우리 스토어는 아직
    살아 있는데 Twilio 쪽은 끝났을 수 있다. 맞는 번호를 틀렸다고 하지 않고 다시 받게 한다.
    """
    if not re.fullmatch(r"[0-9]{4,10}", code):
        return False  # 인증번호 꼴이 아니면 묻지 않는다
    try:
        payload = _post("VerificationCheck", {"To": phone, "Code": code})
    except _TwilioHttpError as exc:
        # 404 = 만료 · 이미 확인됨 · 시도 초과로 Twilio 쪽 인증이 사라졌다.
        if exc.status == 404 or exc.code == _MAX_CHECKS_ERROR:
            raise TwilioRejected(410, "code expired") from exc
        raise
    return payload.get("status") == "approved"
