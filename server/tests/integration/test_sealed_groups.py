"""봉인 GroupState 라우터 통합 테스트 (P2-B · 2026-08-03).

`POST /groups/create` · `PUT /groups/{gid}/state` · `GET /groups/{gid}/state`.
Ed25519 keypair 로 · 실제 · signature 왕복 · 검증.
"""

from __future__ import annotations

import base64

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from binu_server.db import models


def _make_keypair() -> tuple[Ed25519PrivateKey, bytes]:
    """Ed25519 priv/pub 생성. pub 은 raw 32B."""
    priv = Ed25519PrivateKey.generate()
    pub_bytes = priv.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    return priv, pub_bytes


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


async def _register(client, username: str, phone: str) -> str:
    """SMS 인증 → 회원가입. Bearer 토큰 반환 (가입 응답에 토큰이 실려 온다)."""
    req = await client.post("/auth/sms/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    code = req.json()["dev_code"]
    ver = await client.post("/auth/sms/verify", json={"phone": phone, "code": code})
    assert ver.status_code == 200
    reg = await client.post(
        "/register",
        json={"username": username, "password": "pw", "phone": phone},
    )
    assert reg.status_code == 200, reg.text
    body = reg.json()
    assert body["status"] == "CREATED", body
    # /login 은 이제 티켓만 주는 2단계라, 방금 SMS 를 끝낸 가입 응답의 토큰을 그대로 쓴다.
    return body["access_token"]


async def _befriend(client, a: str, b: str) -> None:
    """서로 추가한 친구로 만든다 — 단톡 직접 초대는 친구만 된다 (2026-10-27)."""
    async with client.session_factory() as s:
        s.add_all(
            [
                models.Follow(follower_username=a, followee_username=b),
                models.Follow(follower_username=b, followee_username=a),
            ]
        )
        await s.commit()


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _room(client, token: str, gid: str) -> None:
    """`gid` 방을 만든다 — 호출자가 방장이 된다.

    앱 순서 그대로다: `POST /conversations/group` 으로 방을 만든 뒤 `POST /groups/create`
    로 봉인 state 를 등록한다. 서버는 **그 방의 방장**에게서만 등록을 받는다 (2026-11-14).
    """
    resp = await client.post(
        "/conversations/group",
        json={"id": gid, "title": "grp", "member_usernames": []},
        headers=_headers(token),
    )
    assert resp.status_code == 200, resp.text


@pytest.mark.asyncio
async def test_create_group_ok(client):
    """정상 keypair 로 create 성공 · 응답 필드 왕복 · GET 재조회."""
    token = await _register(client, "alice", "01000005001")
    await _room(client, token, "g_01dedededededededededededededededededededededededededededededede")
    priv, pub = _make_keypair()
    blob = b'{"version":1,"members":["alice"],"name":"grp","owner_id":"alice"}'
    sig = priv.sign(blob)

    resp = await client.post(
        "/groups/create",
        json={
            "id": "g_01dedededededededededededededededededededededededededededededede",
            "room_type": "group",
            "pinned_owner_pub_key_base64": _b64(pub),
            "encrypted_state_blob_base64": _b64(blob),
            "state_signature_base64": _b64(sig),
        },
        headers=_headers(token),
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["id"] == "g_01dedededededededededededededededededededededededededededededede"
    assert body["room_type"] == "group"
    assert body["encrypted_state_blob_base64"] == _b64(blob)

    # GET 은 · bearer · 만으로 · 조회 가능 (blob 자체 봉인).
    got = await client.get("/groups/g_01dedededededededededededededededededededededededededededededede/state", headers=_headers(token))
    assert got.status_code == 200
    assert got.json()["encrypted_state_blob_base64"] == _b64(blob)


@pytest.mark.asyncio
async def test_create_group_bad_signature_400(client):
    """signature 가 · blob 을 · 서명하지 않았으면 · 400."""
    token = await _register(client, "alice", "01000005011")
    await _room(client, token, "g_02dedededededededededededededededededededededededededededededede")
    priv, pub = _make_keypair()
    blob = b"real"
    sig = priv.sign(b"fake")  # 잘못된 대상을 서명

    resp = await client.post(
        "/groups/create",
        json={
            "id": "g_02dedededededededededededededededededededededededededededededede",
            "room_type": "group",
            "pinned_owner_pub_key_base64": _b64(pub),
            "encrypted_state_blob_base64": _b64(blob),
            "state_signature_base64": _b64(sig),
        },
        headers=_headers(token),
    )
    assert resp.status_code == 400
    assert "verify failed" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_create_group_bad_pub_len_400(client):
    """pub 이 · 32B 가 · 아니면 · 400."""
    token = await _register(client, "alice", "01000005021")
    await _room(client, token, "g_03dedededededededededededededededededededededededededededededede")
    priv, _ = _make_keypair()
    blob = b"data"
    sig = priv.sign(blob)

    resp = await client.post(
        "/groups/create",
        json={
            "id": "g_03dedededededededededededededededededededededededededededededede",
            "room_type": "group",
            "pinned_owner_pub_key_base64": _b64(b"short"),
            "encrypted_state_blob_base64": _b64(blob),
            "state_signature_base64": _b64(sig),
        },
        headers=_headers(token),
    )
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_update_group_state_ok(client):
    """create · update · GET · 새 blob 반영."""
    token = await _register(client, "alice", "01000005031")
    await _room(client, token, "g_04dedededededededededededededededededededededededededededededede")
    priv, pub = _make_keypair()
    blob1 = b"first"
    sig1 = priv.sign(blob1)

    create = await client.post(
        "/groups/create",
        json={
            "id": "g_04dedededededededededededededededededededededededededededededede",
            "room_type": "group",
            "pinned_owner_pub_key_base64": _b64(pub),
            "encrypted_state_blob_base64": _b64(blob1),
            "state_signature_base64": _b64(sig1),
        },
        headers=_headers(token),
    )
    assert create.status_code == 201, create.text

    blob2 = b"second_much_longer"
    sig2 = priv.sign(blob2)
    update = await client.put(
        "/groups/g_04dedededededededededededededededededededededededededededededede/state",
        json={
            "encrypted_state_blob_base64": _b64(blob2),
            "state_signature_base64": _b64(sig2),
        },
        headers=_headers(token),
    )
    assert update.status_code == 200, update.text
    assert update.json()["encrypted_state_blob_base64"] == _b64(blob2)


@pytest.mark.asyncio
async def test_update_group_state_wrong_key_400(client):
    """다른 · priv 로 · 서명한 · update 는 · 400 (pinned pub · verify · 실패)."""
    token = await _register(client, "alice", "01000005041")
    await _room(client, token, "g_05dedededededededededededededededededededededededededededededede")
    priv1, pub = _make_keypair()
    blob1 = b"first"
    sig1 = priv1.sign(blob1)
    create = await client.post(
        "/groups/create",
        json={
            "id": "g_05dedededededededededededededededededededededededededededededede",
            "room_type": "group",
            "pinned_owner_pub_key_base64": _b64(pub),
            "encrypted_state_blob_base64": _b64(blob1),
            "state_signature_base64": _b64(sig1),
        },
        headers=_headers(token),
    )
    assert create.status_code == 201

    # 다른 priv 로 · 서명 · update.
    priv2, _ = _make_keypair()
    blob2 = b"hacker"
    sig2 = priv2.sign(blob2)
    update = await client.put(
        "/groups/g_05dedededededededededededededededededededededededededededededede/state",
        json={
            "encrypted_state_blob_base64": _b64(blob2),
            "state_signature_base64": _b64(sig2),
        },
        headers=_headers(token),
    )
    assert update.status_code == 400


@pytest.mark.asyncio
async def test_get_group_state_unknown_404(client):
    token = await _register(client, "alice", "01000005051")
    resp = await client.get(
        "/groups/g_06dedededededededededededededededededededededededededededededede/state", headers=_headers(token)
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_create_group_duplicate_409(client):
    token = await _register(client, "alice", "01000005061")
    await _room(client, token, "g_07dedededededededededededededededededededededededededededededede")
    priv, pub = _make_keypair()
    blob = b"data"
    sig = priv.sign(blob)
    body = {
        "id": "g_07dedededededededededededededededededededededededededededededede",
        "room_type": "group",
        "pinned_owner_pub_key_base64": _b64(pub),
        "encrypted_state_blob_base64": _b64(blob),
        "state_signature_base64": _b64(sig),
    }
    first = await client.post("/groups/create", json=body, headers=_headers(token))
    assert first.status_code == 201
    second = await client.post("/groups/create", json=body, headers=_headers(token))
    assert second.status_code == 409


@pytest.mark.asyncio
async def test_create_group_requires_auth(client):
    resp = await client.post(
        "/groups/create",
        json={
            "id": "g_08dedededededededededededededededededededededededededededededede",
            "room_type": "group",
            "pinned_owner_pub_key_base64": _b64(b"\x00" * 32),
            "encrypted_state_blob_base64": _b64(b"x"),
            "state_signature_base64": _b64(b"\x00" * 64),
        },
    )
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_create_group_secret_room_type(client):
    """비밀 그룹도 · 같은 · 라우터 · sg_ prefix · id · 로 · 생성 가능."""
    token = await _register(client, "alice", "01000005071")
    await _room(client, token, "sg_" + "09" + "de" * 31)
    priv, pub = _make_keypair()
    blob = b'{"version":1,"members":["alice"],"name":"secret","owner_id":"alice"}'
    sig = priv.sign(blob)
    resp = await client.post(
        "/groups/create",
        json={
            "id": "sg_" + "09" + "de" * 31,
            "room_type": "secret_group",
            "pinned_owner_pub_key_base64": _b64(pub),
            "encrypted_state_blob_base64": _b64(blob),
            "state_signature_base64": _b64(sig),
        },
        headers=_headers(token),
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["room_type"] == "secret_group"


# ---------------------------------------------------------------------------
# 그룹 폭파 · DELETE /groups/{gid} (2026-08-06)
#
# 서버는 방장이 누구인지 모른다 — owner_id 는 봉인 blob 안에만 있다. 그래서 인가는
# create 시 pin 한 pub 로 검증하는 **서명 하나**로만 한다. bearer 만으로 막으면
# 아무 멤버나 남의 방을 없앨 수 있다.
# ---------------------------------------------------------------------------

_BLAST_GID = "sg_01aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"


def _blast_message(group_id: str) -> bytes:
    """서버 `services.groups.group_blast_signed_message` 와 바이트가 같아야 한다."""
    return b"binu/group-blast/v1:" + group_id.encode("utf-8")


async def _seed_group(
    client, token: str, gid: str, *, room_exists: bool = False
) -> Ed25519PrivateKey:
    """폭파 테스트용 그룹 하나 생성 후 owner priv 반환.

    방이 이미 있으면(`room_exists`) 봉인 state 만 등록한다.
    """
    if not room_exists:
        await _room(client, token, gid)
    priv, pub = _make_keypair()
    blob = b'{"version":1,"members":["alice"],"owner_id":"alice"}'
    resp = await client.post(
        "/groups/create",
        json={
            "id": gid,
            "room_type": "secret_group",
            "pinned_owner_pub_key_base64": _b64(pub),
            "encrypted_state_blob_base64": _b64(blob),
            "state_signature_base64": _b64(priv.sign(blob)),
        },
        headers=_headers(token),
    )
    assert resp.status_code == 201, resp.text
    return priv


@pytest.mark.asyncio
async def test_blast_group_removes_it(client):
    """방장 서명이 맞으면 group row 가 사라진다 — 목록에서도 없어야 한다."""
    token = await _register(client, "alice", "01000006001")
    priv = await _seed_group(client, token, _BLAST_GID)

    resp = await client.request(
        "DELETE",
        f"/groups/{_BLAST_GID}",
        json={"signature_base64": _b64(priv.sign(_blast_message(_BLAST_GID)))},
        headers=_headers(token),
    )
    assert resp.status_code == 200, resp.text

    gone = await client.get(f"/groups/{_BLAST_GID}/state", headers=_headers(token))
    assert gone.status_code == 404


@pytest.mark.asyncio
async def test_blast_group_also_removes_the_conversation_room(client):
    """폭파는 **대화 목록에서도** 방을 없애야 한다.

    ⚠️ 회귀 (2026-08-16 감사): `delete_group` 이 `groups` 한 줄만 지웠다. 대화
    목록은 `rooms`/`room_members` 에서 나오므로, 폭파 직후 앱이
    `invalidateQueries(['conversations'])` 를 돌리면 **방금 없앤 방이 목록에 그대로
    되살아났다.** 열어 보면 텅 빈 방이고, 모든 멤버 화면에서 영구히 남았다.

    실제 비밀 그룹은 방 두 개를 함께 만든다 — `POST /conversations/group`(rooms)
    와 `POST /groups/create`(봉인 state). 기존 폭파 테스트는 후자만 만들어서 이
    결함을 볼 수 없었다.
    """
    token = await _register(client, "alice", "01000006010")
    peer = await _register(client, "bobby", "01000006011")
    await _befriend(client, "alice", "bobby")
    gid = _BLAST_GID.replace("01aa", "01cc")

    room = await client.post(
        "/conversations/group",
        json={"id": gid, "title": "폭파대상", "member_usernames": ["bobby"]},
        headers=_headers(token),
    )
    assert room.status_code == 200, room.text
    priv = await _seed_group(client, token, gid, room_exists=True)

    listed = await client.get("/conversations", headers=_headers(token))
    assert any(c["conversation_id"] == gid for c in listed.json())

    resp = await client.request(
        "DELETE",
        f"/groups/{gid}",
        json={"signature_base64": _b64(priv.sign(_blast_message(gid)))},
        headers=_headers(token),
    )
    assert resp.status_code == 200, resp.text

    # 봉인 state 도, 대화 목록도 사라져야 한다 — 방장 쪽과 남은 멤버 쪽 모두.
    assert (await client.get(f"/groups/{gid}/state", headers=_headers(token))).status_code == 404
    after_owner = await client.get("/conversations", headers=_headers(token))
    assert all(c["conversation_id"] != gid for c in after_owner.json())
    after_peer = await client.get("/conversations", headers=_headers(peer))
    assert all(c["conversation_id"] != gid for c in after_peer.json())


@pytest.mark.asyncio
async def test_blast_group_rejects_wrong_signature(client):
    """남의 키로 만든 서명은 400 — 아무 멤버나 남의 방을 없앨 수 없다."""
    token = await _register(client, "alice", "01000006002")
    gid = _BLAST_GID.replace("01aa", "01bb")
    await _seed_group(client, token, gid)

    attacker, _ = _make_keypair()
    resp = await client.request(
        "DELETE",
        f"/groups/{gid}",
        json={"signature_base64": _b64(attacker.sign(_blast_message(gid)))},
        headers=_headers(token),
    )
    assert resp.status_code == 400, resp.text

    # 방은 그대로 살아 있어야 한다.
    alive = await client.get(f"/groups/{gid}/state", headers=_headers(token))
    assert alive.status_code == 200


@pytest.mark.asyncio
async def test_blast_group_rejects_state_signature_reuse(client):
    """state 갱신 서명을 폭파에 재사용할 수 없다 (도메인 분리).

    서명 대상에 액션 이름을 넣은 이유가 이것이다 — 넣지 않으면 방장이 만든 다른
    서명 하나만 새어도 방이 날아간다.
    """
    token = await _register(client, "alice", "01000006003")
    gid = _BLAST_GID.replace("01aa", "01cc")
    priv = await _seed_group(client, token, gid)

    blob = b'{"version":1,"members":["alice"],"owner_id":"alice"}'
    resp = await client.request(
        "DELETE",
        f"/groups/{gid}",
        json={"signature_base64": _b64(priv.sign(blob))},
        headers=_headers(token),
    )
    assert resp.status_code == 400, resp.text


@pytest.mark.asyncio
async def test_blast_group_is_idempotent(client):
    """없는 그룹을 폭파해도 200 — 재시도가 실패로 보이면 안 되고, 404 로 '있었는지'
    를 알려 주는 것 자체가 폭파의 목적에 어긋난다."""
    token = await _register(client, "alice", "01000006004")
    gid = _BLAST_GID.replace("01aa", "01dd")
    priv, _ = _make_keypair()

    resp = await client.request(
        "DELETE",
        f"/groups/{gid}",
        json={"signature_base64": _b64(priv.sign(_blast_message(gid)))},
        headers=_headers(token),
    )
    assert resp.status_code == 200, resp.text


async def _seed_room_without_sealed_state(
    client, owner_token: str, gid: str, member: str, *, owner: str = "alice"
) -> None:
    """봉인 state 없이 대화 방(rooms)만 있는 그룹 — 앱의 그룹 생성에서
    `POST /groups/create` 만 실패한 경우와 같은 모양."""
    await _befriend(client, owner, member)
    room = await client.post(
        "/conversations/group",
        json={"id": gid, "title": "봉인없음", "member_usernames": [member]},
        headers=_headers(owner_token),
    )
    assert room.status_code == 200, room.text
    assert (
        await client.get(f"/groups/{gid}/state", headers=_headers(owner_token))
    ).status_code == 404


def _listed(resp, gid: str) -> bool:
    return any(c["conversation_id"] == gid for c in resp.json())


@pytest.mark.asyncio
async def test_blast_room_without_sealed_state_by_owner_removes_room(client):
    """봉인 state 가 없는 방도 방장이 폭파하면 모두의 목록에서 사라진다.

    ⚠️ 회귀 (2026-10-14): 봉인 state 가 없으면 서버가 조용히 성공만 돌려주고
    `rooms` 를 남겨, 방장이 폭파해도 방이 모두의 목록에 되살아났다.
    """
    owner = await _register(client, "alice", "01000006020")
    peer = await _register(client, "bobby", "01000006021")
    gid = _BLAST_GID.replace("01aa", "01ee")
    await _seed_room_without_sealed_state(client, owner, gid, "bobby")

    resp = await client.request("DELETE", f"/groups/{gid}", json={}, headers=_headers(owner))
    assert resp.status_code == 200, resp.text

    assert not _listed(await client.get("/conversations", headers=_headers(owner)), gid)
    assert not _listed(await client.get("/conversations", headers=_headers(peer)), gid)


@pytest.mark.asyncio
async def test_blast_room_without_sealed_state_rejects_non_owner(client):
    """방장이 아닌 멤버는 봉인 state 가 없는 방도 폭파할 수 없다."""
    owner = await _register(client, "alice", "01000006022")
    peer = await _register(client, "bobby", "01000006023")
    gid = _BLAST_GID.replace("01aa", "01ef")
    await _seed_room_without_sealed_state(client, owner, gid, "bobby")

    resp = await client.request("DELETE", f"/groups/{gid}", json={}, headers=_headers(peer))
    assert resp.status_code == 403, resp.text

    assert _listed(await client.get("/conversations", headers=_headers(owner)), gid)


@pytest.mark.asyncio
async def test_blast_room_without_sealed_state_ignores_non_member(client):
    """멤버가 아니면 아무것도 지우지 않고 조용히 성공한다 — 방이 있는지 알려 주지 않는다."""
    owner = await _register(client, "alice", "01000006024")
    await _register(client, "bobby", "01000006025")
    outsider = await _register(client, "carol", "01000006026")
    gid = _BLAST_GID.replace("01aa", "01f0")
    await _seed_room_without_sealed_state(client, owner, gid, "bobby")

    resp = await client.request("DELETE", f"/groups/{gid}", json={}, headers=_headers(outsider))
    assert resp.status_code == 200, resp.text

    assert _listed(await client.get("/conversations", headers=_headers(owner)), gid)


# ---------------------------------------------------------------------------
# 봉인 state 등록은 방장만 (2026-11-14 보안 점검)
#
# 예전에는 호출자를 보지 않았다 — 봉인 state 가 아직 없는 방 id 를 아는 누구나 자기 키를
# "방장 키" 로 먼저 등록하고, 그 서명으로 방을 전원에게서 지울 수 있었다.
# ---------------------------------------------------------------------------


def _state_body(gid: str, priv: Ed25519PrivateKey, pub: bytes) -> dict:
    blob = b'{"version":1}'
    return {
        "id": gid,
        "room_type": "group",
        "pinned_owner_pub_key_base64": _b64(pub),
        "encrypted_state_blob_base64": _b64(blob),
        "state_signature_base64": _b64(priv.sign(blob)),
    }


@pytest.mark.asyncio
async def test_member_cannot_pin_their_key_and_blast_the_room(client):
    owner = await _register(client, "alice", "01000007001")
    member = await _register(client, "bobby", "01000007002")
    gid = _BLAST_GID.replace("01aa", "02aa")
    # 방은 있는데 봉인 state 가 아직 없다 — 생성 직후의 틈, 또는 두 번째 호출이 실패한 방.
    await _seed_room_without_sealed_state(client, owner, gid, "bobby")

    priv, pub = _make_keypair()
    hijack = await client.post(
        "/groups/create", json=_state_body(gid, priv, pub), headers=_headers(member)
    )
    assert hijack.status_code == 403, hijack.text

    blast = await client.request(
        "DELETE",
        f"/groups/{gid}",
        json={"signature_base64": _b64(priv.sign(_blast_message(gid)))},
        headers=_headers(member),
    )
    assert blast.status_code == 403, blast.text
    assert _listed(await client.get("/conversations", headers=_headers(owner)), gid)

    # 진짜 방장은 여전히 등록할 수 있다(선점당하지 않았다).
    owner_priv, owner_pub = _make_keypair()
    ok = await client.post(
        "/groups/create", json=_state_body(gid, owner_priv, owner_pub), headers=_headers(owner)
    )
    assert ok.status_code == 201, ok.text


@pytest.mark.asyncio
async def test_outsider_and_roomless_id_get_the_same_403(client):
    owner = await _register(client, "alice", "01000007003")
    await _register(client, "bobby", "01000007004")
    outsider = await _register(client, "carol", "01000007005")
    gid = _BLAST_GID.replace("01aa", "02ab")
    await _seed_room_without_sealed_state(client, owner, gid, "bobby")
    priv, pub = _make_keypair()

    not_member = await client.post(
        "/groups/create", json=_state_body(gid, priv, pub), headers=_headers(outsider)
    )
    no_room = await client.post(
        "/groups/create",
        json=_state_body(_BLAST_GID.replace("01aa", "02ac"), priv, pub),
        headers=_headers(outsider),
    )
    assert not_member.status_code == no_room.status_code == 403
    # 방이 있는지 알려 주지 않는다 — 두 응답이 같다.
    assert not_member.json() == no_room.json()
