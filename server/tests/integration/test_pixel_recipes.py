"""내 아바타 조합 (2026-11-11) — `PUT /me/pixel-recipe` · `POST /pixel-recipes/query`.

  - 올리면 version 1, 같은 조합을 다시 올리면 그대로, 바뀌면 +1
  - 모르는 칸도 그대로 보관한다(읽는 앱이 칸마다 고친다)
  - 8 KiB 넘는 조합은 413, 조합이 객체가 아니면 422, 한 번에 100명 넘게 물으면 422
  - 올린 적 없는 사람은 목록에서 빠진다
  - 어느 쪽으로든 차단한 사이면 목록에서 빠진다
  - 로그인 없이 부르면 401
"""

from tests.integration.test_group_conversations import _register_and_login

RECIPE = {
    "skin": 1,
    "hair": "bob",
    "hairC": 2,
    "eye": "round",
    "iris": 0,
    "outfit": "hoodie",
    "cloth": 3,
    "tile": 1,
    "blush": 1,
}


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def _pair(client, base: int) -> tuple[str, str]:
    ta = await _register_and_login(client, "u_jun", f"0109200{base:04d}")
    tb = await _register_and_login(client, "u_hana", f"0109200{base + 1:04d}")
    return ta, tb


async def _put(client, token: str, recipe):
    return await client.put("/me/pixel-recipe", json={"recipe": recipe}, headers=_auth(token))


async def _query(client, token: str, usernames: list[str]):
    return await client.post(
        "/pixel-recipes/query", json={"usernames": usernames}, headers=_auth(token)
    )


async def test_put_then_peer_reads_recipe(client):
    ta, tb = await _pair(client, base=10)
    resp = await _put(client, ta, RECIPE)
    assert resp.status_code == 200, resp.text
    assert resp.json()["username"] == "u_jun"
    assert resp.json()["version"] == 1

    resp = await _query(client, tb, ["u_jun"])
    assert resp.status_code == 200, resp.text
    [row] = resp.json()["recipes"]
    assert row["username"] == "u_jun"
    assert row["recipe"] == RECIPE
    assert row["version"] == 1
    assert row["updated_at"]


async def test_same_recipe_keeps_version_and_change_bumps_it(client):
    ta, _ = await _pair(client, base=20)
    assert (await _put(client, ta, RECIPE)).json()["version"] == 1
    assert (await _put(client, ta, dict(reversed(list(RECIPE.items()))))).json()["version"] == 1
    changed = {**RECIPE, "hairC": 5}
    assert (await _put(client, ta, changed)).json()["version"] == 2
    [row] = (await _query(client, ta, ["u_jun"])).json()["recipes"]
    assert row["recipe"] == changed
    assert row["version"] == 2


async def test_unknown_fields_are_kept(client):
    ta, tb = await _pair(client, base=30)
    recipe = {**RECIPE, "hat": "cap"}
    assert (await _put(client, ta, recipe)).status_code == 200
    [row] = (await _query(client, tb, ["u_jun"])).json()["recipes"]
    assert row["recipe"]["hat"] == "cap"


async def test_missing_recipe_is_left_out(client):
    ta, tb = await _pair(client, base=40)
    assert (await _put(client, ta, RECIPE)).status_code == 200
    resp = await _query(client, ta, ["u_hana", "u_jun", "u_nobody", "u_jun"])
    assert resp.status_code == 200
    assert [r["username"] for r in resp.json()["recipes"]] == ["u_jun"]
    assert (await _query(client, tb, [])).json() == {"recipes": []}


async def test_block_either_way_hides_recipe(client):
    ta, tb = await _pair(client, base=50)
    assert (await _put(client, ta, RECIPE)).status_code == 200
    assert (await _put(client, tb, RECIPE)).status_code == 200

    resp = await client.post("/blocks", json={"target_username": "u_hana"}, headers=_auth(ta))
    assert resp.status_code == 200, resp.text
    # 막힌 쪽도, 막은 쪽도 상대 조합을 받지 못한다.
    assert (await _query(client, tb, ["u_jun"])).json() == {"recipes": []}
    assert (await _query(client, ta, ["u_hana"])).json() == {"recipes": []}
    # 자기 조합은 그대로 읽힌다.
    assert len((await _query(client, ta, ["u_jun"])).json()["recipes"]) == 1


async def test_limits(client):
    ta, _ = await _pair(client, base=60)
    too_big = {**RECIPE, "pad": "x" * 9000}
    assert (await _put(client, ta, too_big)).status_code == 413
    assert (await _put(client, ta, ["not", "object"])).status_code == 422
    assert (await _query(client, ta, [f"u{i}" for i in range(101)])).status_code == 422
    assert (await _query(client, ta, [f"u{i}" for i in range(100)])).status_code == 200


async def test_requires_login(client):
    assert (await client.put("/me/pixel-recipe", json={"recipe": RECIPE})).status_code == 401
    assert (await client.post("/pixel-recipes/query", json={"usernames": []})).status_code == 401
