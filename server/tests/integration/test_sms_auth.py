"""HTTP-level tests for the SMS verification endpoints (Issue #114).

mock 모드(SMS_MODE=mock, conftest 강제)에서 /auth/sms/request 는 dev_code 를 응답에
실어준다. 실발송은 일어나지 않는다.

구 목적 스로틀(2026-10-29): 코드를 몇 번 새로 받든 1시간에 5번까지만 맞혀 본다. 잠긴
동안은 verify 가 429 'too many attempts', request 가 429 'resend available in {n}s' 이고
문자를 보내지 않는다 — 둘 다 구 앱이 이미 아는 문구다.
"""

import pytest

from binu_server.services import phone_verification as pv
from binu_server.services import sms
from binu_server.services.phone_verification import store as phone_store

PHONE = "01012345678"


class FakeClock:
    def __init__(self) -> None:
        self.t = 1_000_000.0

    def __call__(self) -> float:
        return self.t

    def advance(self, seconds: float) -> None:
        self.t += seconds


@pytest.fixture
def clock(monkeypatch):
    """인증 스토어의 시계를 가짜로 바꾼다(쿨다운·1시간 창을 건너뛴다)."""
    fake = FakeClock()
    monkeypatch.setattr(phone_store, "_time", fake)
    return fake


@pytest.fixture
def sent(monkeypatch):
    """실제로 문자 발송까지 간 번호들(mock 발송을 감싸 센다)."""
    calls: list[str] = []
    original = sms.sms_sender.send_verification

    def _record(phone: str, code: str) -> None:
        calls.append(phone)
        original(phone, code)

    monkeypatch.setattr(sms.sms_sender, "send_verification", _record)
    return calls


def _wrong(code: str) -> str:
    """확실히 틀린 인증번호."""
    return "000000" if code != "000000" else "111111"


async def _request(client, phone: str = PHONE):
    return await client.post("/auth/sms/request", json={"phone": phone})


async def _verify(client, code: str, phone: str = PHONE):
    return await client.post("/auth/sms/verify", json={"phone": phone, "code": code})


async def test_sms_request_returns_dev_code_in_mock(client):
    resp = await client.post("/auth/sms/request", json={"phone": "010-9603-4732"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "SENT"
    assert "expires_in_sec" in body
    # mock 모드에서만 코드 노출.
    assert body["dev_code"].isdigit() and len(body["dev_code"]) == 6


async def test_sms_request_invalid_number_is_400(client):
    resp = await client.post("/auth/sms/request", json={"phone": "02-123-4567"})
    assert resp.status_code == 400
    assert resp.json() == {"detail": "invalid phone number"}


async def test_sms_request_resend_cooldown_is_429(client):
    first = await client.post("/auth/sms/request", json={"phone": "01012345678"})
    assert first.status_code == 200
    again = await client.post("/auth/sms/request", json={"phone": "01012345678"})
    assert again.status_code == 429


async def test_sms_verify_success(client):
    req = await client.post("/auth/sms/request", json={"phone": "01012345678"})
    code = req.json()["dev_code"]
    resp = await client.post("/auth/sms/verify", json={"phone": "01012345678", "code": code})
    assert resp.status_code == 200
    assert resp.json() == {"verified": True}


async def test_sms_verify_mismatch_is_400(client):
    await client.post("/auth/sms/request", json={"phone": "01012345678"})
    resp = await client.post("/auth/sms/verify", json={"phone": "01012345678", "code": "000000"})
    assert resp.status_code == 400
    assert resp.json() == {"detail": "code mismatch"}


async def test_sms_verify_no_code_is_404(client):
    resp = await client.post("/auth/sms/verify", json={"phone": "01012345678", "code": "123456"})
    assert resp.status_code == 404
    assert resp.json() == {"detail": "no verification in progress"}


async def test_phone_normalization_request_and_verify_match(client):
    # 발급은 대시 포함, 검증은 +82 형식으로 보내도 같은 번호로 정규화되어야 한다.
    req = await client.post("/auth/sms/request", json={"phone": "010-9603-4732"})
    code = req.json()["dev_code"]
    resp = await client.post("/auth/sms/verify", json={"phone": "+82 10 9603 4732", "code": code})
    assert resp.status_code == 200
    assert resp.json() == {"verified": True}


# --------------------------------------------------------------------------- #
# 구 목적 스로틀 — 1시간에 5번 (2026-10-29)
# --------------------------------------------------------------------------- #


async def test_five_wrongs_on_one_code_lock_register_verification(client, clock, sent, monkeypatch):
    # 기본 정책(코드당 5회 · 구 목적 시간당 5회) — 환경변수로 바뀌어 있어도 이 시나리오를 본다.
    monkeypatch.setattr(pv, "MAX_ATTEMPTS", 5)
    monkeypatch.setattr(pv, "LEGACY_MAX_FAILS_PER_HOUR", 5)
    code = (await _request(client)).json()["dev_code"]
    for _ in range(4):
        resp = await _verify(client, _wrong(code))
        assert resp.status_code == 400
        assert resp.json() == {"detail": "code mismatch"}
    fifth = await _verify(client, _wrong(code))
    assert fifth.status_code == 429
    assert fifth.json() == {"detail": "too many attempts"}

    # 예전엔 곧바로 새 코드를 받아 또 5번 맞혀 볼 수 있었다. 이제는 쿨다운이 지나도 잠금이
    # 풀릴 때까지(첫 오입력 + 1시간) 보내지 않는다 — 문구는 구 앱이 아는 쿨다운 문구 그대로.
    assert len(sent) == 1
    refused = await _request(client)
    assert refused.status_code == 429
    assert refused.json() == {"detail": f"resend available in {pv.THROTTLE_WINDOW_SEC}s"}
    clock.advance(pv.RESEND_COOLDOWN_SEC)
    refused = await _request(client)
    unlock_in = pv.THROTTLE_WINDOW_SEC - pv.RESEND_COOLDOWN_SEC
    assert refused.json() == {"detail": f"resend available in {unlock_in}s"}
    assert len(sent) == 1

    # 풀리면 평소대로 받고 맞는 코드가 통과한다.
    clock.advance(unlock_in)
    code = (await _request(client)).json()["dev_code"]
    ok = await _verify(client, code)
    assert ok.status_code == 200, ok.text
    assert ok.json() == {"verified": True}


async def test_fail_count_spans_codes_and_locks_even_the_right_code(
    client, clock, sent, monkeypatch
):
    monkeypatch.setattr(pv, "MAX_ATTEMPTS", 5)
    monkeypatch.setattr(pv, "LEGACY_MAX_FAILS_PER_HOUR", 5)
    code = (await _request(client)).json()["dev_code"]
    for _ in range(3):
        assert (await _verify(client, _wrong(code))).status_code == 400

    # 재발송(쿨다운 뒤)은 된다 — 아직 3회. 새 코드가 시도 횟수를 되살리지 않는다.
    clock.advance(pv.RESEND_COOLDOWN_SEC)
    code = (await _request(client)).json()["dev_code"]
    assert (await _verify(client, _wrong(code))).json() == {"detail": "code mismatch"}
    # 누적 5번째 — 이 코드로는 2번째지만 그 자리에서 시도 초과다.
    reached = await _verify(client, _wrong(code))
    assert reached.status_code == 429
    assert reached.json() == {"detail": "too many attempts"}
    # 잠긴 동안은 맞는 코드도 받지 않는다.
    locked = await _verify(client, code)
    assert locked.status_code == 429
    assert locked.json() == {"detail": "too many attempts"}
    # 가입 게이트도 닫혀 있다.
    reg = await client.post("/register", json={"username": "eve", "password": "pw", "phone": PHONE})
    assert reg.status_code == 403
    assert reg.json() == {"detail": "phone not verified"}

    # 첫 코드 오입력(t=0)이 창을 벗어나면 풀린다. 남은 코드는 그새 만료됐다.
    clock.advance(pv.THROTTLE_WINDOW_SEC - pv.RESEND_COOLDOWN_SEC)
    expired = await _verify(client, code)
    assert expired.status_code == 410
    assert expired.json() == {"detail": "code expired"}
    assert len(sent) == 2


async def test_lock_answers_verify_even_without_a_code(client, monkeypatch):
    # 코드당 1회 · 시간당 1회 — 첫 오입력이 코드를 폐기하면서 번호를 잠근다.
    monkeypatch.setattr(pv, "MAX_ATTEMPTS", 1)
    monkeypatch.setattr(pv, "LEGACY_MAX_FAILS_PER_HOUR", 1)
    code = (await _request(client)).json()["dev_code"]
    assert (await _verify(client, _wrong(code))).json() == {"detail": "too many attempts"}
    # 코드가 없어도 잠금이 먼저다(404 'no verification in progress' 가 아니다).
    locked = await _verify(client, code)
    assert locked.status_code == 429
    assert locked.json() == {"detail": "too many attempts"}
    # 다른 번호는 그대로다.
    resp = await _verify(client, "123456", phone="01087654321")
    assert resp.status_code == 404
    assert resp.json() == {"detail": "no verification in progress"}


async def test_resend_cooldown_survives_too_many(client, clock, monkeypatch):
    # 쿨다운만 본다 — 시간당 오입력 잠금은 넉넉히 둔다.
    monkeypatch.setattr(pv, "LEGACY_MAX_FAILS_PER_HOUR", 100)
    code = (await _request(client)).json()["dev_code"]
    for _ in range(pv.MAX_ATTEMPTS):
        resp = await _verify(client, _wrong(code))
    assert resp.json() == {"detail": "too many attempts"}
    # 예전엔 TOO_MANY 가 코드와 함께 쿨다운도 지워 곧바로 재발송됐다.
    again = await _request(client)
    assert again.status_code == 429
    assert again.json() == {"detail": f"resend available in {pv.RESEND_COOLDOWN_SEC}s"}
    clock.advance(pv.RESEND_COOLDOWN_SEC)
    assert (await _request(client)).status_code == 200


async def test_resend_right_after_success_still_works(client):
    # 성공하면 쿨다운이 풀린다 — 예전 동작 그대로.
    code = (await _request(client)).json()["dev_code"]
    assert (await _verify(client, code)).json() == {"verified": True}
    again = await _request(client)
    assert again.status_code == 200, again.text


async def test_hourly_send_cap_applies_to_register(client, clock, sent, monkeypatch):
    monkeypatch.setattr(pv, "MAX_SENDS_PER_HOUR", 3)
    for _ in range(3):
        assert (await _request(client)).status_code == 200
        clock.advance(pv.RESEND_COOLDOWN_SEC)
    capped = await _request(client)
    assert capped.status_code == 429
    wait = pv.THROTTLE_WINDOW_SEC - 3 * pv.RESEND_COOLDOWN_SEC
    assert capped.json() == {"detail": f"resend available in {wait}s"}
    assert len(sent) == 3
    clock.advance(wait)
    assert (await _request(client)).status_code == 200
