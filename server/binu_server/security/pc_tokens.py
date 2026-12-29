"""PC 비누 · PC 전용 토큰과 기기 인증서.

PC 토큰은 JWT 가 아니다(`pc1_` + 32바이트 난수). 기존 API 의 JWT 검증을 통과할 수 없으니
PC 가 일반 API 를 부를 길이 처음부터 없다. 서버에는 SHA-256 해시만 남긴다.

기기 인증서 = 휴대폰 신원 키(Ed25519)가 아래 바이트에 한 서명이다. 상대 앱은 서버가 준 기기
목록을 그대로 믿지 않고, 이 서명으로 "그 계정 휴대폰이 직접 승인한 PC" 인지 확인한다.

    binu-linked-device-v1|{user_id}|{device_id}|{pc_identity_pub_base64}|{expires_ms}
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

PC_TOKEN_PREFIX = "pc1_"


def new_secret() -> str:
    return secrets.token_urlsafe(32)


def new_pc_token() -> str:
    return PC_TOKEN_PREFIX + new_secret()


def is_pc_token(token: str) -> bool:
    return token.startswith(PC_TOKEN_PREFIX) and len(token) == len(PC_TOKEN_PREFIX) + 43


def hash_secret(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def same_secret(value: str, expected_hash: str) -> bool:
    return hmac.compare_digest(hash_secret(value), expected_hash)


def certificate_bytes(user_id: str, device_id: str, pc_identity_b64: str, expires_ms: int) -> bytes:
    return f"binu-linked-device-v1|{user_id}|{device_id}|{pc_identity_b64}|{expires_ms}".encode()


def verify_device_certificate(
    *, phone_identity_b64: str, signature_b64: str, message: bytes
) -> bool:
    try:
        pub = base64.b64decode(phone_identity_b64, validate=True)
        sig = base64.b64decode(signature_b64, validate=True)
        Ed25519PublicKey.from_public_bytes(pub).verify(sig, message)
        return True
    except (ValueError, TypeError, InvalidSignature):
        return False


def decodes_to_32_bytes(value: str) -> bool:
    try:
        return len(base64.b64decode(value, validate=True)) == 32
    except (ValueError, TypeError):
        return False
