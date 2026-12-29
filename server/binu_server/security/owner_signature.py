"""Owner ECDSA(P-256) 서명 검증 — 비밀 단체채팅 멤버 리스트 무결성.

docs/SECRET_GROUP_CHAT_DESIGN.md §3.1:
    member_list_signature = ECDSA(owner_identity_key, epoch_be4 || sha256(member_list_json))

서버는 owner 의 identity_key 를 users/devices 에 저장된 등록 공개키로 참조하여
멤버 리스트를 위변조할 수 없도록 검증만 수행. 앱은 서명 실패 → fail-closed.

Wire format:
  - member_list_json: canonical JSON of sorted member usernames, e.g. '["alice","bob"]'
  - signed_bytes    = epoch (4B big-endian, unsigned) || sha256(member_list_json.encode())
  - signature       : raw r||s (64B, hex-encoded on the wire = 128 chars). NOT DER.

  Raw r||s 는 크로스플랫폼 상호운용을 위해 채택 — DER 는 파서 편차가 있어
  BLE/앱 wire 관례(고정 크기)와 어긋난다.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from cryptography.hazmat.primitives.serialization import load_der_public_key

_CURVE = ec.SECP256R1()
_SIGNATURE_RAW_LEN = 64  # r(32) || s(32)


def canonical_member_list_json(members: Iterable[str]) -> str:
    """canonical form 정렬된 username 배열. 서명 대상 · 저장 대상 일치용.

    빈 배열은 유효 — owner 만 있는 방 (첫 생성 시) 도 포함 가능.
    """
    sorted_unique = sorted(set(members))
    return json.dumps(sorted_unique, ensure_ascii=False, separators=(",", ":"))


def signed_payload(epoch: int, member_list_json: str) -> bytes:
    """서명 대상 바이트열. epoch_be4 || sha256(member_list_json_utf8)."""
    if not isinstance(epoch, int) or epoch < 0 or epoch > 0xFFFFFFFF:
        raise ValueError("epoch must be uint32 (0..2^32-1)")
    epoch_be = epoch.to_bytes(4, "big", signed=False)
    digest = hashlib.sha256(member_list_json.encode("utf-8")).digest()
    return epoch_be + digest


def verify_owner_signature(
    *,
    owner_public_key_der: bytes,
    epoch: int,
    member_list_json: str,
    signature_hex: str,
) -> bool:
    """Verify raw r||s (hex) against owner's P-256 pubkey (DER-encoded).

    Returns True on success, False on any parse/verify failure. Fail-closed:
    NEVER re-raise — callers check the bool and return 403/400 accordingly.
    """
    try:
        raw = bytes.fromhex(signature_hex)
    except ValueError:
        return False
    if len(raw) != _SIGNATURE_RAW_LEN:
        return False

    r = int.from_bytes(raw[:32], "big")
    s = int.from_bytes(raw[32:], "big")
    der_sig = encode_dss_signature(r, s)

    try:
        pubkey = load_der_public_key(owner_public_key_der)
    except Exception:
        return False
    if not isinstance(pubkey, ec.EllipticCurvePublicKey):
        return False
    if pubkey.curve.name != _CURVE.name:
        return False

    try:
        payload = signed_payload(epoch, member_list_json)
    except ValueError:
        return False

    try:
        pubkey.verify(der_sig, payload, ec.ECDSA(hashes.SHA256()))
        return True
    except InvalidSignature:
        return False
    except Exception:
        return False
