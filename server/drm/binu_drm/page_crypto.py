"""Encrypt each rendered page to the native viewer's ephemeral P-256 key.

Wire format: BINUPG01 | ephemeral P-256 X9.63 (65) | nonce (12) | AES-GCM ciphertext.
This is versioned ECDH/HKDF/AES-GCM, not an HPKE implementation.
"""

import base64
import binascii
import hashlib
import re
import secrets

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from fastapi import HTTPException

MAGIC = b"BINUPG01"
INFO = b"binu-drm-page-v1"


def parse_viewer_key(value: str | None) -> bytes:
    if not value or not re.fullmatch(r"[A-Za-z0-9_-]{87}", value):
        raise HTTPException(422, "Native viewer key required")
    try:
        raw = base64.urlsafe_b64decode(value + "=")
        if len(raw) != 65 or raw[0] != 4:
            raise ValueError()
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)
    except (ValueError, TypeError, binascii.Error):
        raise HTTPException(422, "Invalid native viewer key") from None
    return raw


def seal_page(pixels: bytes, public_key: bytes, viewer_id: str, page: int) -> bytes:
    ephemeral = ec.generate_private_key(ec.SECP256R1())
    ephemeral_pub = ephemeral.public_key().public_bytes(
        Encoding.X962, PublicFormat.UncompressedPoint
    )
    recipient = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), public_key)
    secret = ephemeral.exchange(ec.ECDH(), recipient)
    binding = viewer_id.encode("ascii") + page.to_bytes(4, "big")
    key = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=hashlib.sha256(INFO + binding).digest(),
        info=INFO + public_key + ephemeral_pub,
    ).derive(secret)
    nonce = secrets.token_bytes(12)
    return MAGIC + ephemeral_pub + nonce + AESGCM(key).encrypt(nonce, pixels, MAGIC + binding)
