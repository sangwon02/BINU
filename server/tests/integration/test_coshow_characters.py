"""CO-SHOW 캐릭터 보관함 (2026-11-12) — `POST /coshow/characters` · `GET|DELETE /me/coshow-characters`.

- 키가 맞으면 `@handle`(대소문자 · 앞의 @ 무시) 보관함에 들어가고, 본인 목록에 보인다
- 넣어도 아바타 조합은 바뀌지 않는다 (본인이 골라야 한다)
- 키가 없거나 틀리면 401, 서버에 키 설정이 없으면 503
- 모르는 핸들 404, 칸 데이터 모양이 틀리면 422, 미리보기가 PNG 가 아니면 422
- 아는 칸만 남긴다, 한 사람에 최근 20개만
- 남의 것은 지울 수 없다(404), 내 것은 지운다
"""

import base64

import pytest

from tests.integration.test_group_conversations import _verify_phone

KEY = "test-coshow-key"
PNG = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"\x00" * 32).decode()
PACK = {
    "v": 1,
    "skin": "#F3C6A5",
    "hair": "#1d1d22",
    "hairFront": [[4, 1, "#1d1d22"], [5, 1, "#2a2a30"]],
    "hairBack": [[4, 11, "#1d1d22"]],
    "torso": [["#00dcb0"] * 6 for _ in range(4)],
    "sleeve": ["#00dcb0", "#00dcb0", "#f3c6a5", "#f3c6a5"],
    "leg": ["#4585be", "#4585be", "#4585be"],
    "shoe": "#fafdff",
    "debug": {"ignored": True},
}


@pytest.fixture(autouse=True)
def _key(monkeypatch):
    monkeypatch.setenv("BINU_COSHOW_INGEST_KEY", KEY)


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def _signup(client, username: str, phone: str, handle: str) -> str:
    await _verify_phone(client, phone)
    resp = await client.post(
        "/register",
        json={
            "username": username,
            "password": "pw",
            "nickname": username,
            "phone": phone,
            "handle": handle,
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["access_token"]


async def _send(client, handle: str, pack=PACK, preview=PNG, key=KEY):
    headers = {"X-Coshow-Key": key} if key is not None else {}
    return await client.post(
        "/coshow/characters",
        json={"handle": handle, "pack": pack, "preview_png": preview},
        headers=headers,
    )


async def test_ingest_lands_in_owner_box_only(client):
    ta = await _signup(client, "u_jun", "01093000010", "jun.k")
    tb = await _signup(client, "u_hana", "01093000011", "hana")

    resp = await _send(client, "@JUN.K")
    assert resp.status_code == 200, resp.text
    assert resp.json()["handle"] == "jun.k"

    mine = (await client.get("/me/coshow-characters", headers=_auth(ta))).json()["characters"]
    assert len(mine) == 1
    got = mine[0]
    assert got["preview_png"] == PNG
    assert "debug" not in got["pack"]
    assert got["pack"]["skin"] == "#f3c6a5"
    assert got["pack"]["hairFront"] == PACK["hairFront"]

    others = (await client.get("/me/coshow-characters", headers=_auth(tb))).json()["characters"]
    assert others == []

    # 넣기만 해서는 아바타가 바뀌지 않는다
    q = await client.post("/pixel-recipes/query", json={"usernames": ["u_jun"]}, headers=_auth(tb))
    assert q.json()["recipes"] == []


async def test_key_required(client, monkeypatch):
    await _signup(client, "u_jun", "01093000020", "jun2")
    assert (await _send(client, "jun2", key=None)).status_code == 401
    assert (await _send(client, "jun2", key="wrong")).status_code == 401
    monkeypatch.delenv("BINU_COSHOW_INGEST_KEY")
    assert (await _send(client, "jun2")).status_code == 503


async def test_unknown_handle_and_bad_payloads(client):
    await _signup(client, "u_jun", "01093000030", "jun3")
    assert (await _send(client, "nobody")).status_code == 404
    assert (await _send(client, "jun3", pack={**PACK, "v": 2})).status_code == 422
    assert (
        await _send(client, "jun3", pack={**PACK, "torso": [["#000000"] * 5] * 4})
    ).status_code == 422
    assert (
        await _send(client, "jun3", pack={**PACK, "hairFront": [[99, 1, "#000000"]]})
    ).status_code == 422
    assert (await _send(client, "jun3", pack={**PACK, "skin": "red"})).status_code == 422
    bad_png = base64.b64encode(b"GIF89a....").decode()
    assert (await _send(client, "jun3", preview=bad_png)).status_code == 422
    assert (await _send(client, "jun3", preview=None)).status_code == 200


async def test_keeps_latest_20(client):
    ta = await _signup(client, "u_jun", "01093000040", "jun4")
    for _ in range(23):
        assert (await _send(client, "jun4")).status_code == 200
    mine = (await client.get("/me/coshow-characters", headers=_auth(ta))).json()["characters"]
    assert len(mine) == 20


async def test_delete_only_mine(client):
    ta = await _signup(client, "u_jun", "01093000050", "jun5")
    tb = await _signup(client, "u_hana", "01093000051", "hana5")
    cid = (await _send(client, "jun5")).json()["id"]
    assert (
        await client.delete(f"/me/coshow-characters/{cid}", headers=_auth(tb))
    ).status_code == 404
    assert (
        await client.delete(f"/me/coshow-characters/{cid}", headers=_auth(ta))
    ).status_code == 200
    mine = (await client.get("/me/coshow-characters", headers=_auth(ta))).json()["characters"]
    assert mine == []


async def test_login_required(client):
    assert (await client.get("/me/coshow-characters")).status_code == 401


async def test_titles_count_up_per_user(client):
    ta = await _signup(client, "u_jun", "01093000060", "jun6")
    await _signup(client, "u_hana", "01093000061", "hana6")
    first = (await _send(client, "jun6")).json()
    assert first["title"] == "Co-Show-1"
    assert (await _send(client, "hana6")).json()["title"] == "Co-Show-1"  # 사람마다 따로 센다
    second = (await _send(client, "jun6")).json()
    assert second["title"] == "Co-Show-2"
    # 앞 번호를 지워도 다음은 3
    await client.delete(f"/me/coshow-characters/{first['id']}", headers=_auth(ta))
    assert (await _send(client, "jun6")).json()["title"] == "Co-Show-3"
    mine = (await client.get("/me/coshow-characters", headers=_auth(ta))).json()["characters"]
    assert [c["title"] for c in mine] == ["Co-Show-3", "Co-Show-2"]


async def test_preview_grid_for_crisp_drawing(client):
    from io import BytesIO

    from PIL import Image

    img = Image.new("RGBA", (4, 4), (0, 0, 0, 0))
    img.putpixel((1, 1), (255, 0, 0, 255))
    img.putpixel((2, 1), (255, 0, 0, 255))
    img.putpixel((3, 3), (0, 0, 255, 255))
    buf = BytesIO()
    img.save(buf, "PNG")
    png = base64.b64encode(buf.getvalue()).decode()

    ta = await _signup(client, "u_jun", "01093000070", "jun7")
    assert (await _send(client, "jun7", preview=png)).status_code == 200
    [got] = (await client.get("/me/coshow-characters", headers=_auth(ta))).json()["characters"]
    grid = got["preview_grid"]
    assert grid["size"] == 4
    assert grid["palette"] == ["#ff0000", "#0000ff"]
    cells = base64.b64decode(grid["indices"])
    assert len(cells) == 16 and cells[5] == 1 and cells[6] == 1 and cells[15] == 2 and cells[0] == 0
