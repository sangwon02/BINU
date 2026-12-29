"""Versioned AES-256-GCM envelope. Authenticate the entire file before using plaintext.

Layout: magic(8) | header length(u32) | JSON header | nonce(12) | ciphertext | tag(16).
Payload: original bytes followed by preview bytes (converted office documents).
The magic, length and header are authenticated as AAD. All I/O uses 1 MiB chunks.
"""

import json
import os
import struct
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from .auth import USERNAME
from .formats import SUPPORTED_KINDS

MAGIC = b"BINU\x00\x00\x00\x02"
CHUNK = 1024 * 1024
HEADER_LIMIT = 8192


def key_for(master: bytes, doc_id: str) -> bytes:
    return HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=bytes.fromhex(doc_id),
        info=b"binu-file-envelope-v2",
    ).derive(master)


def read_header(source):
    prefix = source.read(12)
    if len(prefix) != 12 or prefix[:8] != MAGIC:
        raise ValueError("지원하지 않는 DRM 파일입니다.")
    length = struct.unpack(">I", prefix[8:])[0]
    if not 0 < length <= HEADER_LIMIT:
        raise ValueError("DRM 헤더가 올바르지 않습니다.")
    raw = source.read(length)
    header = json.loads(raw)
    if not isinstance(header, dict) or set(header) != {
        "id",
        "name",
        "kind",
        "original_size",
        "preview_size",
        "readers",
        "pages",
    }:
        raise ValueError("DRM 헤더가 올바르지 않습니다.")
    if not isinstance(header["id"], str) or len(header["id"]) != 32:
        raise ValueError("문서 ID가 올바르지 않습니다.")
    bytes.fromhex(header["id"])
    if header["kind"] not in SUPPORTED_KINDS:
        raise ValueError("파일 형식이 올바르지 않습니다.")
    if (
        not isinstance(header["readers"], list)
        or not 1 <= len(header["readers"]) <= 101
        or any(
            not isinstance(reader, str) or not USERNAME.fullmatch(reader)
            for reader in header["readers"]
        )
    ):
        raise ValueError("파일 수신자가 올바르지 않습니다.")
    if type(header["pages"]) is not int or not 1 <= header["pages"] <= 10000:
        raise ValueError("페이지 수가 올바르지 않습니다.")
    for field in ("original_size", "preview_size"):
        if type(header[field]) is not int or header[field] < 0:
            raise ValueError("파일 크기가 올바르지 않습니다.")
    if not isinstance(header["name"], str) or len(header["name"]) > 200:
        raise ValueError("파일 이름이 올바르지 않습니다.")
    return header, prefix + raw


def encrypt(
    master: bytes, header: dict, original: Path, preview: Path | None, target: Path
):
    raw = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode()
    aad = MAGIC + struct.pack(">I", len(raw)) + raw
    nonce = os.urandom(12)
    enc = Cipher(
        algorithms.AES(key_for(master, header["id"])), modes.GCM(nonce)
    ).encryptor()
    enc.authenticate_additional_data(aad)
    with target.open("wb") as output:
        output.write(aad + nonce)
        for path in (original, preview):
            if path is not None:
                with path.open("rb") as source:
                    while chunk := source.read(CHUNK):
                        output.write(enc.update(chunk))
        output.write(enc.finalize())
        output.write(enc.tag)


def decrypt(master: bytes, package: Path, target: Path, max_size: int) -> dict:
    try:
        with package.open("rb") as source:
            header, aad = read_header(source)
            size = header["original_size"] + header["preview_size"]
            if (
                not 0 < header["original_size"] <= max_size
                or header["preview_size"] > max_size
            ):
                raise ValueError("파일 크기 제한을 초과했습니다.")
            if package.stat().st_size != len(aad) + 12 + size + 16:
                raise ValueError("DRM 파일이 손상되었습니다.")
            nonce = source.read(12)
            source.seek(-16, 2)
            tag = source.read(16)
            source.seek(len(aad) + 12)
            dec = Cipher(
                algorithms.AES(key_for(master, header["id"])), modes.GCM(nonce, tag)
            ).decryptor()
            dec.authenticate_additional_data(aad)
            with target.open("wb") as output:
                remaining = size
                while remaining:
                    chunk = source.read(min(CHUNK, remaining))
                    if not chunk:
                        raise ValueError("DRM 파일이 잘렸습니다.")
                    output.write(dec.update(chunk))
                    remaining -= len(chunk)
                output.write(dec.finalize())
            return header
    except BaseException:
        target.unlink(missing_ok=True)
        raise
