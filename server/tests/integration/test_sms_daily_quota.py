"""인증문자 하루 발송 한도 (2026-11-03) — 기기 3 · 번호 3 · IP 20, 한국 시간 자정에 초기화.

실발송을 켜면 문자마다 과금된다. 번호를 바꿔 가며 계속 요청해도 하루 한도에서 멈추는지, 옛 앱(기기 ID 없음)은
번호 · IP 로 막히는지, 거절 문구를 옛 앱도 알아듣는지 본다.
"""

import asyncio
from datetime import datetime

import pytest

from binu_server.services import phone_verification as pv
from binu_server.services.sms_daily_quota import KST, SmsDailyQuota, sms_daily_quota


@pytest.fixture
def limits(monkeypatch):
    monkeypatch.setenv("SMS_DAILY_PER_DEVICE", "3")
    monkeypatch.setenv("SMS_DAILY_PER_PHONE", "3")
    monkeypatch.setenv("SMS_DAILY_PER_IP", "20")


async def _request(client, phone: str, *, device: str | None = None, ip: str | None = None):
    headers = {}
    if device is not None:
        headers["X-Binu-Device"] = device
    if ip is not None:
        headers["X-Real-IP"] = ip
    # 같은 번호를 다시 보내려면 쿨다운이 있다 — 한도만 보려고 매번 비운다(발송 기록은 남는다).
    pv.store.reset()
    return await client.post("/auth/phone/request", json={"phone": phone}, headers=headers)


async def test_device_gets_three_a_day_even_with_different_numbers(client, limits):
    for i in range(3):
        resp = await _request(client, f"0100000010{i}", device="dev-a", ip="10.0.0.1")
        assert resp.status_code == 200, resp.text
    over = await _request(client, "01000000109", device="dev-a", ip="10.0.0.1")
    assert over.status_code == 429
    detail = over.json()["detail"]
    assert detail.startswith("daily sms limit reached (device)")
    # 옛 앱은 'resend available in {n}s' 만 안다 — 자정까지 남은 초를 붙인다.
    assert "resend available in " in detail and detail.endswith("s")
    # 다른 기기는 그대로 된다.
    ok = await _request(client, "01000000110", device="dev-b", ip="10.0.0.1")
    assert ok.status_code == 200, ok.text


async def test_same_number_gets_three_a_day_without_device_id(client, limits):
    # 기기 ID 를 안 보내는 옛 앱 — 번호 한도로 막는다(IP 를 바꿔도).
    for i in range(3):
        resp = await _request(client, "01000000200", ip=f"10.0.1.{i}")
        assert resp.status_code == 200, resp.text
    over = await _request(client, "01000000200", ip="10.0.1.9")
    assert over.status_code == 429
    assert over.json()["detail"].startswith("daily sms limit reached (phone)")


async def test_same_ip_gets_twenty_a_day_even_with_new_device_ids(client, limits):
    for i in range(20):
        resp = await _request(client, f"010000003{i:02d}", device=f"d{i}", ip="10.0.2.1")
        assert resp.status_code == 200, resp.text
    over = await _request(client, "01000000399", device="fresh", ip="10.0.2.1")
    assert over.status_code == 429
    assert over.json()["detail"].startswith("daily sms limit reached (ip)")


async def test_failed_send_is_not_counted(client, limits, monkeypatch):
    from binu_server.api.routers import auth as auth_router
    from binu_server.services.sms import SmsSendError

    class Broken:
        expose_dev_code = True
        fallback_new_numbers = False

        def send_verification(self, phone, code):
            raise SmsSendError("down")

    monkeypatch.setattr(auth_router, "sms_sender", Broken())
    for _ in range(5):
        resp = await _request(client, "01000000500", device="dev-x")
        assert resp.status_code == 502
    monkeypatch.undo()
    ok = await _request(client, "01000000500", device="dev-x")
    assert ok.status_code == 200, ok.text


async def test_legacy_sms_request_is_limited_too(client, limits):
    for _ in range(3):
        pv.store.reset()
        resp = await client.post("/auth/sms/request", json={"phone": "01000000600"})
        assert resp.status_code == 200, resp.text
    pv.store.reset()
    over = await client.post("/auth/sms/request", json={"phone": "01000000600"})
    assert over.status_code == 429
    assert over.json()["detail"].startswith("daily sms limit reached (phone)")


def test_counts_reset_at_korean_midnight(limits):
    t = datetime(2026, 11, 3, 23, 59, tzinfo=KST).timestamp()
    clock = {"t": t}
    quota = SmsDailyQuota(time_fn=lambda: clock["t"])
    for _ in range(3):
        assert quota.exceeded("01000000700", device=None, ip=None) is None
        quota.record("01000000700", device=None, ip=None)
    assert quota.exceeded("01000000700", device=None, ip=None) == "phone"
    assert quota.seconds_until_reset() == 60
    clock["t"] = datetime(2026, 11, 4, 0, 0, 1, tzinfo=KST).timestamp()
    assert quota.exceeded("01000000700", device=None, ip=None) is None


def test_module_singleton_is_reset_between_tests():
    assert sms_daily_quota.exceeded("01000000800", device="d", ip="1.1.1.1") is None


async def test_concurrent_burst_from_one_ip_stops_at_the_cap(client, limits):
    """한 IP 가 서로 다른 번호로 동시에 요청해도 20건에서 멈춘다(보내기 전에 센다)."""
    pv.store.reset()
    responses = await asyncio.gather(
        *(
            client.post(
                "/auth/phone/request",
                json={"phone": f"010000007{i:02d}"},
                headers={"X-Real-IP": "10.0.7.1"},
            )
            for i in range(25)
        )
    )
    codes = sorted(r.status_code for r in responses)
    assert codes == [200] * 20 + [429] * 5


async def test_concurrent_burst_on_legacy_route_stops_at_the_cap(client, limits):
    pv.store.reset()
    responses = await asyncio.gather(
        *(
            client.post(
                "/auth/sms/request",
                json={"phone": f"010000008{i:02d}"},
                headers={"X-Real-IP": "10.0.8.1"},
            )
            for i in range(25)
        )
    )
    assert sorted(r.status_code for r in responses) == [200] * 20 + [429] * 5


@pytest.mark.parametrize("path", ["/auth/phone/request", "/auth/sms/request"])
@pytest.mark.parametrize("error", ["send_error", "unexpected"])
async def test_unsent_request_never_eats_the_quota(client, limits, monkeypatch, path, error):
    """보내지 못한 요청은 한도에 남지 않는다 — 502 든 예상 못 한 오류든, 두 경로 모두."""
    from binu_server.api.routers import auth as auth_router
    from binu_server.api.routers import sms_auth as sms_auth_router
    from binu_server.services.sms import SmsSendError

    class Broken:
        expose_dev_code = True
        fallback_new_numbers = False

        def send_verification(self, phone, code):
            raise SmsSendError("down") if error == "send_error" else RuntimeError("boom")

    monkeypatch.setattr(auth_router, "sms_sender", Broken())
    monkeypatch.setattr(sms_auth_router, "sms_sender", Broken())
    headers = {"X-Binu-Device": "dev-y", "X-Real-IP": "10.0.9.1"}
    for _ in range(5):
        pv.store.reset()
        if error == "send_error":
            resp = await client.post(path, json={"phone": "01000000600"}, headers=headers)
            assert resp.status_code == 502
        else:
            with pytest.raises(RuntimeError):
                await client.post(path, json={"phone": "01000000600"}, headers=headers)
    assert sms_daily_quota.exceeded("01000000600", device="dev-y", ip="10.0.9.1") is None
    assert not any(sms_daily_quota._counts.values())


async def test_fallback_codes_count_against_the_quota(client, limits, monkeypatch):
    """폴백으로 내준 코드도 하루 한도에 들어간다 — 기기당 3건에서 멈춘다."""
    from binu_server.api.routers import auth as auth_router
    from binu_server.services.sms import SmsSender

    failing = SmsSender(mode="live", api_key="", api_secret="", sender="", fallback_new_numbers=True)
    monkeypatch.setattr(auth_router, "sms_sender", failing)
    for i in range(3):
        resp = await _request(client, f"0100000065{i}", device="dev-z", ip="10.0.9.2")
        assert resp.status_code == 200, resp.text
        assert resp.json()["dev_code"]
    over = await _request(client, "01000000659", device="dev-z", ip="10.0.9.2")
    assert over.status_code == 429
    assert over.json()["detail"].startswith("daily sms limit reached (device)")
