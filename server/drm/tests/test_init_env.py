"""Environment bootstrap must never silently rotate a document master key."""

import hashlib
import io
import sys

import pytest

from scripts.init_env import main, read_values


@pytest.fixture
def env_root(tmp_path):
    (tmp_path / ".env.example").write_text("DRM_ALLOW_HTTP=1\n")
    return tmp_path


def test_fresh_install_creates_matching_pair_and_preserves_it(env_root):
    main(["--new-master-key"], root=env_root)
    values = read_values(env_root / ".env")
    key = bytes.fromhex(values["DRM_MASTER_KEY"])
    assert len(key) == 32
    assert values["DRM_MASTER_FINGERPRINT"] == hashlib.sha256(key).hexdigest()
    assert len(read_values(env_root / "renderer.env")["DRM_RENDERER_TOKEN"]) >= 32
    assert (env_root / ".env").stat().st_mode & 0o777 == 0o600
    assert (env_root / "renderer.env").stat().st_mode & 0o777 == 0o600
    main(["--new-master-key"], root=env_root)
    main(["--check"], root=env_root)
    assert read_values(env_root / ".env") == values


def test_existing_key_migrates_from_stdin_without_changing_bytes(env_root, monkeypatch):
    original = bytes(range(32))
    monkeypatch.setattr(sys, "stdin", io.TextIOWrapper(io.BytesIO(original)))
    main(["--master-key-stdin"], root=env_root)
    values = read_values(env_root / ".env")
    assert bytes.fromhex(values["DRM_MASTER_KEY"]) == original
    assert values["DRM_MASTER_FINGERPRINT"] == hashlib.sha256(original).hexdigest()


def test_missing_or_mismatched_master_never_generates_implicitly(env_root):
    with pytest.raises(ValueError, match="master key missing"):
        main([], root=env_root)
    assert "DRM_MASTER_KEY" not in read_values(env_root / ".env")
    assert not (env_root / "renderer.env").exists()
    (env_root / ".env").write_text(
        "DRM_MASTER_KEY=" + "ab" * 32 + "\nDRM_MASTER_FINGERPRINT=" + "00" * 32 + "\n"
    )
    with pytest.raises(ValueError, match="fingerprint mismatch"):
        main(["--check"], root=env_root)
    with pytest.raises(ValueError, match="fingerprint mismatch"):
        main(["--new-master-key"], root=env_root)
