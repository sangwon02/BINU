"""Signed prekey 서명 검증 — X3DH 번들이 짝이 맞는 상태로만 저장되게 한다.

## 왜 서버가 검증하나

`GET /prekeys/{user_id}` 는 번들을 **두 테이블에서 따로 뽑아 합친다** — identity_pub 은
`NormalIdentity`, 서명은 `SignedPrekey` 에서. 둘의 짝이 어긋나면 세션을 **먼저 여는 쪽**이
`ed25519Verify(identity_pub, 0x05‖spk_pub, signature)` 에서 실패해 fail-closed 로 멈춘다.
받는 쪽은 이 경로를 안 타므로, 증상은 "상대가 먼저 보내기 전엔 내가 못 보낸다" 로 나타난다
(2026-09-08 실기기 확인).

어긋난 짝이 만들어지는 자리는 업로드다. 한 계정을 여러 기기에서 쓰면 이런 순서가 가능하다:

    기기 B · identity_B 등록 → 서버가 옛 prekey 삭제 → SPK_B 업로드      (짝 맞음)
    기기 A · identity 재등록은 건너뛰고(이미 했다고 표시) SPK_A 업로드
    서버   · identity_B + SPK_A                                          (영구 불일치)

`POST /identity/register` 는 identity 가 실제로 바뀌면 prekey 를 지우도록 이미 돼 있다.
구멍은 업로드가 서명을 **검증 없이** 저장하던 쪽이었다. 여기서 막으면 잘못된 짝이 저장되는
순간 400 으로 잡히고, 그 뒤로 그 사용자에게 말 거는 모든 사람이 조용히 실패하는 일이 없다.

## 서명 형식 (앱 `crypto/normal/x3dh/x3dh.ts` 와 동일)

    signature = Ed25519(identity_priv, 0x05 ‖ signed_prekey_pub)

`0x05` 는 X25519 공개키 도메인 태그다. raw 64B(r‖s) — DER 이 아니다.
⚠️ 앱이 이 형식을 바꾸면 여기도 함께 바꿔야 한다. 한쪽만 바꾸면 정상 업로드가 전부 400 이 된다.
"""

from __future__ import annotations

import base64

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

#: X25519 공개키 도메인 태그 (앱 `X25519_PUB_DOMAIN_TAG`).
X25519_PUB_DOMAIN_TAG = 0x05

_ED25519_PUB_LEN = 32
_SIGNATURE_LEN = 64


def _decode(value: str) -> bytes | None:
    """base64 → bytes. 형식이 깨졌으면 None (예외를 밖으로 내지 않는다)."""
    try:
        return base64.b64decode(value, validate=True)
    except (ValueError, TypeError):
        return None


def signed_prekey_signing_input(signed_prekey_pub: bytes) -> bytes:
    """서명 대상 바이트열. 앱의 `signedPrekeySigningInput` 과 1:1."""
    return bytes([X25519_PUB_DOMAIN_TAG]) + signed_prekey_pub


def verify_signed_prekey(
    *,
    identity_pub_base64: str,
    signed_prekey_pub_base64: str,
    signature_base64: str,
) -> bool:
    """SPK 서명이 이 identity 로 검증되는가. 실패 사유와 무관하게 bool 만 돌려준다.

    Fail-closed: 길이가 다르거나 base64 가 깨졌거나 검증에 실패하면 전부 False.
    절대 예외를 밖으로 내지 않는다 — 호출부는 bool 만 보고 400 을 던진다.
    """
    identity_pub = _decode(identity_pub_base64)
    spk_pub = _decode(signed_prekey_pub_base64)
    signature = _decode(signature_base64)
    if identity_pub is None or spk_pub is None or signature is None:
        return False
    if len(identity_pub) != _ED25519_PUB_LEN or len(signature) != _SIGNATURE_LEN:
        return False
    # spk_pub 는 X25519 공개키(32B) 다. 길이가 다르면 서명 대상 자체가 틀린 것이다.
    if len(spk_pub) != _ED25519_PUB_LEN:
        return False

    try:
        key = Ed25519PublicKey.from_public_bytes(identity_pub)
    except Exception:
        return False
    try:
        key.verify(signature, signed_prekey_signing_input(spk_pub))
        return True
    except InvalidSignature:
        return False
    except Exception:
        return False
