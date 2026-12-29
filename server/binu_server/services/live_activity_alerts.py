"""아이폰 다이내믹 아일랜드(편지 Live Activity)로 실제로 알린 봉투 기록 (2026-10-27).

서버는 수신자가 ack 하지 못한 봉투를 원격 알림으로 알린다. 아이폰이면 편지 Live Activity 를 띄우거나
갱신하고 배너는 보내지 않는다(`services/push.py::_push_letter_activity`). 그러면 iOS 가 앱을
백그라운드로 깨우고, 앱은 큐에 남은 그 봉투를 받아 자기 배너를 또 띄웠다 — 다이내믹 아일랜드와
배너가 겹쳤다.

그래서 **Live Activity 푸시가 실제로 나간** 봉투의 delivery_receipt_id 를 여기 적어 두고, 접속 때 큐를
비우면서(`_drain_pending`) 그 봉투에만 표시를 단다. 앱은 표시가 있는 봉투에서만 배너를 거른다.
숫자만 센 봉투(update 토큰을 기다리는 중) · 배너로 알린 봉투 · 알리지 않은 봉투에는 표시가 없다.

프로세스 메모리에만 둔다(이 서버는 프로세스 하나다 — WS 등록부도 그렇다). 재시작으로 잊으면 앱이
배너를 한 번 더 띄울 뿐이다 — 알림이 빠지는 쪽으로는 틀리지 않는다.
"""

from __future__ import annotations

import time

# 큐 보관 하한(7일 · `messages.py::QUEUE_TTL_FLOOR_MS`)보다 오래 들고 있을 이유가 없다.
_TTL_SEC = 7 * 24 * 60 * 60
# 메모리 상한 — 넘으면 오래된 것부터 버린다(버리면 배너가 한 번 더 뜰 뿐이다).
_MAX_ENTRIES = 20_000

_alerted: dict[str, float] = {}


def note_alerted(receipt_id: str) -> None:
    """이 봉투를 Live Activity 로 알렸다."""
    now = time.monotonic()
    _alerted[receipt_id] = now
    if len(_alerted) > _MAX_ENTRIES:
        _prune(now)


def was_alerted(receipt_id: str) -> bool:
    """이 봉투를 Live Activity 로 알린 적이 있나."""
    at = _alerted.get(receipt_id)
    if at is None:
        return False
    if time.monotonic() - at > _TTL_SEC:
        _alerted.pop(receipt_id, None)
        return False
    return True


def forget(receipt_id: str) -> None:
    """ack 로 큐에서 지워진 봉투 — 다시 올 일이 없다."""
    _alerted.pop(receipt_id, None)


def reset() -> None:
    """테스트 전용."""
    _alerted.clear()


def _prune(now: float) -> None:
    for receipt_id, at in list(_alerted.items()):
        if now - at > _TTL_SEC:
            del _alerted[receipt_id]
    overflow = len(_alerted) - _MAX_ENTRIES
    if overflow > 0:
        for receipt_id in sorted(_alerted, key=_alerted.__getitem__)[:overflow]:
            del _alerted[receipt_id]
