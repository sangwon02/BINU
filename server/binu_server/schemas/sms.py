"""회원가입 SMS 본인인증 스키마 — /auth/sms/request, /auth/sms/verify."""

from sqlmodel import SQLModel


class SmsRequestReq(SQLModel):
    phone: str


class SmsVerifyReq(SQLModel):
    phone: str
    code: str
