"""SOLAPI(솔라피) SMS 발송 — 회원가입 휴대폰 인증용.

왜: 회원가입 단계에서 휴대폰 본인 확인을 위해 인증번호 문자를 발송한다. 외부 통신사
망을 타므로 실발송은 과금이다. 그래서 `SMS_MODE` 로 mock/live 를 가른다:
  - live  : SOLAPI REST API(`/messages/v4/send`) 로 실제 발송.
  - 그 외 : 발송하지 않고 로깅만(mock). 단위테스트·로컬 개발·자동 루프의 기본값.

SDK(`solapi`) 대신 REST 를 직접 호출하는 이유: solapi 5.x 가 `pydantic>=2.11` 을 요구해
서버가 고정한 `pydantic==2.5.0` 과 충돌한다. REST(HMAC-SHA256 서명) 호출은 이 파일에만
격리되고 서버 의존성 스택을 건드리지 않는다. (참고: https://github.com/solapi/solapi-python)

시크릿(SOLAPI_API_KEY/SOLAPI_API_SECRET/SOLAPI_SENDER)은 **env 에서만** 읽고 코드에
넣지 않는다. 인증번호 자체도 로그에 평문으로 남기지 않는다(마지막 자리만 마스킹).

⚠️ `SMS_MODE` 와 "인증번호를 HTTP 응답에 실어 준다(dev_code)" 는 **분리돼 있다**.
예전엔 `not is_live` 만 보고 dev_code 를 응답에 넣었는데, SMS_MODE 기본값이 mock 이라
배포 .env 에 한 줄을 빠뜨리면 서버가 조용히 mock 으로 뜨면서 로그인 2차 인증번호 ·
비밀번호 재설정 인증번호를 **응답 바디로 그대로 돌려줬다**(= 번호만 아는 사람이
문자 수신 없이 계정 탈취). 이제 dev_code 노출은 `BINU_EXPOSE_DEV_SMS_CODE` 를
명시적으로 켠 경우에만 일어난다 — env 를 빠뜨리면 노출도 없다(fail-closed).
"""

import hashlib
import hmac
import http.client
import json
import logging
import os
import secrets
import urllib.error
import urllib.request
from datetime import datetime, timezone

from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger(__name__)

SOLAPI_SEND_URL = "https://api.solapi.com/messages/v4/send"
_HTTP_TIMEOUT_SEC = 10


class SmsSendError(RuntimeError):
    """SMS 발송 실패 — 라우터에서 502 로 변환한다."""


def _env_flag(name: str) -> bool:
    """불리언 env 플래그. 없거나 인식 못 하는 값이면 **False**(fail-closed)."""
    return (os.getenv(name) or "").strip().lower() in {"1", "true", "yes", "on"}


def _digits(value: str) -> str:
    return "".join(ch for ch in (value or "") if ch.isdigit())


def _mask(code: str) -> str:
    # 로그에 인증번호 전체를 남기지 않는다(마지막 한 자리만).
    return ("*" * (len(code) - 1) + code[-1:]) if code else ""


class SmsSender:
    """SMS_MODE 에 따라 실제 발송하거나(mock 이면) 로깅만 한다."""

    def __init__(
        self,
        *,
        mode: str | None = None,
        api_key: str | None = None,
        api_secret: str | None = None,
        sender: str | None = None,
        expose_dev_code: bool | None = None,
        fallback_new_numbers: bool | None = None,
    ) -> None:
        self.mode = (mode if mode is not None else os.getenv("SMS_MODE", "mock")).lower()
        self.api_key = api_key if api_key is not None else os.getenv("SOLAPI_API_KEY", "")
        self.api_secret = (
            api_secret if api_secret is not None else os.getenv("SOLAPI_API_SECRET", "")
        )
        self.sender = _digits(sender if sender is not None else os.getenv("SOLAPI_SENDER", ""))
        # "운영자가 dev_code 노출을 **명시적으로** 요청했는가". 실제 노출 여부는
        # `expose_dev_code` 가 결정한다(live 면 요청이 있어도 절대 안 싣는다).
        self.dev_code_requested = (
            expose_dev_code
            if expose_dev_code is not None
            else _env_flag("BINU_EXPOSE_DEV_SMS_CODE")
        )
        # 발송이 실패하면(솔라피 한도 소진 등) **가입 안 된 번호에만** 인증번호를 응답에 실어
        # 가입을 이어 줄지. 가입된 번호에는 절대 싣지 않는다 — 판정은 라우터가 한다.
        self.fallback_new_numbers = (
            fallback_new_numbers
            if fallback_new_numbers is not None
            else _env_flag("BINU_SMS_FALLBACK_NEW_NUMBERS")
        )

    @property
    def is_live(self) -> bool:
        return self.mode == "live"

    @property
    def expose_dev_code(self) -> bool:
        """인증번호를 HTTP 응답(dev_code)에 실어도 되는가.

        `SMS_MODE` 와 **묶지 않는다**. mock 은 "문자를 안 보낸다" 는 뜻일 뿐이고,
        인증번호를 평문으로 돌려주는 것은 그와 별개의 결정이다. 명시적으로 켠
        개발/테스트 환경에서만 True — env 를 빠뜨린 배포는 자동으로 False 다.
        live 에서는 요청이 있어도 무조건 False(이중 방어).
        """
        return self.dev_code_requested and not self.is_live

    def _auth_header(self) -> str:
        # SOLAPI HMAC 인증: signature = HMAC_SHA256(secret, date + salt).
        date = datetime.now(timezone.utc).isoformat()
        salt = secrets.token_hex(16)
        signature = hmac.new(
            self.api_secret.encode(), (date + salt).encode(), hashlib.sha256
        ).hexdigest()
        return (
            f"HMAC-SHA256 apiKey={self.api_key}, date={date}, "
            f"salt={salt}, signature={signature}"
        )

    def send_verification(self, phone: str, code: str) -> None:
        """인증번호 문자 발송(blocking). 실패 시 SmsSendError.

        async 라우터에서는 이벤트 루프를 막지 않도록 ``asyncio.to_thread`` 로 감싼다.
        """
        text = f"[BINU] 인증번호 [{code}] 를 입력해 주세요."

        if not self.is_live:
            logger.info("SMS(mock) → %s code=%s", phone, _mask(code))
            return

        if not (self.api_key and self.api_secret and self.sender):
            raise SmsSendError("SOLAPI credentials/sender not configured")

        body = json.dumps(
            {"message": {"to": _digits(phone), "from": self.sender, "text": text}}
        ).encode()
        request = urllib.request.Request(
            SOLAPI_SEND_URL,
            data=body,
            method="POST",
            headers={
                "Authorization": self._auth_header(),
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=_HTTP_TIMEOUT_SEC) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            try:
                detail = exc.read().decode("utf-8", "replace")[:300]
            except (OSError, http.client.HTTPException):
                detail = ""  # 오류 본문을 읽다 끊겨도 발송 실패로 끝낸다
            raise SmsSendError(f"SOLAPI HTTP {exc.code}: {detail}") from exc
        except urllib.error.URLError as exc:
            raise SmsSendError(f"SOLAPI request failed: {exc.reason}") from exc
        except (OSError, ValueError, http.client.HTTPException) as exc:
            # 응답 대기 시간 초과 · 연결 끊김 · 깨진 응답은 urllib 이 URLError 로 감싸지 않는다.
            # 그대로 두면 502 "sms send failed" 대신 500 이 나가고 폴백도 타지 않는다.
            # 종류 이름만 싣는다 — 이 문자열은 502 응답으로 나가는데, 예외 내용에는
            # Authorization 헤더(헤더 값 오류)나 응답 본문(디코딩 오류)이 들어 있을 수 있다.
            raise SmsSendError(f"SOLAPI request failed: {type(exc).__name__}") from exc
        if not isinstance(payload, dict):
            raise SmsSendError("SOLAPI request failed: unexpected response")

        # 단건 send 응답의 statusCode 는 등록 결과. '2xxx' 계열이 정상 접수.
        status_code = str(payload.get("statusCode", ""))
        if status_code and not status_code.startswith("2"):
            message = payload.get("statusMessage", "")
            raise SmsSendError(f"SOLAPI rejected (statusCode={status_code}): {message}")
        logger.info("SMS(live) sent → %s code=%s statusCode=%s", phone, _mask(code), status_code)


# 모듈 전역 기본 sender — 라우터에서 import 해 쓴다. env 기반.
sms_sender = SmsSender()


def assert_sms_config_is_deployable() -> None:
    """부팅 시 SMS 설정을 검사한다. 위험한 조합이면 **부팅을 거부**한다(fail-closed).

    조용한 오설정이 계정 탈취로 이어지는 경로라 로그 경고로 끝내지 않는다.
      - `BINU_EXPOSE_DEV_SMS_CODE` 가 켜졌는데 실발송(live) 모드 → 모순된 설정.
        (property 가 노출을 막긴 하지만, 켜 둔 사람의 의도가 무엇이든 틀렸다.)
      - `BINU_ENV=production` 인데 mock → 아무도 문자를 못 받는다. 로그인 불가.
    """
    if sms_sender.dev_code_requested and sms_sender.is_live:
        raise RuntimeError(
            "BINU_EXPOSE_DEV_SMS_CODE is enabled while SMS_MODE=live. "
            "Remove BINU_EXPOSE_DEV_SMS_CODE from the environment."
        )
    if os.getenv("BINU_ENV", "").strip().lower() == "production":
        if not sms_sender.is_live:
            raise RuntimeError(
                "BINU_ENV=production requires SMS_MODE=live (SOLAPI credentials must be set). "
                f"SMS_MODE is currently {sms_sender.mode!r}."
            )
        if not (sms_sender.api_key and sms_sender.api_secret and sms_sender.sender):
            raise RuntimeError(
                "BINU_ENV=production requires SOLAPI_API_KEY / SOLAPI_API_SECRET / SOLAPI_SENDER."
            )
    if sms_sender.fallback_new_numbers:
        logger.warning(
            "BINU_SMS_FALLBACK_NEW_NUMBERS is ON — when SMS sending fails, unregistered "
            "numbers get the verification code in the HTTP response. Turn it off after the event."
        )
    if (os.getenv("BINU_REVIEW_CODE") or "").strip():
        logger.warning(
            "BINU_REVIEW_CODE is set — the Google Play review number (BINU_REVIEW_PHONE, "
            "default 010-0000-0000) skips SMS and accepts that fixed code. Use it only for a "
            "review-only account."
        )
    if sms_sender.dev_code_requested:
        logger.warning(
            "BINU_EXPOSE_DEV_SMS_CODE is ON — verification codes are returned in HTTP "
            "responses. This must never be set on a public deployment."
        )
