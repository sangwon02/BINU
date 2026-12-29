"""친구 교환(QR) 서버 코드를 뺀 뒤의 부팅 · 호환 (2026-10-24).

- 서버가 FRIEND_EXCHANGE_SECRET 없이 뜬다. 교환 모듈이 import 때 이 키를 읽어서, 키가 없는
  운영 .env 로는 부팅이 죽었다(테스트는 conftest 가 키를 채워 줘서 몰랐다).
- 교환 경로(/friends/exchange*, PATCH /me/equipped-item)는 없다.
- 교환 시절 dev 빌드가 보내던 여분 body(수락 · 거절의 exchange_id)는 버리고 그대로 처리한다.
  응답의 교환 칸(character · owned_item_ids · exchange …)은 어느 앱 버전도 필수로 읽지 않아
  (zod nullish/default, 지금 앱은 아예 안 읽는다) 내려주지 않는다.
"""

import os
import subprocess
import sys
from pathlib import Path

from binu_server.main import app
from tests.integration.test_group_conversations import _register_and_login

SERVER_ROOT = Path(__file__).resolve().parents[2]


def test_server_imports_without_the_exchange_secret():
    env = {k: v for k, v in os.environ.items() if k != "FRIEND_EXCHANGE_SECRET"}
    result = subprocess.run(
        [sys.executable, "-c", "import binu_server.main as m; print(len(m.app.routes))"],
        cwd=SERVER_ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == str(len(app.routes))


def test_no_exchange_routes_remain():
    paths = [getattr(route, "path", "") for route in app.routes]
    assert [p for p in paths if "exchange" in p or "equipped" in p] == []


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def test_me_has_no_character_fields(client):
    token = await _register_and_login(client, "u_jun", "01090005501")

    resp = await client.get("/me", headers=_auth(token))

    assert resp.status_code == 200, resp.text
    assert {"character", "owned_item_ids"}.isdisjoint(resp.json())


async def test_accept_and_reject_ignore_a_stray_exchange_body(client):
    jun = await _register_and_login(client, "u_jun", "01090005502")
    hana = await _register_and_login(client, "u_hana", "01090005503")
    mina = await _register_and_login(client, "u_mina", "01090005504")
    for sender in (jun, mina):
        resp = await client.post(
            "/friends/requests", json={"target_username": "u_hana"}, headers=_auth(sender)
        )
        assert resp.status_code == 200, resp.text

    accepted = await client.post(
        "/friends/requests/follow-u_jun-u_hana/accept",
        json={"exchange_id": "00000000-0000-0000-0000-000000000000"},
        headers=_auth(hana),
    )
    rejected = await client.post(
        "/friends/requests/follow-u_mina-u_hana/reject",
        json={"exchange_id": "00000000-0000-0000-0000-000000000000"},
        headers=_auth(hana),
    )

    assert (accepted.status_code, accepted.json()["status"]) == (200, "accepted")
    assert (rejected.status_code, rejected.json()["status"]) == (200, "rejected")
    assert {"exchange", "relationship", "exchange_completed_now"}.isdisjoint(accepted.json())
