"""sms_auth 라우터: 회원가입 휴대폰 인증.

/auth/sms/request → 인증번호 발급·발송, /auth/sms/verify → 검증. 검증을 통과한 번호만
/register(auth 라우터) 의 게이트를 통과한다.
"""

import asyncio
import logging

from fastapi import APIRouter, Header, HTTPException, Request

from binu_server.api.deps import manager
from binu_server.schemas import SmsRequestReq, SmsVerifyReq
from binu_server.services.phone_verification import (
    CODE_TTL_SEC,
    VERIFY_EXPIRED,
    VERIFY_MISMATCH,
    VERIFY_NO_CODE,
    VERIFY_OK,
    VERIFY_TOO_MANY,
    generate_code,
    is_valid_kr_mobile,
    normalize_phone,
    review_code_for,
    store,
)
from binu_server.services.sms import SmsSendError, sms_sender
from binu_server.services.sms_daily_quota import client_ip, device_id, sms_daily_quota

router = APIRouter()
logger = logging.getLogger(__name__)


@router.post("/auth/sms/request")
async def sms_request(
    body: SmsRequestReq,
    request: Request,
    x_binu_device: str | None = Header(default=None),
):
    phone = normalize_phone(body.phone)
    if not is_valid_kr_mobile(phone):
        raise HTTPException(status_code=400, detail="invalid phone number")

    # 쿨다운(TOO_MANY 뒤에도 이어진다) · 시간당 발송 상한 · 오입력 잠금 중 긴 쪽만큼 기다린다
    # (services/phone_verification.py 상단 — 구 목적 스로틀). 잠긴 동안 보내 봐야 verify 가
    # 맞는 코드도 거절하니 문자를 보내지 않는다. 문구는 구 앱이 아는 쿨다운 문구 그대로다.
    wait = max(store.seconds_until_send(phone), store.seconds_until_unlocked(phone))
    if wait > 0:
        raise HTTPException(status_code=429, detail=f"resend available in {wait}s")
    review_code = review_code_for(phone)
    if review_code is not None:
        # Google Play 검토용 번호 — auth.py::_send_code 와 같다. 문자 없이 고정 인증번호.
        store.issue(phone, review_code)
        return {"status": "SENT", "expires_in_sec": CODE_TTL_SEC}
    # 하루 발송 한도 — auth.py::_raise_if_daily_limit 와 같은 규칙 · 같은 문구(2026-11-03).
    device = device_id(x_binu_device)
    ip = client_ip(request.headers, request.client.host if request.client else None)
    hit = sms_daily_quota.exceeded(phone, device=device, ip=ip)
    if hit is not None:
        raise HTTPException(
            status_code=429,
            detail=(
                f"daily sms limit reached ({hit}), "
                f"resend available in {sms_daily_quota.seconds_until_reset()}s"
            ),
        )
    # 보내기 전에 센다 — auth.py::_send_code 와 같은 이유(동시 요청), 실패하면 되돌린다.
    sms_daily_quota.record(phone, device=device, ip=ip)
    kept = False  # auth.py::_send_code 와 같다 — 보냈거나 폴백으로 내준 요청만 한도에 남는다
    try:
        code = generate_code()
        store.issue(phone, code)
        fallback = False
        try:
            # blocking HTTP(urllib) → 이벤트 루프를 막지 않도록 스레드로 위임.
            await asyncio.to_thread(sms_sender.send_verification, phone, code)
        except SmsSendError as exc:
            # auth.py::_send_code 와 같은 규칙 — 가입 안 된 번호만 응답으로 인증번호를 받는다.
            fallback = (
                sms_sender.fallback_new_numbers
                and phone.isascii()
                and not await manager.find_user_by_phone(phone)
            )
            if not fallback:
                raise HTTPException(status_code=502, detail=f"sms send failed: {exc}") from exc
            logger.warning("SMS send failed — code returned in response (new number): %s", exc)
        kept = True
    finally:
        if not kept:
            sms_daily_quota.unrecord(phone, device=device, ip=ip)

    response = {"status": "SENT", "expires_in_sec": CODE_TTL_SEC}
    # 노출 조건은 auth.py::_send_code 와 동일 — 판정은 sms.py 의 `expose_dev_code`
    # 한 곳에만 있다(두 군데가 각자 `not is_live` 를 복제하고 있었다).
    if fallback or sms_sender.expose_dev_code:
        response["dev_code"] = code
    return response


@router.post("/auth/sms/verify")
async def sms_verify(body: SmsVerifyReq):
    phone = normalize_phone(body.phone)
    result = store.verify(phone, body.code)
    if result == VERIFY_OK:
        return {"verified": True}
    if result == VERIFY_NO_CODE:
        raise HTTPException(status_code=404, detail="no verification in progress")
    if result == VERIFY_EXPIRED:
        raise HTTPException(status_code=410, detail="code expired")
    if result == VERIFY_TOO_MANY:
        raise HTTPException(status_code=429, detail="too many attempts")
    # VERIFY_MISMATCH
    assert result == VERIFY_MISMATCH
    raise HTTPException(status_code=400, detail="code mismatch")
