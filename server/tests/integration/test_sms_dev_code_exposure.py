"""dev_code 가 라우터 응답에 실리는 조건 — HTTP 레벨 회귀 테스트.

노출 판정은 `services/sms.py::SmsSender.expose_dev_code` 한 곳에만 있고, 두 라우터
(`sms_auth.py::sms_request` · `auth.py::_send_code`) 가 그걸 그대로 읽는다.
여기서 고정하는 것: **플래그를 켜지 않은 서버는 어떤 경로로도 인증번호를 응답에 싣지
않는다.** (예전엔 `not is_live` 였고 SMS_MODE 기본값이 mock 이라, env 한 줄을 빠뜨린
배포가 로그인 2차 인증번호와 비밀번호 재설정 인증번호를 그대로 돌려줬다 —
번호만 아는 사람이 문자 수신 없이 계정을 가져갈 수 있었다.)

기본 하니스(tests/conftest.py)는 플래그를 켜 둔다 — 안 그러면 테스트가 로그인 2단계를
통과할 수 없다. 그래서 각 테스트가 필요한 지점에서만 fail-closed sender 로 바꿔 낀다.
"""

from binu_server.api.routers import auth as auth_router
from binu_server.api.routers import sms_auth as sms_auth_router
from binu_server.services.sms import SmsSender

# dev_code 를 내주지 않는 서버(= 플래그 없는 배포). mock 이라 실발송은 없다.
_CLOSED = SmsSender(mode="mock", expose_dev_code=False)


async def test_register_sms_request_hides_dev_code_without_flag(client, monkeypatch):
    monkeypatch.setattr(sms_auth_router, "sms_sender", _CLOSED)
    resp = await client.post("/auth/sms/request", json={"phone": "01012345678"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "SENT"
    assert "dev_code" not in body


async def test_login_and_reset_requests_hide_dev_code_without_flag(client, monkeypatch):
    # 가입까지는 플래그가 켜진 기본 하니스로 끝낸다.
    phone = "01099998888"
    req = await client.post("/auth/sms/request", json={"phone": phone})
    ver = await client.post(
        "/auth/sms/verify", json={"phone": phone, "code": req.json()["dev_code"]}
    )
    assert ver.status_code == 200, ver.text
    reg = await client.post(
        "/register",
        json={"username": "closeduser", "password": "pw", "nickname": "n", "phone": phone},
    )
    assert reg.json()["status"] == "CREATED", reg.text

    start = await client.post("/login", json={"username": "closeduser", "password": "pw"})
    assert start.status_code == 200, start.text

    # 여기서부터 fail-closed 서버 — auth.py 의 공용 `_send_code` 를 쓰는 세 경로 전부.
    monkeypatch.setattr(auth_router, "sms_sender", _CLOSED)

    sms = await client.post("/login/sms/request", json={"ticket": start.json()["ticket"]})
    assert sms.status_code == 200, sms.text
    assert "dev_code" not in sms.json()

    find_id = await client.post("/auth/find-id/request", json={"phone": phone})
    assert find_id.status_code == 200, find_id.text
    assert "dev_code" not in find_id.json()

    reset = await client.post(
        "/auth/reset-password/request", json={"username": "closeduser", "phone": phone}
    )
    assert reset.status_code == 200, reset.text
    assert "dev_code" not in reset.json()
