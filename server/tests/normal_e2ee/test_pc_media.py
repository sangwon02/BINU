"""PC 비누 · PC 토큰으로 일반 미디어 올리기 · 받기 (휴대폰과 같은 규칙, PC 기능이 켜졌을 때만)."""

import pytest

from tests.normal_e2ee.test_device_mailbox import _setup


@pytest.fixture(autouse=True)
def _pc_enabled(monkeypatch):
    monkeypatch.setenv("BINU_PC_ENABLED", "1")
    from binu_server.api.routers import pc as pc_router

    pc_router._starts.clear()


async def test_pc_uploads_and_peer_phone_downloads(client, register_user):
    _, pc_h, _, bobby_h, _ = await _setup(client, register_user)
    ticket = await client.post("/media/upload_ticket", json={"size": 3}, headers=pc_h)
    assert ticket.status_code == 201, ticket.text
    aid = ticket.json()["attachment_id"]
    assert (
        await client.put(f"/media/upload/{aid}", content=b"abc", headers=pc_h)
    ).status_code == 200
    # 상대 휴대폰이 PC 가 올린 암호문을 받는다 — 열쇠는 메시지 안에만 있다.
    dl = await client.get(f"/media/download/{aid}", headers=bobby_h)
    assert dl.status_code == 307
    assert (await client.get(f"/media/blob/{aid}", headers=bobby_h)).content == b"abc"


async def test_pc_downloads_phone_upload_and_large_uploads_accept_pc(client, register_user):
    alice_h, pc_h, _, _, _ = await _setup(client, register_user)
    aid = (await client.post("/media/upload_ticket", json={"size": 3}, headers=alice_h)).json()[
        "attachment_id"
    ]
    await client.put(f"/media/upload/{aid}", content=b"xyz", headers=alice_h)
    assert (await client.get(f"/media/download/{aid}", headers=pc_h)).status_code == 307
    assert (await client.get(f"/media/blob/{aid}", headers=pc_h)).content == b"xyz"
    # 큰 영상 경로도 PC 토큰을 받는다(없는 id 라 401 이 아닌 다른 답이면 인증은 통과).
    assert (
        await client.get("/media/uploads/" + "0" * 32 + "/download-url", headers=pc_h)
    ).status_code != 401


async def test_pc_token_rejected_on_media_when_disabled(client, register_user, monkeypatch):
    _, pc_h, _, _, _ = await _setup(client, register_user)
    monkeypatch.setenv("BINU_PC_ENABLED", "0")
    assert (
        await client.post("/media/upload_ticket", json={"size": 3}, headers=pc_h)
    ).status_code == 401
