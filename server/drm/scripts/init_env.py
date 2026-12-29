"""Initialize private DRM environment files without rotating an existing key."""

import argparse
import hashlib
import hmac
import os
import re
import secrets
import sys
from pathlib import Path


def read_values(path: Path) -> dict[str, str]:
    values = {}
    for line in path.read_text().splitlines():
        if not line or line.lstrip().startswith("#") or "=" not in line:
            continue
        name, _, raw = line.partition("=")
        name = name.strip()
        if name in values:
            raise ValueError(f"Duplicate {name} in {path.name}")
        values[name] = raw.strip().strip("\"'")
    return values


def validate_master(values: dict[str, str]) -> bytes:
    key_hex = values.get("DRM_MASTER_KEY", "")
    fingerprint = values.get("DRM_MASTER_FINGERPRINT", "")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", key_hex):
        raise ValueError("DRM_MASTER_KEY must be exactly 64 hex characters")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", fingerprint):
        raise ValueError("DRM_MASTER_FINGERPRINT must be exactly 64 hex characters")
    master = bytes.fromhex(key_hex)
    if not hmac.compare_digest(hashlib.sha256(master).hexdigest(), fingerprint.lower()):
        raise ValueError("DRM master key fingerprint mismatch")
    return master


def append_private(path: Path, content: str):
    fd = os.open(path, os.O_WRONLY | os.O_APPEND)
    with os.fdopen(fd, "w") as output:
        output.write(content)


def main(argv=None, *, root: Path | None = None):
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--new-master-key", action="store_true", help="fresh installation only")
    source.add_argument(
        "--master-key-stdin", action="store_true", help="read the existing 32-byte key from stdin"
    )
    source.add_argument("--check", action="store_true", help="validate without changing files")
    args = parser.parse_args(argv)

    root = root or Path(__file__).resolve().parents[1]
    api_env = root / ".env"
    renderer_env = root / "renderer.env"
    if not api_env.exists():
        if args.check:
            raise ValueError("drm/.env is missing")
        content = (root / ".env.example").read_text()
        fd = os.open(api_env, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as output:
            output.write(content)
        print("Created drm/.env (0600).")

    values = read_values(api_env)
    existing_key = values.get("DRM_MASTER_KEY")
    if existing_key is None:
        if "DRM_MASTER_FINGERPRINT" in values:
            raise ValueError("Fingerprint exists without DRM_MASTER_KEY; restore the original key")
        if args.new_master_key:
            master = secrets.token_bytes(32)
        elif args.master_key_stdin:
            master = sys.stdin.buffer.read(33)
            if len(master) != 32:
                raise ValueError("Expected exactly 32 raw key bytes on stdin")
        else:
            raise ValueError(
                "DRM master key missing. Use --new-master-key only for a fresh installation, "
                "or --master-key-stdin to preserve existing .binu files."
            )
        append_private(
            api_env,
            f"\nDRM_MASTER_KEY={master.hex()}\n"
            f"DRM_MASTER_FINGERPRINT={hashlib.sha256(master).hexdigest()}\n",
        )
        values = read_values(api_env)
        print("Configured DRM master key and fingerprint in drm/.env; back up this file securely.")
    elif "DRM_MASTER_FINGERPRINT" not in values and not args.check:
        if not re.fullmatch(r"[0-9a-fA-F]{64}", existing_key):
            raise ValueError("DRM_MASTER_KEY must be exactly 64 hex characters")
        append_private(
            api_env,
            f"\nDRM_MASTER_FINGERPRINT={hashlib.sha256(bytes.fromhex(existing_key)).hexdigest()}\n",
        )
        values = read_values(api_env)

    master = validate_master(values)
    if args.master_key_stdin and existing_key is not None:
        supplied = sys.stdin.buffer.read(33)
        if len(supplied) != 32 or not hmac.compare_digest(master, supplied):
            raise ValueError("Supplied master key differs from existing drm/.env")

    existing_token = values.get("DRM_RENDERER_TOKEN")
    if existing_token is not None and len(existing_token) < 32:
        raise ValueError("Existing DRM_RENDERER_TOKEN must be at least 32 characters")

    if renderer_env.exists():
        renderer_values = read_values(renderer_env)
        token = renderer_values.get("DRM_RENDERER_TOKEN", "")
        if len(token) < 32:
            raise ValueError("renderer.env must contain a valid DRM_RENDERER_TOKEN")
        if existing_token is not None and token != existing_token:
            raise ValueError("DRM_RENDERER_TOKEN differs between .env and renderer.env")
    elif args.check:
        raise ValueError("drm/renderer.env is missing")
    else:
        token = existing_token or secrets.token_hex(32)
        fd = os.open(renderer_env, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as output:
            output.write(f"DRM_RENDERER_TOKEN={token}\n")
        print("Created drm/renderer.env (0600).")
    print("DRM environment validated; master key was not rotated.")


if __name__ == "__main__":
    main()
