"""auth 라우터: /login(2단계), /register, 토큰 갱신, ID·비밀번호 찾기, /health.

로그인은 **항상** 전화번호 인증을 거친다(정책). 그래서 /login 은 더 이상 토큰을 주지
않고 "자격은 맞았다" 는 사실만 담은 불투명 티켓을 준다. 티켓 → 인증번호 발송 →
인증번호 확인 순서를 모두 통과해야 /login/verify 가 토큰을 발급한다.

ID 찾기·비밀번호 찾기도 같은 SMS 인프라를 쓰지만, purpose 스코프로 상태가 격리돼
있어 한 목적으로 받은 인증이 다른 목적의 게이트를 열지 못한다
(binu_server.services.phone_verification 참고).

휴대폰 로그인·가입(2026-10-27): 새 앱은 비밀번호 없이 번호 + 인증번호만으로 들어온다
(/auth/phone/request → /auth/phone/verify → 계정이 없으면 /auth/phone/signup). 구 앱의
/login·/register 경로는 그대로 둔다. 토큰 발급은 `_issue_session` 한 곳이라 구·신 경로가
단일 세션 정책을 똑같이 적용한다 — 새 앱 로그인이 구 앱 기기를 끊고, 반대도 같다.
"""

import asyncio
import logging

from fastapi import APIRouter, Header, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from binu_server.api.deps import (
    JWT_EXPIRE_MIN,
    create_access_token,
    get_current_session,
    manager,
)
from binu_server.api.routers.normal_e2ee.messages import (
    disconnect_user_sockets as disconnect_normal_e2ee_sockets,
)
from binu_server.db.session import get_db
from binu_server.schemas import (
    FindIdRequestReq,
    FindIdVerifyReq,
    LoginReq,
    LoginSmsRequestReq,
    LoginVerifyReq,
    PhoneAuthRequestReq,
    PhoneAuthVerifyReq,
    PhoneSignupReq,
    RegisterReq,
    ResetPasswordConfirmReq,
    ResetPasswordRequestReq,
    ResetPasswordVerifyReq,
)
from binu_server.services import twilio_verify
from binu_server.services.auth_tickets import (
    LOGIN_TICKET_TTL_SEC,
    RESET_TICKET_TTL_SEC,
    SIGNUP_TICKET_TTL_SEC,
    login_tickets,
    reset_tickets,
    signup_tickets,
)
from binu_server.services.phone_verification import (
    CODE_TTL_SEC,
    PURPOSE_FIND_ID,
    PURPOSE_LOGIN,
    PURPOSE_PHONE_AUTH,
    PURPOSE_RESET_PASSWORD,
    VERIFY_EXPIRED,
    VERIFY_MISMATCH,
    VERIFY_NO_CODE,
    VERIFY_OK,
    VERIFY_TOO_MANY,
    generate_code,
    is_valid_kr_mobile,
    is_valid_us_phone,
    mask_phone,
    normalize_phone,
    review_code_for,
    store,
)
from binu_server.services.profile_validation import validate_nickname
from binu_server.services.sms import SmsSendError, sms_sender
from binu_server.services.sms_daily_quota import client_ip, device_id, sms_daily_quota
from binu_server.services.twilio_verify import TwilioRejected

router = APIRouter()
logger = logging.getLogger(__name__)

# 문자 없이 응답으로 인증번호를 내준 번호(발송 실패 폴백). 그 코드와 거기서 나온 가입 티켓은
# "번호를 가졌다" 는 증명이 아니라서 **이미 있는 계정의 로그인에는 못 쓴다** — 코드를 받은
# 뒤 번호 주인이 가입해도 남이 그 계정에 들어가지 못하게. 휴대폰 인증 코드를 새로 발급할
# 때 지운다(새 코드가 옛 코드를 덮는다). 코드 · 티켓 스토어와 같이 프로세스 메모리다.
_unproven_phones: set[str] = set()

# bcrypt 는 72바이트까지만 해싱한다. 지금은 평문 저장(C-1)이지만, 나중에 전환할 때
# 조용히 잘리는 비밀번호가 생기지 않도록 지금부터 같은 상한을 걸어 둔다.
PASSWORD_MAX_BYTES = 72


def _raise_if_daily_limit(phone: str, *, device: str | None, ip: str | None) -> None:
    """하루 발송 한도(기기 · 번호 · IP — `services/sms_daily_quota.py`)를 다 썼으면 429.

    문구에 'resend available in {n}s'(한국 시간 자정까지)를 붙인다 — 옛 앱은 이 문구만 알아서
    "n분 뒤에 다시 요청해 주세요" 로 보여 주고, 새 앱은 앞의 'daily sms limit' 을 보고 "내일" 로 알린다.
    """
    hit = sms_daily_quota.exceeded(phone, device=device, ip=ip)
    if hit is not None:
        wait = sms_daily_quota.seconds_until_reset()
        raise HTTPException(
            status_code=429,
            detail=f"daily sms limit reached ({hit}), resend available in {wait}s",
        )


def _sender_of(request: Request, x_binu_device: str | None) -> dict:
    """하루 한도를 셀 기기 · IP."""
    return {
        "device": device_id(x_binu_device),
        "ip": client_ip(request.headers, request.client.host if request.client else None),
    }


def _uses_twilio(phone: str) -> bool:
    """미국(+1) 번호의 실발송은 Twilio 로 간다. 한국 번호와 mock 모드는 지금까지와 같다."""
    return phone.startswith("+1") and sms_sender.is_live


async def _code_for_store(phone: str, code: str, *, purpose: str) -> str:
    """스토어에 넣어 볼 인증번호. 한국 번호는 사용자가 넣은 값 그대로다.

    미국 번호는 Twilio 가 만든 번호라 스토어가 모른다 — Twilio 가 맞다고 하면 스토어의 코드를,
    아니면 빈 값(오입력)을 준다. 그래서 만료 · 1회용 · 오입력 잠금은 한국 번호와 같은 길을 탄다.
    """
    if not _uses_twilio(phone):
        return code
    if store.live_code(phone, purpose=purpose) is None:
        return code  # 받은 적 없음 · 만료 · 잠금 — 물어보지 않고 스토어가 답하게 둔다
    try:
        approved = await asyncio.to_thread(twilio_verify.check, phone, code)
    except TwilioRejected as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    except SmsSendError as exc:
        logger.warning("Twilio verification check failed: %s", exc)
        raise HTTPException(status_code=502, detail="sms check failed") from exc
    # 묻는 동안 다른 요청이 잠금을 채웠거나 새 코드를 받았을 수 있다 — 스토어를 다시 읽는다.
    return (store.live_code(phone, purpose=purpose) or code) if approved else ""


async def _send_code(
    phone: str, *, purpose: str, device: str | None = None, ip: str | None = None
) -> dict:
    """인증번호 발급 → SMS 발송 → 표준 응답. 쿨다운/발송 실패는 HTTPException.

    /auth/sms/request 와 절차가 동일해 목적별로 재사용한다(로그인·ID 찾기·비번 찾기·
    휴대폰 로그인). 쿨다운 · 시간당 발송 상한 · 오입력 잠금은 모든 목적이 같은 식으로
    묻는다(services/phone_verification.py 상단 — 스로틀). 목적별 차이(잠금 상한, 성공 뒤
    쿨다운)는 스토어가 정한다.
    """
    # 잠긴 동안 보내 봐야 verify 가 맞는 코드도 거절한다 — "받기 → 거절 → 다시 받기" 고리로
    # 문자만 나간다. 잠금이 풀릴 때까지를 쿨다운과 같은 문구로 알려 준다(앱 매퍼가
    # 'resend available in' 으로 매칭한다 — 구 앱도 같다).
    wait = max(
        store.seconds_until_send(phone, purpose=purpose),
        store.seconds_until_unlocked(phone, purpose=purpose),
    )
    if wait > 0:
        raise HTTPException(status_code=429, detail=f"resend available in {wait}s")
    review_code = review_code_for(phone)
    if review_code is not None:
        # Google Play 검토용 번호 — 문자를 보내지 않고 고정 인증번호를 발급한다(`review_code_for`).
        # 문자 비용이 없으니 하루 한도에 세지 않는다. 쿨다운 · 잠금은 위에서 이미 봤다.
        store.issue(phone, review_code, purpose=purpose)
        if purpose == PURPOSE_PHONE_AUTH:
            _unproven_phones.discard(phone)
        return {"status": "SENT", "expires_in_sec": CODE_TTL_SEC}
    _raise_if_daily_limit(phone, device=device, ip=ip)
    # 한도는 보내기 **전에** 센다 — 보낸 뒤에 세면 동시에 들어온 요청이 모두 위 확인을 통과해
    # 상한보다 많이 나간다. 발송이 실패하면 되돌린다(실패한 요청은 예전처럼 세지 않는다).
    sms_daily_quota.record(phone, device=device, ip=ip)
    kept = False  # 문자가 나갔거나 폴백으로 코드를 내준 요청만 한도에 남는다
    try:
        code = generate_code()
        store.issue(phone, code, purpose=purpose)
        if purpose == PURPOSE_PHONE_AUTH:
            # 표식은 "지금 스토어에 있는 코드" 를 가리킨다 — 새 코드는 아직 아무에게도 안 나갔다.
            # 발송이 끝난 뒤에 지우면, 늦게 끝난 옛 발송이 더 새 폴백 코드의 표식을 지운다.
            _unproven_phones.discard(phone)
        fallback = False
        try:
            # blocking HTTP(urllib) → 이벤트 루프를 막지 않도록 스레드로 위임.
            if _uses_twilio(phone):
                await asyncio.to_thread(twilio_verify.start, phone)
            else:
                await asyncio.to_thread(sms_sender.send_verification, phone, code)
        except TwilioRejected as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
        except SmsSendError as exc:
            # 발송 실패(솔라피 한도 소진 등) — 켜 둔 서버는 가입 안 된 번호의 가입만 이어 준다.
            # 가입된 번호는 그대로 실패: 번호만 알면 로그인되는 길을 열지 않는다.
            fallback = (
                purpose == PURPOSE_PHONE_AUTH
                and sms_sender.fallback_new_numbers
                # 미국 번호는 폴백이 없다 — 사기로 막히거나 안 보내는 나라(캐나다도 +1)의 번호를
                # 일부러 골라 문자 없이 가입하지 못하게.
                and not phone.startswith("+1")
                and phone.isascii()  # 전각 숫자 번호로 발송 거절을 일부러 일으키지 못하게
                and not await manager.find_user_by_phone(phone)
            )
            if not fallback:
                raise HTTPException(status_code=502, detail=f"sms send failed: {exc}") from exc
            logger.warning("SMS send failed — code returned in response (new number): %s", exc)
            _unproven_phones.add(phone)
        kept = True
    finally:
        # 502 든 예상 못 한 오류든 요청 취소든, 보내지 못한 요청은 한도에서 뺀다.
        if not kept:
            sms_daily_quota.unrecord(phone, device=device, ip=ip)

    response = {"status": "SENT", "expires_in_sec": CODE_TTL_SEC}
    # `BINU_EXPOSE_DEV_SMS_CODE` 를 명시적으로 켠 개발/테스트 환경에서만 코드를 응답에
    # 실어 클라이언트·테스트가 자동 검증할 수 있게 한다. 예전엔 `not is_live` 였는데,
    # SMS_MODE 기본값이 mock 이라 env 한 줄을 빠뜨린 배포가 로그인·비번재설정 인증번호를
    # 그대로 돌려줬다(services/sms.py 상단 주석). 판정은 sms.py 한 곳으로 모았다.
    if fallback or sms_sender.expose_dev_code:
        response["dev_code"] = code
    return response


def _check_code(phone: str, code: str, *, purpose: str) -> None:
    """인증번호 검증. 실패면 /auth/sms/verify 와 동일한 상태코드/문구로 raise.

    구 목적이 오입력 잠금 중이면 스토어가 TOO_MANY 를 돌려줘 429 'too many attempts' 가
    된다(구 앱이 아는 문구 그대로 — 'retry in' 을 붙이지 않는다).
    """
    result = store.verify(phone, code, purpose=purpose)
    if result == VERIFY_OK:
        return
    if result == VERIFY_NO_CODE:
        raise HTTPException(status_code=404, detail="no verification in progress")
    if result == VERIFY_EXPIRED:
        raise HTTPException(status_code=410, detail="code expired")
    if result == VERIFY_TOO_MANY:
        raise HTTPException(status_code=429, detail="too many attempts")
    # VERIFY_MISMATCH
    assert result == VERIFY_MISMATCH
    raise HTTPException(status_code=400, detail="code mismatch")


def _require_login_ticket(ticket: str) -> dict:
    """로그인 티켓 payload 조회. 없거나 만료면 404.

    peek 이라 소비하지 않는다 — 인증번호 재발송·재입력이 같은 티켓으로 가능해야 한다.
    """
    payload = login_tickets.peek(ticket)
    if not payload:
        raise HTTPException(status_code=404, detail="invalid or expired ticket")
    return payload


async def _require_matching_account(username: str, phone: str) -> str:
    """이 번호의 계정을 찾아 canonical username 을 돌려준다.

    `username` 이 오면(구 APK) 함께 대조한다. 안 오면 번호만으로 찾는다 — 로그인
    식별자가 전화번호로 바뀐 뒤로는 사용자가 자기 아이디를 모를 수 있기 때문이다.

    미존재·불일치를 같은 404 로 합치는 이유: 어느 쪽이 틀렸는지 알려주면 임의의
    아이디로 "이 번호가 이 계정의 번호인지" 를 탐색할 수 있다.
    """
    if username:
        account = await manager.find_account_phone(username)
        if not account or not account[1] or account[1] != phone:
            raise HTTPException(status_code=404, detail="no matching account")
        return account[0]

    found = await manager.find_user_by_phone(phone)
    if not found:
        raise HTTPException(status_code=404, detail="no matching account")
    return found[0]


async def _issue_session(username: str) -> dict:
    """새 로그인 세대를 열고 토큰 응답을 만든다. `/login/verify` 와 휴대폰 로그인·가입 공용.

    구 앱(/login/verify)과 새 앱(/auth/phone/*)이 **같은 함수**를 타야 서로를 똑같이
    끊는다 — 한쪽만 세대를 올리거나 소켓 하나를 빠뜨리면 쫓겨났어야 할 기기가 살아남는다.
    `username` 은 DB 저장값(canonical)이어야 한다. begin_new_session 이 정확 일치로 찾고,
    토큰 sub 도 후속 호출이 case-sensitive 로 매칭한다.
    """
    # 단일 세션 정책(2026-09-08) — 한 계정은 한 기기에서만 로그인 상태를 유지한다.
    #
    # 세대를 먼저 올리고(=이전 기기 토큰이 그 즉시 무효) 그 다음에 소켓을 끊는다.
    # 순서를 뒤집으면 끊긴 기기가 아직 유효한 옛 토큰으로 곧바로 재접속해 되살아난다.
    session_epoch = await manager.begin_new_session(username)
    # 소켓 레지스트리가 둘이다. 레거시 /ws 는 manager.user_conns, 정상채팅
    # (/messages/subscribe · /kauthor/relay)은 normal_e2ee.messages._connections —
    # 한쪽만 끊으면 쫓겨난 기기가 남은 소켓으로 봉투를 계속 받아 간다.
    await manager.disconnect_all_sessions(username)
    await disconnect_normal_e2ee_sockets(username)
    nickname, handle = await manager.get_display_identity(username)
    return {
        "access_token": create_access_token(username, session_epoch),
        "token_type": "bearer",
        "expires_in_minutes": JWT_EXPIRE_MIN,
        "username": username,
        "nickname": nickname,
        "handle": handle,
    }


def _consume_signup_ticket(ticket: str) -> None:
    """가입 티켓을 소비한다. 이미 다른 요청이 썼거나 만료됐으면 404.

    peek 과 consume 사이에 같은 티켓의 다른 요청(가입 버튼 연타)이 먼저 끝났을 수 있다.
    소비에 성공한 요청만 세션을 받게 해 한 티켓에서 토큰이 하나만 나오게 한다 — 둘 다
    받으면 나중 것이 앞의 것을 단일 세션 정책으로 끊어 앱이 곧바로 로그아웃된다.
    PHONE_TAKEN 쪽만 쓴다 — 행을 만든 CREATED 요청은 소비 결과와 상관없이 세션을 받는다.
    """
    if signup_tickets.consume(ticket) is None:
        raise HTTPException(status_code=404, detail="invalid or expired ticket")


@router.post(
    "/login",
    tags=["인증 (Auth)"],
    summary="로그인 1단계 — 자격 확인 후 전화번호 인증 티켓 발급",
)
async def login(body: LoginReq):
    if not body.password or (not body.phone and not body.username):
        raise HTTPException(status_code=400, detail="phone/password required")

    if body.phone:
        # 전화번호 축. 계정을 못 찾은 것과 비밀번호가 틀린 것을 **같은 401** 로 합친다 —
        # 문구가 갈리면 번호만 넣어 보며 가입 여부를 캐낼 수 있다(계정 열거).
        phone_normalized = normalize_phone(body.phone)
        found = await manager.find_user_by_phone(phone_normalized)
        if not found:
            raise HTTPException(status_code=401, detail="invalid credentials")
        identifier = found[0]
    else:
        # 레거시 아이디 축(구 APK). 기존 문구를 그대로 둔다.
        identifier = body.username

    status_, canonical = await manager.verify_credentials(identifier, body.password)
    if status_ == "NOT_REGISTERED":
        raise HTTPException(
            status_code=401,
            detail="invalid credentials" if body.phone else "not registered",
        )
    if status_ == "INVALID_PASSWORD":
        raise HTTPException(status_code=401, detail="invalid credentials")

    canonical = canonical or identifier
    account = await manager.find_account_phone(canonical)
    phone = account[1] if account else None
    if not phone:
        # 번호 없이 만들어진 레거시 행 — 2단계를 밟을 수단이 없다. 앱이 고객센터로 안내한다.
        raise HTTPException(status_code=409, detail="phone not registered for this account")

    ticket = login_tickets.issue({"username": canonical, "phone": phone}, LOGIN_TICKET_TTL_SEC)
    return {
        "status": "PHONE_VERIFICATION_REQUIRED",
        "ticket": ticket,
        "phone_masked": mask_phone(phone),
        "expires_in_sec": LOGIN_TICKET_TTL_SEC,
    }


@router.post(
    "/login/sms/request",
    tags=["인증 (Auth)"],
    summary="로그인 2단계 — 등록된 번호로 인증번호 발송",
)
async def login_sms_request(
    body: LoginSmsRequestReq,
    request: Request,
    x_binu_device: str | None = Header(default=None),
):
    # 번호는 티켓 payload 에서만 가져온다 — 클라이언트가 보낸 번호는 믿지 않는다.
    payload = _require_login_ticket(body.ticket)
    return await _send_code(
        payload["phone"], purpose=PURPOSE_LOGIN, **_sender_of(request, x_binu_device)
    )


@router.post(
    "/login/verify",
    tags=["인증 (Auth)"],
    summary="로그인 2단계 — 인증번호 확인 후 액세스 토큰 발급",
)
async def login_verify(body: LoginVerifyReq):
    payload = _require_login_ticket(body.ticket)
    phone = payload["phone"]
    _check_code(phone, body.code, purpose=PURPOSE_LOGIN)
    # 성공한 티켓은 1회용 — 같은 티켓으로 토큰을 두 번 받을 수 없다.
    login_tickets.consume(body.ticket)
    store.consume_verified(phone, purpose=PURPOSE_LOGIN)
    # JWT 토큰의 sub 는 DB 저장값(원래 케이스)을 쓴다 — 후속 호출이 case-sensitive 매칭.
    # username 을 응답에도 싣는다: 로그인 조회는 대소문자 무시라 앱이 입력한 케이스
    # ("bob")와 서버가 라우팅하는 케이스("Bob")가 갈릴 수 있다. 앱은 이 값을 자기
    # 아이덴티티(selfUsername · K_author self-check 등)로 쓰므로 어긋나면 자기 메시지를
    # 남의 것으로 판정한다. canonical 을 알려 주는 경로가 로그인 응답이다.
    # nickname·handle 도 함께 준다. 아이디가 서버 생성값(u+12자)이 된 뒤로 앱이
    # username 을 표시명으로 재사용하면 **난수가 이름 자리에 뜬다**. 구 /register 는
    # 가입하면서 토큰을 함께 주지만(자동 로그인) 응답에 nickname 을 싣지 않으므로, 구 앱이
    # 서버에서 표시명을 받는 경로는 여기다. 휴대폰 로그인·가입도 같은 `_issue_session`
    # 응답을 쓴다.
    return await _issue_session(payload["username"])


@router.post(
    "/auth/refresh",
    tags=["인증 (Auth)"],
    summary="액세스 토큰 갱신 — 같은 로그인 세대로 새 토큰 발급",
)
async def refresh_access_token(authorization: str | None = Header(default=None)):
    """아직 유효한 토큰을 같은 로그인 세대의 새 토큰으로 바꿔 준다.

    토큰 수명이 7일이던 때 갱신 경로가 없어서, 앱을 매일 쓰는 사람도 로그인한 지 7일이
    지나면 첫 요청이 401(Token expired) → 로그아웃이었다. 앱은 켜질 때 · 앞으로 나올 때
    토큰 나이를 보고 여기를 부른다. 지금 수명은 30일(`JWT_EXPIRE_MIN`)이고, 갱신하면 그
    시점부터 다시 30일이다 — 한 달 안에 한 번이라도 앱을 열면 로그인이 이어진다.

    인증은 다른 엔드포인트와 **같은** 검증을 탄다(`get_current_session`). 그래서
    - 만료된 토큰은 401 "Token expired" — 갱신으로 되살릴 수 없다(만료 = 다시 로그인).
    - 다른 기기에서 로그인해 세대가 넘어간 토큰은 401 "session superseded".
    - 헤더가 없으면 401 "Bearer token required".

    ⚠️ 세대를 올리지 않고 소켓도 끊지 않는다. 같은 기기가 같은 로그인을 이어 가는 것이라
    `/login/verify` 와 달리 끊을 이전 기기가 없다. 새 토큰의 세대는 방금 검증을 통과한
    값이다 — 검증 뒤에 DB 를 다시 읽으면 그 사이 다른 기기의 로그인이 올린 세대를 실어
    **쫓겨났어야 할 기기가 되살아난다.** 반대로 검증 직후 다른 기기가 로그인하면 여기서
    준 토큰은 곧바로 무효라 정책이 새지 않는다.

    계정 행이 없으면(운영 DB 초기화 · 계정 삭제) 404 다. 토큰을 새로 줄 계정이 없다.
    앱은 404 를 "갱신을 모르는 구 서버" 로 보고 조용히 넘어가며, 계정 없음은 `GET /me`
    404 경로가 따로 처리한다.
    """
    username, session_epoch = await get_current_session(authorization)
    if session_epoch is None:
        raise HTTPException(status_code=404, detail="not registered")
    return {
        "access_token": create_access_token(username, session_epoch),
        "token_type": "bearer",
        "expires_in_minutes": JWT_EXPIRE_MIN,
    }


@router.post("/register", tags=["인증 (Auth)"], summary="회원가입 — 사전 SMS 인증 필수")
async def register(body: RegisterReq):
    # 회원가입 SMS 게이트: 사전에 /auth/sms/verify 로 인증된 번호여야 한다.
    phone = normalize_phone(body.phone)
    if not phone or not store.is_verified(phone):
        raise HTTPException(status_code=403, detail="phone not verified")

    # 가입에도 재설정과 **같은** 상한을 건다. 예전엔 /auth/reset-password/confirm 에만
    # 있어서, 73바이트 이상 비밀번호로 가입은 되는데 같은 비밀번호로 재설정만 400 이
    # 나는 비대칭이 있었다. bcrypt 전환 시 조용히 잘리는 계정을 막는 게 이 상한의
    # 목적인데, 정작 계정이 만들어지는 경로가 뚫려 있으면 의미가 없다.
    if len((body.password or "").encode("utf-8")) > PASSWORD_MAX_BYTES:
        raise HTTPException(status_code=400, detail="password too long")

    status_, extra = await manager.register_user(
        body.username, body.password, body.nickname, phone, body.handle
    )
    if status_ == "INVALID":
        raise HTTPException(status_code=400, detail="invalid username")
    if status_ == "USERNAME_INVALID":
        # extra 에 사용자에게 노출할 사유(한국어)가 담겨 있다.
        raise HTTPException(status_code=400, detail=extra or "invalid username")
    if status_ == "HANDLE_INVALID":
        # extra 에 사용자에게 노출할 사유가 담겨 있다.
        raise HTTPException(status_code=400, detail=extra or "invalid handle")
    if status_ == "HANDLE_TAKEN":
        raise HTTPException(status_code=409, detail="handle already taken")
    if status_ == "PHONE_TAKEN":
        raise HTTPException(status_code=409, detail="phone already registered")
    if status_ == "CREATED":
        # extra = "handle	username". 아이디는 서버가 만들었을 수 있으므로 요청 body 가
        # 아니라 이 값을 정본으로 쓴다 — 안 그러면 자동 생성 계정의 토큰 sub 가 빈다.
        created_handle, _, created_username = (extra or "").partition("	")
        # 1회용 — 가입 완료 후 verified 상태 소비.
        store.consume_verified(phone)
        # 방금 SMS 인증을 마친 참이라 로그인 2단계를 다시 시키지 않고 토큰을 함께 준다
        # (실발송 크레딧 낭비 방지). sub 는 저장된 값 = 정규화(strip)된 username.
        return {
            "status": status_,
            "handle": created_handle or None,
            # /login/verify 와 같은 축을 맞춘다 — 앱이 세션 아이디로 삼을 값은
            # 서버가 저장한 값이어야 한다(validate_username 이 strip 만 한다).
            "username": created_username,
            # 갓 만든 행이라 session_epoch 은 기본값 0 이고, 토큰도 0 을 싣는다 —
            # 단일 세션 검증(api/deps.py)이 그대로 통과한다. 끊을 이전 기기도 없으므로
            # 여기서 세대를 올릴 이유가 없다.
            "access_token": create_access_token(created_username),
            "token_type": "bearer",
            "expires_in_minutes": JWT_EXPIRE_MIN,
        }
    return {"status": status_}


@router.post(
    "/auth/phone/request",
    tags=["인증 (Auth)"],
    summary="휴대폰 로그인·가입 1단계 — 인증번호 발송",
)
async def phone_auth_request(
    body: PhoneAuthRequestReq,
    request: Request,
    x_binu_device: str | None = Header(default=None),
):
    """번호로 인증번호를 보낸다. 가입된 번호든 아니든 **같은 응답**이다.

    응답이 갈리면 번호만 넣어 보며 가입 여부를 캐낼 수 있다(계정 열거). 계정이 있는지는
    인증을 통과한 뒤에 /auth/phone/verify 가 알려 준다.

    쿨다운이 인증 성공·시도 초과 뒤에도 이어지고, 번호당 시간당 발송 수에 상한이 있다
    (services/phone_verification.py 상단 — 스로틀). 검증이 잠긴 번호에도 보내지 않는다.
    셋 다 `_send_code` 가 본다.
    """
    phone = normalize_phone(body.phone)
    # 미국 번호는 이 경로(새 앱)만 받는다. 실발송인데 Twilio 값이 없으면 예전처럼 거절한다.
    us_ok = is_valid_us_phone(phone) and (not sms_sender.is_live or twilio_verify.configured())
    if not us_ok and not is_valid_kr_mobile(phone):
        raise HTTPException(status_code=400, detail="invalid phone number")
    return await _send_code(phone, purpose=PURPOSE_PHONE_AUTH, **_sender_of(request, x_binu_device))


def _raise_if_phone_auth_locked(phone: str) -> None:
    """휴대폰 로그인 번호가 오입력 잠금 중이면 429 'too many attempts, retry in {n}s'.

    코드별 시도 초과("too many attempts")와 문구를 가른다 — 잠금은 새 코드로 풀리지 않으므로
    앱이 "다시 받아 주세요" 가 아니라 기다리라고 안내해야 한다(앱 매퍼가 'retry in' 으로 매칭).
    """
    locked_for = store.seconds_until_unlocked(phone, purpose=PURPOSE_PHONE_AUTH)
    if locked_for > 0:
        raise HTTPException(status_code=429, detail=f"too many attempts, retry in {locked_for}s")


@router.post(
    "/auth/phone/verify",
    tags=["인증 (Auth)"],
    summary="휴대폰 로그인·가입 2단계 — 인증번호 확인 후 로그인 또는 가입 티켓 발급",
)
async def phone_auth_verify(body: PhoneAuthVerifyReq):
    """인증을 통과한 번호에 계정이 있으면 로그인(LOGGED_IN), 없으면 가입 티켓(SIGNUP_REQUIRED).

    비밀번호는 보지 않는다 — 번호를 가졌다는 증명이 곧 로그인이다. 구 앱으로 만든 계정도
    같은 번호로 들어온다. 실패 문구는 /auth/sms/verify 와 같다(앱 매퍼 계약). 번호 잠금만
    'too many attempts, retry in {n}s' 로 따로 말한다 — 잠금을 건 그 오입력부터다.
    """
    phone = normalize_phone(body.phone)
    # 잠금이 코드 검사보다 먼저다 — 잠긴 동안에는 맞는 코드도 받지 않아야 추측 횟수에
    # 상한이 생긴다. 오입력 기록은 store.verify 가 남긴다.
    _raise_if_phone_auth_locked(phone)
    code = await _code_for_store(phone, body.code, purpose=PURPOSE_PHONE_AUTH)
    try:
        _check_code(phone, code, purpose=PURPOSE_PHONE_AUTH)
    except HTTPException as exc:
        # 오입력(400 'code mismatch')과 코드별 시도 초과(429 'too many attempts')는 오입력
        # 기록을 남긴다. 이번 시도가 시간당 상한을 채웠으면 그 자리에서 잠금 문구로 답한다 —
        # 상한을 채운 시도가 코드별 시도 초과와 겹치면(기본값 코드당 5회 · 시간당 5회면 첫
        # 코드의 5번째) 그대로 두면 앱이 "다시 받아 주세요" 를 띄우고 사용자는 재발송을
        # 눌러 보고서야 기다려야 한다는 걸 안다. 잠기지 않았으면 원래 문구 그대로다.
        if exc.status_code in (400, 429):
            _raise_if_phone_auth_locked(phone)
        raise
    store.consume_verified(phone, purpose=PURPOSE_PHONE_AUTH)

    unproven = phone in _unproven_phones
    found = await manager.find_user_by_phone(phone)
    if found:
        if unproven:
            # 폴백 코드를 받은 뒤 그 번호로 계정이 생겼다 — 문자를 받은 적이 없으니 들여보내지
            # 않는다(`_unproven_phones`). 문구는 모든 앱 버전이 아는 오입력 문구다.
            raise HTTPException(status_code=400, detail="code mismatch")
        # found[0] 은 DB 저장값(canonical) 이다.
        return {"status": "LOGGED_IN", **(await _issue_session(found[0]))}

    # 계정이 없다 — 방금 인증된 번호는 티켓 payload 에만 담는다. 가입 요청이 번호를 다시
    # 보내게 하면 인증 없이 남의 번호로 가입할 수 있다.
    ticket = signup_tickets.issue({"phone": phone, "unproven": unproven}, SIGNUP_TICKET_TTL_SEC)
    # 추천 @아이디는 예약하지 않는다(/handle/suggest 와 같다). 가입 때 비워 보내면 서버가
    # 그 순간 다시 만든다.
    suggested = await manager.suggest_handle()
    return {
        "status": "SIGNUP_REQUIRED",
        "signup_ticket": ticket,
        "expires_in_sec": SIGNUP_TICKET_TTL_SEC,
        "suggested_handle": suggested["handle"],
    }


@router.post(
    "/auth/phone/signup",
    tags=["인증 (Auth)"],
    summary="휴대폰 가입 — 가입 티켓 + 이름으로 계정 생성 후 로그인",
)
async def phone_signup(body: PhoneSignupReq):
    """가입 티켓의 번호로 계정을 만들고 곧바로 로그인 토큰을 준다.

    티켓은 실패로 태우지 않는다 — @아이디 충돌·이름 오류는 고쳐서 같은 티켓으로 다시
    보내면 된다. 계정을 만들었거나 그 번호의 계정으로 로그인시킬 때만 소비한다.
    """
    payload = signup_tickets.peek(body.signup_ticket)
    if not payload:
        raise HTTPException(status_code=404, detail="invalid or expired ticket")
    if not body.terms_agreed:
        raise HTTPException(status_code=400, detail="terms not agreed")
    try:
        # 구 /register 는 닉네임을 검사하지 않았다(VARCHAR(100) 을 넘기면 Postgres 가 500).
        nickname = validate_nickname(body.nickname)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    phone = payload["phone"]
    # 공백뿐인 @아이디도 "비움" 으로 본다 → 서버가 자동 생성.
    handle = (body.handle or "").strip() or None

    try:
        # 아이디는 서버가 만들고(username=""), 비밀번호는 없다(None → 아무도 모르는 해시).
        status_, extra = await manager.register_user("", None, nickname, phone, handle)
    except IntegrityError:
        # 중복 검사와 INSERT 사이에 다른 요청이 같은 번호(또는 @아이디)로 먼저 커밋해 부분
        # 유니크 인덱스가 막았다. 번호가 잡혀 있으면 아래 PHONE_TAKEN 과 같은 경우다.
        if await manager.find_user_by_phone(phone):
            status_, extra = "PHONE_TAKEN", None
        else:
            status_, extra = ("HANDLE_TAKEN" if handle else "CONFLICT"), None

    if status_ == "HANDLE_INVALID":
        # extra 에 사용자에게 노출할 사유가 담겨 있다.
        raise HTTPException(status_code=400, detail=extra or "invalid handle")
    if status_ == "HANDLE_TAKEN":
        raise HTTPException(status_code=409, detail="handle already taken")
    if status_ == "PHONE_TAKEN":
        # 티켓을 받은 뒤 그 번호로 계정이 생겼다(구 앱 /register 와 경합 등). 방금 번호를
        # 가졌음을 증명했으므로 그 계정으로 로그인시킨다 — 지금 /auth/phone/verify 를
        # 다시 불렀다면 했을 일과 같다.
        found = await manager.find_user_by_phone(phone)
        if not found or payload.get("unproven"):
            # 그 사이 계정이 사라졌다. 티켓을 살려 두어 다시 가입할 수 있게 한다.
            # 폴백 코드로 받은 티켓(unproven)은 번호를 증명한 적이 없어 로그인시키지 않는다.
            raise HTTPException(status_code=409, detail="phone already registered")
        _consume_signup_ticket(body.signup_ticket)
        return {"status": "LOGGED_IN", **(await _issue_session(found[0]))}
    if status_ == "CREATED":
        # 소비 결과는 보지 않는다. 행은 이미 커밋됐다 — 그 사이 티켓이 만료됐거나(TTL 끝자락)
        # 같은 티켓의 다른 요청이 PHONE_TAKEN 쪽에서 먼저 소비했어도, 행을 만든 이 요청이
        # 세션의 주인이다. 여기서 404 를 주면 계정은 생겼는데 앱은 "만료" 를 띄운다. 번호당
        # CREATED 는 한 번뿐이다(users.phone 부분 유니크 인덱스).
        signup_tickets.consume(body.signup_ticket)
        # extra = "handle\tusername". 아이디는 서버가 만들었으므로 이 값이 정본이다.
        created_username = (extra or "").partition("\t")[2]
        # 새 행이라 끊을 이전 기기는 없지만, 로그인과 같은 응답·세대 규칙을 쓴다.
        return {"status": "CREATED", **(await _issue_session(created_username))}
    # 자동 생성 아이디·@아이디가 경합으로 겹친 경우 등 — 티켓이 살아 있어 다시 보내면 된다.
    raise HTTPException(status_code=409, detail="signup conflict")


@router.post(
    "/auth/find-id/request",
    tags=["인증 (Auth)"],
    summary="ID 찾기 1단계 — 인증번호 발송",
)
async def find_id_request(
    body: FindIdRequestReq,
    request: Request,
    x_binu_device: str | None = Header(default=None),
):
    phone = normalize_phone(body.phone)
    if not is_valid_kr_mobile(phone):
        raise HTTPException(status_code=400, detail="invalid phone number")
    # 이 404 는 번호의 가입 여부를 노출한다. 감수하는 이유: "전화번호로 ID 찾기" 는
    # 본질적으로 그 정보를 돌려주는 기능이고(성공 응답이 이미 계정 존재를 말한다),
    # 미가입 번호에 문자를 쏴봐야 사용자는 영영 답을 못 얻고 크레딧만 나간다.
    if not await manager.find_user_by_phone(phone):
        raise HTTPException(status_code=404, detail="no account for this phone")
    return await _send_code(phone, purpose=PURPOSE_FIND_ID, **_sender_of(request, x_binu_device))


@router.post(
    "/auth/find-id/verify",
    tags=["인증 (Auth)"],
    summary="ID 찾기 2단계 — 인증번호 확인 후 아이디 반환",
)
async def find_id_verify(body: FindIdVerifyReq):
    phone = normalize_phone(body.phone)
    # 계정 확인이 먼저 — 그 사이 탈퇴했다면 인증번호 시도 횟수를 축내지 않는다.
    found = await manager.find_user_by_phone(phone)
    if not found:
        raise HTTPException(status_code=404, detail="no account for this phone")
    _check_code(phone, body.code, purpose=PURPOSE_FIND_ID)
    store.consume_verified(phone, purpose=PURPOSE_FIND_ID)
    username, handle = found
    return {"username": username, "handle": handle}


@router.post(
    "/auth/reset-password/request",
    tags=["인증 (Auth)"],
    summary="비밀번호 찾기 1단계 — 인증번호 발송",
)
async def reset_password_request(
    body: ResetPasswordRequestReq,
    request: Request,
    x_binu_device: str | None = Header(default=None),
):
    phone = normalize_phone(body.phone)
    if not is_valid_kr_mobile(phone):
        raise HTTPException(status_code=400, detail="invalid phone number")
    await _require_matching_account(body.username, phone)
    return await _send_code(
        phone, purpose=PURPOSE_RESET_PASSWORD, **_sender_of(request, x_binu_device)
    )


@router.post(
    "/auth/reset-password/verify",
    tags=["인증 (Auth)"],
    summary="비밀번호 찾기 2단계 — 인증번호 확인 후 재설정 티켓 발급",
)
async def reset_password_verify(body: ResetPasswordVerifyReq):
    phone = normalize_phone(body.phone)
    canonical = await _require_matching_account(body.username, phone)
    _check_code(phone, body.code, purpose=PURPOSE_RESET_PASSWORD)
    store.consume_verified(phone, purpose=PURPOSE_RESET_PASSWORD)
    # 새 비밀번호는 별도 요청으로 받는다 — 대상 계정은 티켓에만 담아 클라이언트가
    # 임의의 계정으로 바꿔치기하지 못하게 한다.
    ticket = reset_tickets.issue({"username": canonical, "phone": phone}, RESET_TICKET_TTL_SEC)
    return {"reset_ticket": ticket, "expires_in_sec": RESET_TICKET_TTL_SEC}


@router.post(
    "/auth/reset-password/confirm",
    tags=["인증 (Auth)"],
    summary="비밀번호 찾기 3단계 — 새 비밀번호 저장",
)
async def reset_password_confirm(body: ResetPasswordConfirmReq):
    # 검증에 실패했다고 티켓을 태우면 오타 한 번에 처음부터 다시 해야 한다 → 성공 시에만 소비.
    payload = reset_tickets.peek(body.reset_ticket)
    if not payload:
        raise HTTPException(status_code=404, detail="invalid or expired reset ticket")

    new_password = body.new_password or ""
    if not new_password.strip():
        raise HTTPException(status_code=400, detail="password required")
    if len(new_password.encode("utf-8")) > PASSWORD_MAX_BYTES:
        raise HTTPException(status_code=400, detail="password too long")

    if not await manager.set_password(payload["username"], new_password):
        # 인증과 저장 사이에 계정이 사라진 경우.
        raise HTTPException(status_code=404, detail="not registered")
    reset_tickets.consume(body.reset_ticket)
    return {"status": "OK", "username": payload["username"]}


@router.get("/health", tags=["시스템 (System)"], summary="헬스체크 — DB 연결 확인")
async def health_check():
    try:
        async with get_db() as db:
            await db.execute(select(1))
        return {"status": "healthy", "database": "connected"}
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Service unhealthy: {exc}") from exc
