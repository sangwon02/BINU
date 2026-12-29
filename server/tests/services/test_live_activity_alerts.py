"""다이내믹 아일랜드로 알린 봉투 기록 (2026-10-27) — 잊는 쪽으로만 틀려야 한다."""

from binu_server.services import live_activity_alerts as alerts


def setup_function():
    alerts.reset()


def test_note_then_was_alerted():
    assert not alerts.was_alerted("r1")
    alerts.note_alerted("r1")
    assert alerts.was_alerted("r1")


def test_forget_on_ack():
    alerts.note_alerted("r1")
    alerts.forget("r1")
    assert not alerts.was_alerted("r1")


def test_expires_after_ttl(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(alerts.time, "monotonic", lambda: now[0])
    alerts.note_alerted("r1")
    now[0] += alerts._TTL_SEC + 1
    assert not alerts.was_alerted("r1")


def test_cap_drops_oldest_first(monkeypatch):
    now = [0.0]
    monkeypatch.setattr(alerts.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(alerts, "_MAX_ENTRIES", 3)
    for i in range(5):
        now[0] += 1
        alerts.note_alerted(f"r{i}")
    assert not alerts.was_alerted("r0")
    assert not alerts.was_alerted("r1")
    assert all(alerts.was_alerted(f"r{i}") for i in (2, 3, 4))
