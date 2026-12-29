"""dev_code 노출 게이트 — SMS_MODE 와 분리된 명시적 플래그인지 고정한다.

왜 회귀 테스트가 필요한가: 예전 조건은 `not sms_sender.is_live` 였고 SMS_MODE 기본값이
mock 이라, 배포 .env 에 `SMS_MODE=live` 한 줄을 빠뜨리면 서버가 조용히 mock 으로 뜨면서
로그인 2차 인증번호·비밀번호 재설정 인증번호를 **HTTP 응답 바디로 그대로** 돌려줬다.
번호만 아는 사람이 문자 수신 없이 계정을 가져갈 수 있는 fail-open 이었다.

이제 노출은 `BINU_EXPOSE_DEV_SMS_CODE` 를 명시적으로 켠 경우에만 일어난다.
"""

import pytest

from binu_server.services import sms as sms_module
from binu_server.services.sms import SmsSender


def test_default_mock_sender_does_not_expose_dev_code():
    # env 를 하나도 안 준 배포 = mock. 그래도 인증번호는 절대 응답에 실리면 안 된다.
    sender = SmsSender(mode="mock", expose_dev_code=False)
    assert sender.is_live is False
    assert sender.expose_dev_code is False


def test_explicit_flag_exposes_dev_code_in_mock():
    sender = SmsSender(mode="mock", expose_dev_code=True)
    assert sender.expose_dev_code is True


def test_live_never_exposes_dev_code_even_when_requested():
    # 이중 방어: 플래그가 켜져 있어도 실발송 모드에서는 절대 노출하지 않는다.
    sender = SmsSender(mode="live", expose_dev_code=True)
    assert sender.dev_code_requested is True
    assert sender.expose_dev_code is False


@pytest.mark.parametrize("raw", ["1", "true", "TRUE", "yes", "on"])
def test_env_flag_truthy_values(monkeypatch, raw):
    monkeypatch.setenv("BINU_EXPOSE_DEV_SMS_CODE", raw)
    assert SmsSender(mode="mock").dev_code_requested is True


@pytest.mark.parametrize("raw", ["0", "false", "", "no", "maybe"])
def test_env_flag_defaults_closed(monkeypatch, raw):
    # 인식 못 하는 값은 "켜지 않은 것" 으로 본다(fail-closed).
    monkeypatch.setenv("BINU_EXPOSE_DEV_SMS_CODE", raw)
    assert SmsSender(mode="mock").dev_code_requested is False


def test_env_flag_absent_defaults_closed(monkeypatch):
    monkeypatch.delenv("BINU_EXPOSE_DEV_SMS_CODE", raising=False)
    assert SmsSender(mode="mock").dev_code_requested is False


# ---------------------------------------------------------------------------
# 부팅 가드 — 위험한 조합이면 부팅을 거부한다.
# ---------------------------------------------------------------------------


def test_boot_guard_rejects_dev_code_flag_with_live_mode(monkeypatch):
    monkeypatch.setattr(sms_module, "sms_sender", SmsSender(mode="live", expose_dev_code=True))
    monkeypatch.delenv("BINU_ENV", raising=False)
    with pytest.raises(RuntimeError, match="BINU_EXPOSE_DEV_SMS_CODE"):
        sms_module.assert_sms_config_is_deployable()


def test_boot_guard_rejects_production_with_mock_mode(monkeypatch):
    monkeypatch.setattr(sms_module, "sms_sender", SmsSender(mode="mock", expose_dev_code=False))
    monkeypatch.setenv("BINU_ENV", "production")
    with pytest.raises(RuntimeError, match="SMS_MODE=live"):
        sms_module.assert_sms_config_is_deployable()


def test_boot_guard_rejects_production_without_solapi_credentials(monkeypatch):
    monkeypatch.setattr(
        sms_module,
        "sms_sender",
        SmsSender(mode="live", api_key="", api_secret="", sender="", expose_dev_code=False),
    )
    monkeypatch.setenv("BINU_ENV", "production")
    with pytest.raises(RuntimeError, match="SOLAPI_API_KEY"):
        sms_module.assert_sms_config_is_deployable()


def test_boot_guard_passes_for_valid_production_config(monkeypatch):
    monkeypatch.setattr(
        sms_module,
        "sms_sender",
        SmsSender(
            mode="live",
            api_key="k",
            api_secret="s",
            sender="01012345678",
            expose_dev_code=False,
        ),
    )
    monkeypatch.setenv("BINU_ENV", "production")
    sms_module.assert_sms_config_is_deployable()


def test_boot_guard_passes_for_local_dev(monkeypatch):
    # 로컬(mock + 플래그 ON) 은 통과해야 한다 — 경고만 남긴다.
    monkeypatch.setattr(sms_module, "sms_sender", SmsSender(mode="mock", expose_dev_code=True))
    monkeypatch.delenv("BINU_ENV", raising=False)
    sms_module.assert_sms_config_is_deployable()
