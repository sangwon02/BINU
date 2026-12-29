"""Unit tests for the in-memory phone verification store (Issue #114).

시간 의존 로직(TTL·쿨다운)은 주입한 가짜 시계로 결정적으로 검증한다.
"""

import os

from binu_server.services import phone_verification as pv
from binu_server.services.phone_verification import (
    CODE_TTL_SEC,
    MAX_ATTEMPTS,
    RESEND_COOLDOWN_SEC,
    VERIFIED_TTL_SEC,
    VERIFY_EXPIRED,
    VERIFY_MISMATCH,
    VERIFY_NO_CODE,
    VERIFY_OK,
    VERIFY_TOO_MANY,
    PhoneVerificationStore,
)


class FakeClock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t

    def advance(self, seconds: float) -> None:
        self.t += seconds


def make_store() -> tuple[PhoneVerificationStore, FakeClock]:
    clock = FakeClock()
    return PhoneVerificationStore(time_fn=clock), clock


# --------------------------------------------------------------------------- #
# normalize / validate / generate
# --------------------------------------------------------------------------- #


def test_normalize_strips_non_digits_and_handles_plus82():
    assert pv.normalize_phone("010-9603-4732") == "01096034732"
    assert pv.normalize_phone("+82 10-9603-4732") == "01096034732"
    assert pv.normalize_phone("821096034732") == "01096034732"
    assert pv.normalize_phone("+1 (415) 555-0123") == "+14155550123"
    assert pv.normalize_phone("14155550123") == "14155550123"  # 구 앱 — '+' 를 떼고 보낸다


def test_is_valid_kr_mobile():
    assert pv.is_valid_kr_mobile("01096034732")
    assert pv.is_valid_kr_mobile("0111234567")  # 10 digits ok
    assert not pv.is_valid_kr_mobile("0201234567")  # 02 지역번호
    assert not pv.is_valid_kr_mobile("010123")  # too short
    assert not pv.is_valid_kr_mobile("")


def test_generate_code_is_six_digits():
    for _ in range(50):
        code = pv.generate_code()
        assert len(code) == 6 and code.isdigit()


# --------------------------------------------------------------------------- #
# issue / verify happy path
# --------------------------------------------------------------------------- #


def test_verify_success_marks_verified_and_consumes_code():
    store, _ = make_store()
    store.issue("01000000001", "123456")
    assert store.verify("01000000001", "123456") == VERIFY_OK
    assert store.is_verified("01000000001") is True
    # code consumed → second verify finds no code.
    assert store.verify("01000000001", "123456") == VERIFY_NO_CODE


def test_verify_without_issue_is_no_code():
    store, _ = make_store()
    assert store.verify("01000000001", "123456") == VERIFY_NO_CODE


def test_verify_mismatch_then_success():
    store, _ = make_store()
    store.issue("01000000001", "123456")
    assert store.verify("01000000001", "000000") == VERIFY_MISMATCH
    assert store.verify("01000000001", "123456") == VERIFY_OK


# --------------------------------------------------------------------------- #
# expiry
# --------------------------------------------------------------------------- #


def test_code_expires_after_ttl():
    store, clock = make_store()
    store.issue("01000000001", "123456")
    clock.advance(CODE_TTL_SEC + 1)
    assert store.verify("01000000001", "123456") == VERIFY_EXPIRED


def test_verified_state_expires_after_ttl():
    store, clock = make_store()
    store.issue("01000000001", "123456")
    assert store.verify("01000000001", "123456") == VERIFY_OK
    clock.advance(VERIFIED_TTL_SEC + 1)
    assert store.is_verified("01000000001") is False


# --------------------------------------------------------------------------- #
# attempt limiting + resend cooldown
# --------------------------------------------------------------------------- #


def test_too_many_attempts_discards_code(monkeypatch):
    # 코드별 폐기만 본다 — 구 목적 시간당 상한(기본 5회)이 함께 걸리면 잠금이 먼저 답한다
    # (아래 구 목적 스로틀 테스트들이 따로 본다).
    monkeypatch.setattr(pv, "LEGACY_MAX_FAILS_PER_HOUR", MAX_ATTEMPTS + 1)
    store, _ = make_store()
    store.issue("01000000001", "123456")
    for _ in range(MAX_ATTEMPTS - 1):
        assert store.verify("01000000001", "000000") == VERIFY_MISMATCH
    # final wrong attempt trips the limit and discards the code.
    assert store.verify("01000000001", "000000") == VERIFY_TOO_MANY
    # even the correct code no longer works.
    assert store.verify("01000000001", "123456") == VERIFY_NO_CODE


def test_resend_cooldown():
    store, clock = make_store()
    assert store.seconds_until_resend("01000000001") == 0
    store.issue("01000000001", "123456")
    assert store.seconds_until_resend("01000000001") == RESEND_COOLDOWN_SEC
    clock.advance(RESEND_COOLDOWN_SEC)
    assert store.seconds_until_resend("01000000001") == 0


def test_consume_verified_clears_state():
    store, _ = make_store()
    store.issue("01000000001", "123456")
    store.verify("01000000001", "123456")
    store.consume_verified("01000000001")
    assert store.is_verified("01000000001") is False


# --------------------------------------------------------------------------- #
# 휴대폰 로그인 스로틀 (2026-10-27) — 코드 항목이 지워져도 남는 발송·오입력 기록
# --------------------------------------------------------------------------- #

PHONE = "01000000001"
AUTH = pv.PURPOSE_PHONE_AUTH


def test_send_cooldown_survives_successful_verify():
    store, clock = make_store()
    store.issue(PHONE, "123456", purpose=AUTH)
    assert store.verify(PHONE, "123456", purpose=AUTH) == VERIFY_OK
    # 코드 항목 쿨다운(seconds_until_resend)은 성공과 함께 사라진다(엔드포인트는 안 쓴다).
    assert store.seconds_until_resend(PHONE, purpose=AUTH) == 0
    # 새 쿨다운은 남는다.
    assert store.seconds_until_send(PHONE, purpose=AUTH) == RESEND_COOLDOWN_SEC
    clock.advance(RESEND_COOLDOWN_SEC)
    assert store.seconds_until_send(PHONE, purpose=AUTH) == 0


def test_send_cooldown_survives_too_many():
    store, _ = make_store()
    store.issue(PHONE, "123456", purpose=AUTH)
    for _ in range(MAX_ATTEMPTS):
        store.verify(PHONE, "000000", purpose=AUTH)
    assert store.seconds_until_resend(PHONE, purpose=AUTH) == 0
    assert store.seconds_until_send(PHONE, purpose=AUTH) == RESEND_COOLDOWN_SEC


def test_hourly_send_cap(monkeypatch):
    monkeypatch.setattr(pv, "MAX_SENDS_PER_HOUR", 3)
    store, clock = make_store()
    for _ in range(3):
        assert store.seconds_until_send(PHONE, purpose=AUTH) == 0
        store.issue(PHONE, "123456", purpose=AUTH)
        clock.advance(RESEND_COOLDOWN_SEC)
    # 1시간 창 안에 상한만큼 보냈다 — 첫 발송이 창을 벗어날 때까지 기다려야 한다.
    expected = pv.THROTTLE_WINDOW_SEC - 3 * RESEND_COOLDOWN_SEC
    assert store.seconds_until_send(PHONE, purpose=AUTH) == expected
    clock.advance(expected)
    assert store.seconds_until_send(PHONE, purpose=AUTH) == 0


def test_fail_lock_spans_codes_and_rolls_off(monkeypatch):
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", MAX_ATTEMPTS + 2)
    store, clock = make_store()
    store.issue(PHONE, "123456", purpose=AUTH)
    for _ in range(MAX_ATTEMPTS):
        store.verify(PHONE, "000000", purpose=AUTH)
    assert store.is_verification_locked(PHONE, purpose=AUTH) is False

    # 코드를 새로 받아도 오입력 기록은 이어진다 — 코드마다 시도 횟수가 되살아나지 않는다.
    clock.advance(RESEND_COOLDOWN_SEC)
    store.issue(PHONE, "654321", purpose=AUTH)
    assert store.verify(PHONE, "000000", purpose=AUTH) == VERIFY_MISMATCH
    assert store.verify(PHONE, "000000", purpose=AUTH) == VERIFY_MISMATCH
    assert store.is_verification_locked(PHONE, purpose=AUTH) is True

    # 창은 굴러간다 — 첫 코드의 오입력들이 1시간을 넘기면 남은 2회로는 잠기지 않는다.
    clock.advance(pv.THROTTLE_WINDOW_SEC - RESEND_COOLDOWN_SEC)
    assert store.is_verification_locked(PHONE, purpose=AUTH) is False


def test_success_and_missing_code_are_not_failures(monkeypatch):
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", 1)
    store, clock = make_store()
    # 코드 없이 확인 · 만료된 코드 확인은 추측이 아니다.
    assert store.verify(PHONE, "000000", purpose=AUTH) == VERIFY_NO_CODE
    store.issue(PHONE, "123456", purpose=AUTH)
    clock.advance(CODE_TTL_SEC + 1)
    assert store.verify(PHONE, "123456", purpose=AUTH) == VERIFY_EXPIRED
    store.issue(PHONE, "123456", purpose=AUTH)
    assert store.verify(PHONE, "123456", purpose=AUTH) == VERIFY_OK
    assert store.is_verification_locked(PHONE, purpose=AUTH) is False


def test_success_clears_earlier_failures_for_every_purpose(monkeypatch):
    # 4번 틀리고 성공한 뒤 한 번 더 틀려도 잠기지 않는다 — 성공이 앞선 오입력을 지운다.
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", 5)
    monkeypatch.setattr(pv, "LEGACY_MAX_FAILS_PER_HOUR", 5)
    for purpose in (AUTH, pv.PURPOSE_LOGIN, pv.PURPOSE_RESET_PASSWORD):
        store, clock = make_store()
        store.issue(PHONE, "123456", purpose=purpose)
        for _ in range(4):
            assert store.verify(PHONE, "000000", purpose=purpose) == VERIFY_MISMATCH
        assert store.verify(PHONE, "123456", purpose=purpose) == VERIFY_OK
        clock.advance(RESEND_COOLDOWN_SEC)
        store.issue(PHONE, "654321", purpose=purpose)
        assert store.verify(PHONE, "000000", purpose=purpose) == VERIFY_MISMATCH
        assert store.is_verification_locked(PHONE, purpose=purpose) is False
        assert store.verify(PHONE, "654321", purpose=purpose) == VERIFY_OK


def test_throttle_is_scoped_by_purpose(monkeypatch):
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", 1)
    store, _ = make_store()
    store.issue(PHONE, "123456", purpose=AUTH)
    store.verify(PHONE, "000000", purpose=AUTH)
    assert store.is_verification_locked(PHONE, purpose=AUTH) is True
    for purpose in (pv.PURPOSE_REGISTER, pv.PURPOSE_LOGIN):
        assert store.seconds_until_send(PHONE, purpose=purpose) == 0
        assert store.is_verification_locked(PHONE, purpose=purpose) is False


def test_reset_clears_throttle(monkeypatch):
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", 1)
    store, _ = make_store()
    store.issue(PHONE, "123456", purpose=AUTH)
    store.verify(PHONE, "000000", purpose=AUTH)
    assert store.is_verification_locked(PHONE, purpose=AUTH) is True
    assert store.seconds_until_send(PHONE, purpose=AUTH) > 0
    store.reset()
    assert store.is_verification_locked(PHONE, purpose=AUTH) is False
    assert store.seconds_until_send(PHONE, purpose=AUTH) == 0


def test_stale_throttle_entries_are_swept():
    # 문자를 받은 번호마다 기록이 영원히 쌓이지 않는다 — 창이 지난 항목은 다음 발송 때 지운다.
    store, clock = make_store()
    store.issue("01000000001", "123456", purpose=AUTH)
    clock.advance(pv.THROTTLE_WINDOW_SEC + 1)
    store.issue("01000000002", "123456", purpose=AUTH)
    assert (AUTH, "01000000001") not in store._throttles
    assert (AUTH, "01000000002") in store._throttles


def test_seconds_until_unlocked_counts_down_to_window_roll_off(monkeypatch):
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", 2)
    store, clock = make_store()
    assert store.seconds_until_unlocked(PHONE, purpose=AUTH) == 0  # 기록 없음
    store.issue(PHONE, "123456", purpose=AUTH)
    store.verify(PHONE, "000000", purpose=AUTH)  # t=0
    assert store.seconds_until_unlocked(PHONE, purpose=AUTH) == 0  # 상한 아래
    clock.advance(10)
    store.verify(PHONE, "000000", purpose=AUTH)  # t=10 → 잠금
    clock.advance(10)
    store.verify(PHONE, "000000", purpose=AUTH)  # t=20 — 상한을 넘어 쌓인 오입력

    # 상한 아래(1회)로 내려가려면 t=0 · t=10 두 건이 창을 벗어나야 한다 → t=10 기준.
    assert store.seconds_until_unlocked(PHONE, purpose=AUTH) == pv.THROTTLE_WINDOW_SEC - 10
    # 1초 미만이 남아도 0 이 아니다(잠긴 동안은 항상 1 이상).
    clock.advance(pv.THROTTLE_WINDOW_SEC - 10 - 0.5)
    assert store.seconds_until_unlocked(PHONE, purpose=AUTH) == 1
    assert store.is_verification_locked(PHONE, purpose=AUTH) is True
    clock.advance(0.5)
    assert store.seconds_until_unlocked(PHONE, purpose=AUTH) == 0
    assert store.is_verification_locked(PHONE, purpose=AUTH) is False


def test_seconds_until_unlocked_is_zero_when_fail_cap_disabled(monkeypatch):
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", 0)
    store, _ = make_store()
    store.issue(PHONE, "123456", purpose=AUTH)
    for _ in range(MAX_ATTEMPTS):
        store.verify(PHONE, "000000", purpose=AUTH)
    assert store.seconds_until_unlocked(PHONE, purpose=AUTH) == 0


def test_non_ascii_code_is_plain_mismatch(monkeypatch):
    # 전각 숫자 붙여넣기 · 짝 없는 서로게이트 — str 비교면 compare_digest 가 TypeError(→ 500).
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", MAX_ATTEMPTS)
    store, _ = make_store()
    store.issue(PHONE, "123456", purpose=AUTH)
    assert store.verify(PHONE, "１２３４５６", purpose=AUTH) == VERIFY_MISMATCH
    assert store.verify(PHONE, "\ud800", purpose=AUTH) == VERIFY_MISMATCH
    assert store.verify(PHONE, "일이삼사오육", purpose=AUTH) == VERIFY_MISMATCH
    # 보통 오입력과 똑같이 시도 횟수 · 오입력 기록에 들어간다.
    assert store.verify(PHONE, "000000", purpose=AUTH) == VERIFY_MISMATCH
    assert store.verify(PHONE, "１２３４５６", purpose=AUTH) == VERIFY_TOO_MANY
    assert store.is_verification_locked(PHONE, purpose=AUTH) is True

    # 구 경로(기본 목적)도 같은 비교를 탄다.
    store.issue(PHONE, "123456")
    assert store.verify(PHONE, "１２３４５６") == VERIFY_MISMATCH
    assert store.verify(PHONE, "123456") == VERIFY_OK


# --------------------------------------------------------------------------- #
# 구 목적 스로틀 (2026-10-29) — 가입·로그인·ID 찾기·비밀번호 찾기도 1시간에 5번만 맞혀 본다
# --------------------------------------------------------------------------- #

LEGACY_PURPOSES = (
    pv.PURPOSE_REGISTER,
    pv.PURPOSE_LOGIN,
    pv.PURPOSE_FIND_ID,
    pv.PURPOSE_RESET_PASSWORD,
)


def _pin_defaults(monkeypatch) -> None:
    """환경변수로 바뀌어 있어도 기본 정책(코드당 5회 · 구 목적 시간당 5회)으로 본다."""
    monkeypatch.setattr(pv, "MAX_ATTEMPTS", 5)
    monkeypatch.setattr(pv, "LEGACY_MAX_FAILS_PER_HOUR", 5)


def test_legacy_default_fail_cap_is_five():
    # 기본값은 5회("5번 인증하게") — 환경변수로 바꾼 실행에서는 값 대신 연결만 본다.
    if "SMS_LEGACY_MAX_FAILS_PER_HOUR" not in os.environ:
        assert pv.LEGACY_MAX_FAILS_PER_HOUR == 5
    assert pv._max_fails_per_hour(pv.PURPOSE_PHONE_AUTH) == pv.MAX_FAILS_PER_HOUR
    for purpose in LEGACY_PURPOSES:
        assert pv._max_fails_per_hour(purpose) == pv.LEGACY_MAX_FAILS_PER_HOUR


def test_legacy_five_wrongs_on_one_code_lock_the_purpose(monkeypatch):
    _pin_defaults(monkeypatch)
    for purpose in LEGACY_PURPOSES:
        store, clock = make_store()
        store.issue(PHONE, "123456", purpose=purpose)
        for _ in range(4):
            assert store.verify(PHONE, "000000", purpose=purpose) == VERIFY_MISMATCH
        assert store.verify(PHONE, "000000", purpose=purpose) == VERIFY_TOO_MANY
        assert store.is_verification_locked(PHONE, purpose=purpose) is True
        assert store.seconds_until_unlocked(PHONE, purpose=purpose) == pv.THROTTLE_WINDOW_SEC

        # 새 코드를 받아도(쿨다운이 지나도) 시도 횟수가 되살아나지 않는다 — 맞는 코드도 거절.
        clock.advance(RESEND_COOLDOWN_SEC)
        store.issue(PHONE, "654321", purpose=purpose)
        assert store.verify(PHONE, "654321", purpose=purpose) == VERIFY_TOO_MANY
        # 잠금 거절은 오입력으로 세지 않는다 — 잠금 시각이 뒤로 밀리지 않는다.
        assert (
            store.seconds_until_unlocked(PHONE, purpose=purpose)
            == pv.THROTTLE_WINDOW_SEC - RESEND_COOLDOWN_SEC
        )


def test_legacy_fail_cap_spans_codes_and_rolls_off(monkeypatch):
    _pin_defaults(monkeypatch)
    store, clock = make_store()
    store.issue(PHONE, "123456", purpose=pv.PURPOSE_LOGIN)
    for _ in range(3):
        assert store.verify(PHONE, "000000", purpose=pv.PURPOSE_LOGIN) == VERIFY_MISMATCH

    clock.advance(RESEND_COOLDOWN_SEC)
    store.issue(PHONE, "654321", purpose=pv.PURPOSE_LOGIN)
    assert store.verify(PHONE, "000000", purpose=pv.PURPOSE_LOGIN) == VERIFY_MISMATCH
    # 누적 5번째 — 이 코드는 아직 2번째 오입력이지만 목적이 잠긴다. 'code mismatch' 로 한 번
    # 더 시도하게 두지 않고 그 자리에서 TOO_MANY 다.
    assert store.verify(PHONE, "000000", purpose=pv.PURPOSE_LOGIN) == VERIFY_TOO_MANY
    assert store.verify(PHONE, "654321", purpose=pv.PURPOSE_LOGIN) == VERIFY_TOO_MANY
    # 첫 코드의 오입력(t=0)이 창을 벗어날 때까지.
    unlock_in = pv.THROTTLE_WINDOW_SEC - RESEND_COOLDOWN_SEC
    assert store.seconds_until_unlocked(PHONE, purpose=pv.PURPOSE_LOGIN) == unlock_in

    # 잠금이 풀리면(첫 코드 오입력 3건이 창 밖) 새 코드의 맞는 번호가 통과한다.
    clock.advance(unlock_in)
    assert store.is_verification_locked(PHONE, purpose=pv.PURPOSE_LOGIN) is False
    store.issue(PHONE, "111111", purpose=pv.PURPOSE_LOGIN)
    assert store.verify(PHONE, "111111", purpose=pv.PURPOSE_LOGIN) == VERIFY_OK


def test_legacy_lock_answers_before_no_code_and_expired(monkeypatch):
    _pin_defaults(monkeypatch)
    store, clock = make_store()
    store.issue(PHONE, "123456")
    for _ in range(5):
        store.verify(PHONE, "000000")
    # 코드가 없어도(5번째에 폐기됐다) 잠금이 먼저다.
    assert store.verify(PHONE, "123456") == VERIFY_TOO_MANY
    clock.advance(RESEND_COOLDOWN_SEC)
    store.issue(PHONE, "123456")
    clock.advance(CODE_TTL_SEC + 1)
    assert store.verify(PHONE, "123456") == VERIFY_TOO_MANY


def test_legacy_cooldown_survives_too_many(monkeypatch):
    # 쿨다운만 본다 — 잠금은 끈다.
    monkeypatch.setattr(pv, "LEGACY_MAX_FAILS_PER_HOUR", 0)
    for purpose in LEGACY_PURPOSES:
        store, clock = make_store()
        store.issue(PHONE, "123456", purpose=purpose)
        for _ in range(MAX_ATTEMPTS):
            store.verify(PHONE, "000000", purpose=purpose)
        # 예전 쿨다운(코드 항목)은 TOO_MANY 와 함께 사라졌다 — 그게 우회 구멍이었다.
        assert store.seconds_until_resend(PHONE, purpose=purpose) == 0
        assert store.seconds_until_send(PHONE, purpose=purpose) == RESEND_COOLDOWN_SEC
        assert store.seconds_until_unlocked(PHONE, purpose=purpose) == 0
        clock.advance(RESEND_COOLDOWN_SEC)
        assert store.seconds_until_send(PHONE, purpose=purpose) == 0


def test_legacy_cooldown_is_released_by_success_but_phone_auth_is_not():
    for purpose in LEGACY_PURPOSES:
        store, _ = make_store()
        store.issue(PHONE, "123456", purpose=purpose)
        assert store.seconds_until_send(PHONE, purpose=purpose) == RESEND_COOLDOWN_SEC
        assert store.verify(PHONE, "123456", purpose=purpose) == VERIFY_OK
        # 예전처럼 성공하면 곧바로 다시 받을 수 있다(로그인 직후 다른 기기 로그인 등).
        assert store.seconds_until_send(PHONE, purpose=purpose) == 0
        # 다시 보내면 쿨다운이 다시 선다.
        store.issue(PHONE, "123456", purpose=purpose)
        assert store.seconds_until_send(PHONE, purpose=purpose) == RESEND_COOLDOWN_SEC

    store, _ = make_store()
    store.issue(PHONE, "123456", purpose=AUTH)
    assert store.verify(PHONE, "123456", purpose=AUTH) == VERIFY_OK
    assert store.seconds_until_send(PHONE, purpose=AUTH) == RESEND_COOLDOWN_SEC


def test_legacy_hourly_send_cap(monkeypatch):
    monkeypatch.setattr(pv, "MAX_SENDS_PER_HOUR", 3)
    store, clock = make_store()
    for _ in range(3):
        assert store.seconds_until_send(PHONE, purpose=pv.PURPOSE_LOGIN) == 0
        store.issue(PHONE, "123456", purpose=pv.PURPOSE_LOGIN)
        # 성공으로 쿨다운이 풀려도 발송 수는 남는다.
        assert store.verify(PHONE, "123456", purpose=pv.PURPOSE_LOGIN) == VERIFY_OK
        clock.advance(1)
    expected = pv.THROTTLE_WINDOW_SEC - 3
    assert store.seconds_until_send(PHONE, purpose=pv.PURPOSE_LOGIN) == expected
    clock.advance(expected)
    assert store.seconds_until_send(PHONE, purpose=pv.PURPOSE_LOGIN) == 0


def test_legacy_and_phone_auth_caps_are_separate(monkeypatch):
    # 휴대폰 로그인 상한(SMS_MAX_FAILS_PER_HOUR)은 구 목적을 잠그지 않고, 반대도 같다.
    monkeypatch.setattr(pv, "MAX_FAILS_PER_HOUR", 2)
    monkeypatch.setattr(pv, "LEGACY_MAX_FAILS_PER_HOUR", 3)
    store, _ = make_store()
    for purpose in (AUTH, pv.PURPOSE_REGISTER):
        store.issue(PHONE, "123456", purpose=purpose)
        for _ in range(2):
            store.verify(PHONE, "000000", purpose=purpose)
    assert store.is_verification_locked(PHONE, purpose=AUTH) is True
    assert store.is_verification_locked(PHONE, purpose=pv.PURPOSE_REGISTER) is False
    assert store.verify(PHONE, "123456", purpose=pv.PURPOSE_REGISTER) == VERIFY_OK


def test_legacy_lock_is_scoped_by_purpose(monkeypatch):
    _pin_defaults(monkeypatch)
    store, _ = make_store()
    store.issue(PHONE, "123456", purpose=pv.PURPOSE_RESET_PASSWORD)
    for _ in range(5):
        store.verify(PHONE, "000000", purpose=pv.PURPOSE_RESET_PASSWORD)
    assert store.is_verification_locked(PHONE, purpose=pv.PURPOSE_RESET_PASSWORD) is True
    # 같은 번호의 다른 목적 · 다른 번호의 같은 목적은 그대로다.
    for purpose in (pv.PURPOSE_REGISTER, pv.PURPOSE_LOGIN, pv.PURPOSE_FIND_ID, AUTH):
        assert store.is_verification_locked(PHONE, purpose=purpose) is False
        store.issue(PHONE, "222222", purpose=purpose)
        assert store.verify(PHONE, "222222", purpose=purpose) == VERIFY_OK
    store.issue("01000000002", "333333", purpose=pv.PURPOSE_RESET_PASSWORD)
    assert store.verify("01000000002", "333333", purpose=pv.PURPOSE_RESET_PASSWORD) == VERIFY_OK


def test_legacy_fail_cap_can_be_disabled(monkeypatch):
    monkeypatch.setattr(pv, "LEGACY_MAX_FAILS_PER_HOUR", 0)
    store, clock = make_store()
    for _ in range(3):
        store.issue(PHONE, "123456")
        for _ in range(MAX_ATTEMPTS):
            store.verify(PHONE, "000000")
        clock.advance(RESEND_COOLDOWN_SEC)
    assert store.is_verification_locked(PHONE) is False
    store.issue(PHONE, "123456")
    assert store.verify(PHONE, "123456") == VERIFY_OK
