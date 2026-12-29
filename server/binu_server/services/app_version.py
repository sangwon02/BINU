"""앱 새 버전 안내 (2026-12-01) — 운영자가 파일의 숫자만 바꾸면 재시작 없이 바로 반영한다.

파일(`var/app_version.json`, 컨테이너 /app/var = media 영속 볼륨) 예:

    {"ios": {"latest": "1.0.2", "min": "1.0.0"}, "android": {"latest": "1.0.2"}, "pc": {"latest": "0.2.0"}}

- latest 보다 낮은 앱 → "새 버전" 안내(나중에 가능). min 보다 낮은 앱 → 닫을 수 없는 안내.
- 없거나 잘못된 값은 null — 앱은 아무것도 띄우지 않는다. url 을 안 쓰면 기본 설치 주소.
"""

import json
import logging
import os
import re
from pathlib import Path

logger = logging.getLogger(__name__)
DEFAULT_APP_VERSION_FILE = Path(__file__).resolve().parents[2] / "var" / "app_version.json"
STORE_URLS = {
    "ios": "https://apps.apple.com/kr/app/binu/id6787345643",
    # 플레이스토어 등록 전 — 설치 버튼이 있는 누리집(APK 링크는 거기서 바뀐다).
    "android": "https://www.example.com",
    "pc": "https://www.example.com/pc/",
}
_VERSION = re.compile(r"^\d{1,4}(\.\d{1,4}){0,3}$")


def _platform(raw: object, platform: str) -> dict:
    entry = raw if isinstance(raw, dict) else {}

    def version(key: str) -> str | None:
        value = entry.get(key)
        return value if isinstance(value, str) and _VERSION.match(value) else None

    url = entry.get("url")
    return {
        "latest": version("latest"),
        "min": version("min"),
        "url": url if isinstance(url, str) and url.startswith("https://") else STORE_URLS[platform],
    }


def app_version() -> dict:
    path = Path(os.environ.get("BINU_APP_VERSION_FILE") or DEFAULT_APP_VERSION_FILE)
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        document = {}
    except (OSError, ValueError, UnicodeError, RecursionError):
        logger.warning("앱 버전 파일을 읽을 수 없어 안내를 끕니다")
        document = {}
    if not isinstance(document, dict):
        document = {}
    return {platform: _platform(document.get(platform), platform) for platform in STORE_URLS}
