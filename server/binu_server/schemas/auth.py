"""인증/사용자 스키마 — /login(2단계), /register, 휴대폰 로그인·가입, ID·비밀번호 찾기 및 사용자 정보."""

from dataclasses import dataclass

from sqlmodel import SQLModel


class LoginReq(SQLModel):
    """로그인 1단계 입력.

    식별자는 **전화번호**다(2026-08 전환). `username` 은 구 APK 호환을 위해 한 릴리스만
    남겨 둔다 — 둘 다 비어 있으면 400.

    ⚠️ 자동 판별(입력값이 숫자면 번호로 본다)을 하지 않는다. 아이디가 숫자로만 이뤄질 수
    있어서, 판별을 넣는 순간 어느 축으로 조회했는지가 입력값에 따라 달라진다.
    """

    password: str
    # 새 축. 정규화는 라우터가 한다(`normalize_phone`).
    phone: str = ""
    # 레거시 축. 구 APK 만 보낸다.
    username: str = ""
    nickname: str = ""


class RegisterReq(SQLModel):
    # 비우면 서버가 만든다(2026-08 전환) — 아이디는 화면에 안 보이는 내부 식별자다.
    # 축 자체를 없앨 수는 없다: 비밀 1:1 방 id 와 모듈 슬롯 키가 이 값 위에 서 있다.
    username: str = ""
    password: str
    nickname: str = ""
    # 회원가입 SMS 게이트: 사전에 /auth/sms/verify 로 인증된 번호여야 한다.
    phone: str = ""
    # 공개 핸들 @username. 비우거나 누락 시 서버가 자동 생성(스펙 §3.1).
    handle: str | None = None


# --- 로그인 2단계 -----------------------------------------------------------
# ticket 은 /login 1단계가 발급한 불투명 토큰이다. username/phone 을 클라이언트가
# 다시 보내지 않는 이유는 auth_tickets.py 상단 참고(1단계 우회 방지).


class LoginSmsRequestReq(SQLModel):
    ticket: str


class LoginVerifyReq(SQLModel):
    ticket: str
    code: str


# --- ID 찾기 ---------------------------------------------------------------


class FindIdRequestReq(SQLModel):
    phone: str


class FindIdVerifyReq(SQLModel):
    phone: str
    code: str


# --- 비밀번호 찾기 ----------------------------------------------------------
# username 과 phone 을 함께 받아 "그 계정의 그 번호" 일 때만 인증번호를 보낸다.


class ResetPasswordRequestReq(SQLModel):
    """비밀번호 찾기 1단계.

    식별자는 **전화번호 하나**다(2026-08). 예전에는 아이디도 함께 요구했는데, 로그인
    식별자가 전화번호로 바뀌면서 사용자가 자기 아이디를 알 이유가 없어졌다 —
    "비밀번호를 잊었는데 아이디부터 대라" 가 되어 버린다.
    """

    phone: str
    # 구 APK 호환. 오면 함께 대조하고, 없으면 번호만으로 찾는다.
    username: str = ""


class ResetPasswordVerifyReq(SQLModel):
    phone: str
    code: str
    username: str = ""


class ResetPasswordConfirmReq(SQLModel):
    reset_ticket: str
    new_password: str


# --- 휴대폰 번호 + 인증번호 로그인·가입 (2026-10-27) ------------------------
# 비밀번호가 없다. 인증을 마친 번호에 계정이 있으면 곧바로 로그인, 없으면 가입 티켓을
# 받아 이름(필수)·@아이디(선택)만 채워 가입한다. 구 LoginReq/RegisterReq 는 구 앱용으로
# 그대로 둔다.


class PhoneAuthRequestReq(SQLModel):
    phone: str


class PhoneAuthVerifyReq(SQLModel):
    phone: str
    code: str


class PhoneSignupReq(SQLModel):
    # /auth/phone/verify 가 SIGNUP_REQUIRED 와 함께 준 티켓. 번호는 티켓 payload 에서만 읽는다.
    signup_ticket: str
    nickname: str = ""
    # 비우거나 누락하면 서버가 자동 생성한다(RegisterReq.handle 과 같은 규칙).
    handle: str | None = None
    # 약관 동의는 클라이언트 화면에서 받지만, 동의 없이 가입되는 경로가 없도록 서버도 본다.
    terms_agreed: bool = False


@dataclass(frozen=True)
class UserInfo:
    username: str
    password: str
    extra: str = ""
    nickname: str = ""
