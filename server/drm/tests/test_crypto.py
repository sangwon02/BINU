import json
import os
import struct

import pytest
from cryptography.exceptions import InvalidTag

from binu_drm.crypto import CHUNK, decrypt, encrypt


def package(tmp_path, preview=False):
    original = tmp_path / "input"
    original.write_bytes(os.urandom(CHUNK * 2 + 137))
    pdf = tmp_path / "preview"
    pdf.write_bytes(b"preview content")
    header = {
        "id": "13" * 16,
        "readers": ["alice", "bob"],
        "pages": 1,
        "name": "기밀.pptx" if preview else "기밀.pdf",
        "kind": "pptx" if preview else "pdf",
        "original_size": original.stat().st_size,
        "preview_size": pdf.stat().st_size if preview else 0,
    }
    encrypted = tmp_path / "test.binu"
    key = os.urandom(32)
    encrypt(key, header, original, pdf if preview else None, encrypted)
    return key, header, encrypted, original, pdf


@pytest.mark.parametrize("with_preview", [False, True])
def test_streaming_roundtrip_preserves_original_and_preview(tmp_path, with_preview):
    key, header, encrypted, original, preview = package(tmp_path, with_preview)
    target = tmp_path / "plain"
    assert decrypt(key, encrypted, target, CHUNK * 4) == header
    assert target.read_bytes() == original.read_bytes() + (
        preview.read_bytes() if with_preview else b""
    )
    assert original.read_bytes()[:100] not in encrypted.read_bytes()


@pytest.mark.parametrize(
    "change", ["ciphertext", "tag", "header", "truncated", "appended", "wrong_key"]
)
def test_rejects_changes_and_removes_unauthenticated_plaintext(tmp_path, change):
    key, header, encrypted, _, _ = package(tmp_path)
    raw = bytearray(encrypted.read_bytes())
    if change == "ciphertext":
        raw[-100] ^= 1
    elif change == "tag":
        raw[-1] ^= 1
    elif change == "header":
        length = struct.unpack(">I", raw[8:12])[0]
        data = json.loads(raw[12 : 12 + length])
        data["name"] = "changed.pdf"
        updated = json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode()
        raw = raw[:8] + struct.pack(">I", len(updated)) + updated + raw[12 + length :]
    elif change == "truncated":
        raw = raw[:-1]
    elif change == "appended":
        raw += b"extra"
    else:
        key = os.urandom(32)
    encrypted.write_bytes(raw)
    target = tmp_path / "plain"
    with pytest.raises((InvalidTag, ValueError)):
        decrypt(key, encrypted, target, CHUNK * 4)
    assert not target.exists()
