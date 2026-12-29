"""주변 찾기 임시 코드 엔드포인트 (2026-10-30) — HTTP 배선.

- POST /nearby/code      내 코드(`~` + 7자) · 수명 · 로그인 필요
- POST /nearby/resolve   들은 코드 → username. 나 자신 · 나를 차단한 사람 · 모르는 값은 뺀다.
                         내가 차단한 사람은 준다 — 레이더에 "차단됨" 으로 선다(2026-10-31)
"""

import pytest

from binu_server.services import nearby_codes as module
from binu_server.services.nearby_codes import NearbyCodeStore, is_code
from tests.integration.test_group_conversations import _register_and_login


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(autouse=True)
def _fresh_store(monkeypatch):
    store = NearbyCodeStore()
    monkeypatch.setattr(module, "nearby_codes", store)
    import binu_server.api.routers.nearby as router_module

    monkeypatch.setattr(router_module, "nearby_codes", store)
    return store


async def test_code_then_resolve(client):
    ta = await _register_and_login(client, "u_near_a", "01091300001")
    tb = await _register_and_login(client, "u_near_b", "01091300002")

    resp = await client.post("/nearby/code", headers=_auth(ta))
    assert resp.status_code == 200
    code_a = resp.json()["code"]
    assert is_code(code_a)
    assert resp.json()["expires_in_sec"] > 0
    code_b = (await client.post("/nearby/code", headers=_auth(tb))).json()["code"]

    resolved = await client.post(
        "/nearby/resolve", json={"codes": [code_a, code_b, "uuf1asjez3n2z"]}, headers=_auth(tb)
    )
    assert resolved.status_code == 200
    # 나 자신(code_b)과 코드가 아닌 값은 뺀다.
    assert resolved.json() == {"users": {code_a: "u_near_a"}}


async def test_only_who_blocked_me_is_hidden(client):
    """나를 차단한 사람은 빼고, 내가 차단한 사람은 준다 (2026-10-31).

    안드로이드는 username 을 그대로 알려 내가 차단한 사람도 "차단됨" 으로 서는데(프로필이
    `blocked_by_me` 를 싣는다), 예전에는 아이폰 코드만 여기서 빠져 폰에 따라 달랐다.
    """
    ta = await _register_and_login(client, "u_near_c", "01091300003")
    tb = await _register_and_login(client, "u_near_d", "01091300004")
    code_a = (await client.post("/nearby/code", headers=_auth(ta))).json()["code"]
    code_b = (await client.post("/nearby/code", headers=_auth(tb))).json()["code"]
    assert (
        await client.post("/blocks", json={"target_username": "u_near_d"}, headers=_auth(ta))
    ).status_code == 200

    by_blocked = await client.post("/nearby/resolve", json={"codes": [code_a]}, headers=_auth(tb))
    by_blocker = await client.post("/nearby/resolve", json={"codes": [code_b]}, headers=_auth(ta))
    assert by_blocked.json() == {"users": {}}
    assert by_blocker.json() == {"users": {code_b: "u_near_d"}}
    # 레이더는 그 사람 프로필을 보고 "차단됨" 으로 세운다 — 프로필은 404 가 아니다.
    profile = await client.get("/friends/u_near_d", headers=_auth(ta))
    assert profile.status_code == 200
    assert profile.json()["blocked_by_me"] is True


async def test_auth_and_limits(client):
    assert (await client.post("/nearby/code")).status_code == 401
    ta = await _register_and_login(client, "u_near_e", "01091300005")
    assert (
        await client.post("/nearby/resolve", json={"codes": []}, headers=_auth(ta))
    ).status_code == 422
    too_many = {"codes": [f"~{i:07d}" for i in range(31)]}
    assert (
        await client.post("/nearby/resolve", json=too_many, headers=_auth(ta))
    ).status_code == 422
