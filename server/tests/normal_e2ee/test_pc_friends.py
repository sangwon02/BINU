"""PC 비누 · PC 토큰으로 쓰는 친구 목록 · 검색 · 요청 · 차단 · 내 이름 · 사진 (목록에 있는 것만)."""

from io import BytesIO

import pytest
from PIL import Image

from tests.normal_e2ee.test_device_mailbox import _setup


@pytest.fixture(autouse=True)
def _pc_enabled(monkeypatch):
    monkeypatch.setenv("BINU_PC_ENABLED", "1")
    from binu_server.api.routers import pc as pc_router

    pc_router._starts.clear()


async def test_pc_token_lists_searches_and_requests_friends(client, register_user):
    alice_h, pc_h, _, bobby_h, _ = await _setup(client, register_user)

    r = await client.get("/friends", headers=pc_h)
    assert r.status_code == 200 and r.json() == []

    found = await client.get("/users/search", params={"q": "bobby"}, headers=pc_h)
    assert found.status_code == 200
    assert [x["username"] for x in found.json()["items"]] == ["bobby"]

    sent = await client.post("/friends/requests", json={"target_username": "bobby"}, headers=pc_h)
    assert sent.status_code == 200, sent.text
    assert [
        x["username"] for x in (await client.get("/friends/requests/sent", headers=pc_h)).json()
    ] == ["bobby"]

    # bobby 가 PC 를 거쳐 온 요청을 휴대폰에서 받는다 → 되걸면 친구
    incoming = (await client.get("/friends/requests", headers=bobby_h)).json()
    assert [x["username"] for x in incoming] == ["alice"]
    back = await client.post(
        "/friends/requests", json={"target_username": "alice"}, headers=bobby_h
    )
    assert back.status_code == 200
    assert [x["username"] for x in (await client.get("/friends", headers=pc_h)).json()] == ["bobby"]


async def test_pc_token_stays_out_of_other_friend_apis_and_when_disabled(
    client, register_user, monkeypatch
):
    _, pc_h, _, _, _ = await _setup(client, register_user)
    assert (await client.delete("/friends/bobby", headers=pc_h)).status_code == 401
    assert (await client.delete("/me", headers=pc_h)).status_code == 401
    assert (await client.patch("/me/handle", json={"handle": "x"}, headers=pc_h)).status_code == 401
    assert (await client.patch("/me/bio", json={"bio": "x"}, headers=pc_h)).status_code == 401

    monkeypatch.setenv("BINU_PC_ENABLED", "0")
    for path in ("/friends", "/blocks"):
        assert (await client.get(path, headers=pc_h)).status_code == 401
    nick = await client.patch("/me/nickname", json={"nickname": "몰래"}, headers=pc_h)
    assert nick.status_code == 401


async def test_pc_token_blocks_and_unblocks(client, register_user):
    alice_h, pc_h, _, _, _ = await _setup(client, register_user)
    r = await client.post("/blocks", json={"target_username": "bobby"}, headers=pc_h)
    assert r.status_code == 200, r.text
    # 휴대폰에서도 같은 차단이다
    for h in (alice_h, pc_h):
        assert [x["username"] for x in (await client.get("/blocks", headers=h)).json()] == ["bobby"]
    assert (await client.delete("/blocks/bobby", headers=pc_h)).status_code == 200
    assert (await client.get("/blocks", headers=alice_h)).json() == []


async def test_pc_token_edits_own_name_and_photo(client, register_user):
    alice_h, pc_h, _, _, _ = await _setup(client, register_user)
    r = await client.patch("/me/nickname", json={"nickname": "새 이름"}, headers=pc_h)
    assert r.status_code == 200, r.text
    assert (await client.get("/me", headers=alice_h)).json()["nickname"] == "새 이름"

    png = BytesIO()
    Image.new("RGB", (8, 8), "red").save(png, "PNG")
    up = await client.post(
        "/me/profile-image", files={"file": ("a.png", png.getvalue(), "image/png")}, headers=pc_h
    )
    assert up.status_code == 200, up.text
    assert (await client.get("/pc/profile", headers=pc_h)).json() == {
        "nickname": "새 이름",
        "profile_image_url": up.json()["profile_image_url"],
    }
    assert (await client.delete("/me/profile-image", headers=pc_h)).status_code == 200
    assert (await client.get("/pc/profile", headers=pc_h)).json()["profile_image_url"] is None
    # 휴대폰 토큰으로는 PC 주소를 못 쓴다
    assert (await client.get("/pc/profile", headers=alice_h)).status_code == 401
