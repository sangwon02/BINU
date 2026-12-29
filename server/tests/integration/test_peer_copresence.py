"""peer 축 copresence 엔드포인트 (`/peers/{peer_user_id}/copresence`).

## 왜 생겼나

P2-CD 에서 1:1 서버 방을 없애며 방 축 `/conversations/{id}/copresence` 를 410 으로
막았는데 **대체 경로를 만들지 않았다.** 서버의 강제 로직 (`is_copresence_required`
가 K_author 발급을 막는다) 은 살아 있었지만 켜는 문이 없어, 비밀 1:1 의 "내 메시지
잠금" 을 아무도 켤 수 없었다 (2026-08-06 실기기 · PUT 410 → 앱이 토글을 되돌림).

410 응답의 detail 이 "scoped to peer, not room" 이라고 스스로 밝히고 있었다.
"""

from tests.integration.test_group_conversations import (
    _auth,
    _register_and_login,
)


async def _befriend(client, a_user: str, a_tok: str, b_user: str, b_tok: str) -> None:
    """양방향 follow 를 만든다 (요청 → 수락). 친구여야 peer 축 PUT 이 열린다."""
    req = await client.post(
        "/friends/requests", json={"target_username": b_user}, headers=_auth(a_tok)
    )
    assert req.status_code in (200, 201), req.text
    request_id = req.json()["request_id"]
    acc = await client.post(f"/friends/requests/{request_id}/accept", headers=_auth(b_tok))
    assert acc.status_code in (200, 201), acc.text


async def test_peer_copresence_defaults_false(client):
    """관계 row 가 없으면 기본은 '요구 안 함' — 게이트 없음이 기본 정책."""
    tok = await _register_and_login(client, "cop_a", "01091000001")
    await _register_and_login(client, "cop_b", "01091000002")

    resp = await client.get("/peers/cop_b/copresence", headers=_auth(tok))
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"peer_user_id": "cop_b", "copresence_required": False}


async def test_peer_copresence_put_then_get_roundtrip(client):
    """켠 값이 실제로 남는다 — 이게 안 되면 '켠 줄 알았는데 안 켜진' 상태가 된다."""
    a_tok = await _register_and_login(client, "cop_c", "01091000003")
    b_tok = await _register_and_login(client, "cop_d", "01091000004")
    await _befriend(client, "cop_c", a_tok, "cop_d", b_tok)

    put = await client.put(
        "/peers/cop_d/copresence", json={"required": True}, headers=_auth(a_tok)
    )
    assert put.status_code == 200, put.text
    assert put.json()["copresence_required"] is True

    got = await client.get("/peers/cop_d/copresence", headers=_auth(a_tok))
    assert got.json()["copresence_required"] is True

    off = await client.put(
        "/peers/cop_d/copresence", json={"required": False}, headers=_auth(a_tok)
    )
    assert off.status_code == 200, off.text
    got2 = await client.get("/peers/cop_d/copresence", headers=_auth(a_tok))
    assert got2.json()["copresence_required"] is False


async def test_peer_copresence_is_directional(client):
    """관계는 방향성을 갖는다 — 내가 켠 것이 상대의 설정까지 바꾸면 안 된다."""
    a_tok = await _register_and_login(client, "cop_e", "01091000005")
    b_tok = await _register_and_login(client, "cop_f", "01091000006")
    await _befriend(client, "cop_e", a_tok, "cop_f", b_tok)

    await client.put(
        "/peers/cop_f/copresence", json={"required": True}, headers=_auth(a_tok)
    )

    mine = await client.get("/peers/cop_f/copresence", headers=_auth(a_tok))
    theirs = await client.get("/peers/cop_e/copresence", headers=_auth(b_tok))
    assert mine.json()["copresence_required"] is True
    assert theirs.json()["copresence_required"] is False


async def test_peer_copresence_put_requires_friendship(client):
    """친구가 아니면 403 — 아니면 임의 이름으로 관계 row 를 무한 생성할 수 있다."""
    a_tok = await _register_and_login(client, "cop_g", "01091000007")
    await _register_and_login(client, "cop_h", "01091000008")

    resp = await client.put(
        "/peers/cop_h/copresence", json={"required": True}, headers=_auth(a_tok)
    )
    assert resp.status_code == 403, resp.text


async def test_peer_copresence_put_one_way_or_blocked_is_403(client):
    """2026-10-27 — 한 방향 추가로는 열리지 않는다(친구 = 서로 추가). 차단하면 친구여도 닫힌다."""
    a_tok = await _register_and_login(client, "cop_k", "01091000011")
    b_tok = await _register_and_login(client, "cop_l", "01091000012")
    req = await client.post(
        "/friends/requests", json={"target_username": "cop_l"}, headers=_auth(a_tok)
    )
    assert req.status_code == 200, req.text
    resp = await client.put(
        "/peers/cop_l/copresence", json={"required": True}, headers=_auth(a_tok)
    )
    assert resp.status_code == 403, resp.text

    acc = await client.post(
        f"/friends/requests/{req.json()['request_id']}/accept", headers=_auth(b_tok)
    )
    assert acc.status_code == 200, acc.text
    blk = await client.post("/blocks", json={"target_username": "cop_k"}, headers=_auth(b_tok))
    assert blk.status_code == 200, blk.text
    resp = await client.put(
        "/peers/cop_l/copresence", json={"required": True}, headers=_auth(a_tok)
    )
    assert resp.status_code == 403, resp.text


async def test_peer_copresence_put_rejects_self(client):
    a_tok = await _register_and_login(client, "cop_i", "01091000009")
    resp = await client.put(
        "/peers/cop_i/copresence", json={"required": True}, headers=_auth(a_tok)
    )
    assert resp.status_code == 400, resp.text


async def test_room_axis_copresence_still_gone(client):
    """방 축은 계속 410 — 구클라가 조용히 실패하지 않게 한다."""
    tok = await _register_and_login(client, "cop_j", "01091000010")
    got = await client.get("/conversations/g_deadbeef/copresence", headers=_auth(tok))
    assert got.status_code == 410, got.text
