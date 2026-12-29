"""인증문자 하루 발송 한도 (2026-11-03) — 문자 비용이 무제한으로 나가지 않게.

실발송(SMS_MODE=live)을 켜면 문자 한 통마다 과금된다. 번호당 30초 쿨다운 · 시간당 상한만으로는 번호를
바꿔 가며 계속 요청하는 것을 막지 못해, 하루(한국 시간 자정에 초기화) 발송 수를 셋으로 센다(사용자 결정):

  - 기기   — 앱이 보내는 기기 ID(`X-Binu-Device`) 하나당 `SMS_DAILY_PER_DEVICE`(기본 3)
  - 번호   — 받는 휴대폰 번호 하나당 `SMS_DAILY_PER_PHONE`(기본 3). 기기 ID 를 안 보내는 옛 앱도 막는다
  - IP     — 접속 IP 하나당 `SMS_DAILY_PER_IP`(기본 20). 기기 ID 를 바꿔 가며 요청하는 것을 막는다

셋 중 하나라도 다 쓰면 보내지 않는다. 실제로 보낸 것만 센다(발송 실패 · 쿨다운 거절은 세지 않는다).
기억은 서버 메모리에만 둔다 — 서버가 다시 뜨면 그날 수가 비워진다(단일 워커 · 단순함 우선).
"""

from __future__ import annotations

import os
import threading
import time
from datetime import datetime, timedelta, timezone

KST = timezone(timedelta(hours=9))

QUOTA_DEVICE = "device"
QUOTA_PHONE = "phone"
QUOTA_IP = "ip"


def _limit(name: str, default: int) -> int:
    try:
        return max(0, int(os.getenv(name, str(default))))
    except ValueError:
        return default


class SmsDailyQuota:
    def __init__(self, *, time_fn=time.time) -> None:
        self._time = time_fn
        self._lock = threading.Lock()
        self._day: str | None = None
        self._counts: dict[tuple[str, str], int] = {}

    @staticmethod
    def limits() -> dict[str, int]:
        return {
            QUOTA_DEVICE: _limit("SMS_DAILY_PER_DEVICE", 3),
            QUOTA_PHONE: _limit("SMS_DAILY_PER_PHONE", 3),
            QUOTA_IP: _limit("SMS_DAILY_PER_IP", 20),
        }

    def _roll(self) -> None:
        day = datetime.fromtimestamp(self._time(), KST).strftime("%Y-%m-%d")
        if day != self._day:
            self._day = day
            self._counts = {}

    @staticmethod
    def _keys(phone: str, device: str | None, ip: str | None) -> list[tuple[str, str]]:
        keys = [(QUOTA_PHONE, phone)]
        if device:
            keys.append((QUOTA_DEVICE, device))
        if ip:
            keys.append((QUOTA_IP, ip))
        return keys

    def exceeded(self, phone: str, *, device: str | None, ip: str | None) -> str | None:
        """다 쓴 한도의 이름(device · phone · ip) — 아직 남았으면 None."""
        limits = self.limits()
        with self._lock:
            self._roll()
            for kind, value in self._keys(phone, device, ip):
                if self._counts.get((kind, value), 0) >= limits[kind]:
                    return kind
        return None

    def record(self, phone: str, *, device: str | None, ip: str | None) -> None:
        with self._lock:
            self._roll()
            for key in self._keys(phone, device, ip):
                self._counts[key] = self._counts.get(key, 0) + 1

    def unrecord(self, phone: str, *, device: str | None, ip: str | None) -> None:
        """`record` 를 되돌린다 — 미리 세어 둔 발송이 실패했을 때."""
        with self._lock:
            self._roll()
            for key in self._keys(phone, device, ip):
                if self._counts.get(key, 0) > 0:
                    self._counts[key] -= 1

    def seconds_until_reset(self) -> int:
        """한국 시간 다음 자정까지 남은 초."""
        now = datetime.fromtimestamp(self._time(), KST)
        midnight = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
        return max(1, int((midnight - now).total_seconds()))

    def reset(self) -> None:
        """테스트 격리용."""
        with self._lock:
            self._day = None
            self._counts = {}


sms_daily_quota = SmsDailyQuota()


def client_ip(headers, client_host: str | None) -> str | None:
    """접속 IP — nginx 가 붙이는 `X-Real-IP`(클라이언트가 보낸 값은 nginx 가 덮어쓴다) 우선."""
    real = (headers.get("x-real-ip") or "").strip()
    if real:
        return real
    return client_host or None


def device_id(raw: str | None) -> str | None:
    """앱이 보낸 기기 ID — 비었거나 이상하게 길면 없는 것으로 본다."""
    value = (raw or "").strip()
    if not value or len(value) > 128:
        return None
    return value
