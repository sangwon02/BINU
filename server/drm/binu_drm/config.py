import hashlib
import hmac
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit


def integer(name: str, default: int, low: int, high: int) -> int:
    value = int(os.getenv(name, str(default)))
    if not low <= value <= high:
        raise ValueError(f"{name} must be between {low} and {high}")
    return value


@dataclass
class Settings:
    data_dir: Path = field(default_factory=lambda: Path(os.getenv("DRM_DATA_DIR", "data")))
    binu_base_url: str = field(default_factory=lambda: os.getenv("BINU_BASE_URL", ""))
    public_url: str = field(default_factory=lambda: os.getenv("DRM_PUBLIC_URL", ""))
    renderer_url: str = field(
        default_factory=lambda: os.getenv("DRM_RENDERER_URL", "http://renderer:8001")
    )
    renderer_token: str = field(default_factory=lambda: os.getenv("DRM_RENDERER_TOKEN", ""))
    allow_http: bool = field(default_factory=lambda: os.getenv("DRM_ALLOW_HTTP", "0") == "1")
    master_key_hex: str = field(default_factory=lambda: os.getenv("DRM_MASTER_KEY", ""))
    master_fingerprint_hex: str = field(
        default_factory=lambda: os.getenv("DRM_MASTER_FINGERPRINT", "")
    )
    max_upload: int = field(
        default_factory=lambda: integer("DRM_MAX_UPLOAD_MB", 25, 1, 100) * 1024**2
    )
    # Defaults fit a 4 vCPU / 8 GiB host shared with the BINU server; see README.
    max_viewers: int = field(default_factory=lambda: integer("DRM_MAX_VIEWERS", 1000, 1, 1000))
    max_viewers_per_user: int = field(
        default_factory=lambda: integer("DRM_MAX_VIEWERS_PER_USER", 3, 1, 16)
    )
    viewer_ttl: int = field(default_factory=lambda: integer("DRM_VIEWER_TTL", 300, 30, 900))
    # Renderer: page renders and LibreOffice conversions have separate slots so a
    # minute-long conversion never blocks everyone else's page views.
    render_slots: int = field(default_factory=lambda: integer("DRM_RENDER_SLOTS", 8, 1, 16))
    convert_slots: int = field(default_factory=lambda: integer("DRM_CONVERT_SLOTS", 4, 1, 8))
    # Seconds a request waits for a free slot before 429. 0 rejects immediately.
    queue_timeout: int = field(default_factory=lambda: integer("DRM_QUEUE_TIMEOUT", 30, 0, 60))
    # Office uploads wait longer: one conversion can hold a slot for DRM_CONVERT_TIMEOUT,
    # so two documents sent together must not turn the later one into an error.
    convert_queue_timeout: int = field(
        default_factory=lambda: integer("DRM_CONVERT_QUEUE_TIMEOUT", 90, 0, 180)
    )
    ticket_ttl: int = 60
    convert_timeout: int = field(
        default_factory=lambda: integer("DRM_CONVERT_TIMEOUT", 60, 10, 120)
    )
    soffice: str = field(default_factory=lambda: os.getenv("DRM_SOFFICE", "soffice"))

    @property
    def tmp(self) -> Path:
        return self.data_dir / "tmp"

    def master_key_bytes(self) -> bytes:
        if not re.fullmatch(r"[0-9a-fA-F]{64}", self.master_key_hex):
            raise ValueError("DRM_MASTER_KEY must be exactly 64 hex characters")
        if not re.fullmatch(r"[0-9a-fA-F]{64}", self.master_fingerprint_hex):
            raise ValueError("DRM_MASTER_FINGERPRINT must be exactly 64 hex characters")
        master = bytes.fromhex(self.master_key_hex)
        if not hmac.compare_digest(
            hashlib.sha256(master).hexdigest(), self.master_fingerprint_hex.lower()
        ):
            raise ValueError("DRM master key fingerprint mismatch")
        return master

    def validate(self, *, renderer: bool = False):
        if len(self.renderer_token) < 32:
            raise ValueError("DRM_RENDERER_TOKEN must be a random secret of at least 32 characters")
        if renderer:
            return
        self.master_key_bytes()
        for name, value in (
            ("BINU_BASE_URL", self.binu_base_url),
            ("DRM_PUBLIC_URL", self.public_url),
        ):
            url = urlsplit(value)
            if (
                url.scheme not in (("https", "http") if self.allow_http else ("https",))
                or not url.hostname
                or url.username
                or url.password
                or url.query
                or url.fragment
                or url.path not in ("", "/")
            ):
                raise ValueError(f"{name} must be an HTTPS origin (HTTP: DRM_ALLOW_HTTP=1 for dev)")
        self.binu_base_url = self.binu_base_url.rstrip("/")
        self.public_url = self.public_url.rstrip("/")
        url = urlsplit(self.renderer_url)
        if url.scheme not in ("http", "https") or not url.hostname or url.username or url.password:
            raise ValueError("DRM_RENDERER_URL must be a fixed internal HTTP(S) origin")
