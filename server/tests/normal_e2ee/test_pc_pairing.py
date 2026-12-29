"""PC 비누 · QR 연결 → 승인 → 토큰 → 연결 관리."""

import base64
from datetime import timedelta

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from sqlalchemy import update

from binu_server.api.routers import pc as pc_router
from binu_server.db.models import User
from binu_server.db.normal_devices import PcPairing
from binu_server.helpers import now_utc
from binu_server.security.pc_tokens import certificate_bytes


def _b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode()


@pytest.fixture(autouse=True)
def _pc_enabled(monkeypatch):
    monkeypatch.setenv("BINU_PC_ENABLED", "1")
    pc_router._starts.clear()


async def _phone(client, register_user, name, phone):
    """가입 · 신원 키 등록 · 신형 휴대폰 등록까지 마친 계정."""
    token = await register_user(client, name, "pw", phone)
    priv = Ed25519PrivateKey.generate()
    identity = _b64(priv.public_key().public_bytes_raw())
    h = {"Authorization": f"Bearer {token}"}
    r = await client.post(
        "/identity/register", json={"user_id": name, "identity_pub_base64": identity}, headers=h
    )
    assert r.status_code == 201
    r = await client.put(
        "/v2/normal/devices/phone", json={"identity_pub_base64": identity}, headers=h
    )
    assert r.status_code == 200, r.text
    return h, priv


async def _start(client, label="회사 PC"):
    pc_identity = Ed25519PrivateKey.generate()
    r = await client.post(
        "/pc/pairings",
        json={
            "pc_identity_pub_base64": _b64(pc_identity.public_key().public_bytes_raw()),
            "pc_pairing_pub_base64": _b64(b"e" * 32),
            "label": label,
        },
    )
    assert r.status_code == 201, r.text
    return r.json(), pc_identity


async def _approve(client, h, priv, user, started):
    info = (await client.get(f"/pc/pairings/{started['pairing_id']}", headers=h)).json()
    cert = priv.sign(
        certificate_bytes(
            user, info["pairing_id"], info["pc_identity_pub_base64"], info["link_expires_ms"]
        )
    )
    return await client.post(
        f"/pc/pairings/{started['pairing_id']}/approve",
        json={
            "phone_pairing_pub_base64": _b64(b"p" * 32),
            "approval_capsule": "CAPSULE",
            "device_certificate": _b64(cert),
        },
        headers=h,
    )


async def _claim(client, started):
    return await client.post(
        f"/pc/pairings/{started['pairing_id']}/claim",
        json={"claim_secret": started["claim_secret"]},
    )


async def _link(client, h, priv, user="alice"):
    started, pc_identity = await _start(client)
    assert (await _approve(client, h, priv, user, started)).status_code == 200
    claimed = await _claim(client, started)
    assert claimed.status_code == 200, claimed.text
    return claimed.json(), pc_identity


async def test_full_pairing_flow_and_pc_token_scope(client, register_user):
    h, priv = await _phone(client, register_user, "alice", "01011112222")
    started, _ = await _start(client)

    pending = await _claim(client, started)
    assert pending.status_code == 202
    assert (await _approve(client, h, priv, "alice", started)).status_code == 200
    claimed = await _claim(client, started)
    body = claimed.json()
    assert body["user_id"] == "alice"
    assert body["approval_capsule"] == "CAPSULE"
    assert body["phone_pairing_pub_base64"] == _b64(b"p" * 32)
    assert (await _claim(client, started)).status_code == 409  # 토큰은 한 번만

    # 연결해도 휴대폰 로그인은 그대로다
    assert (await client.get("/me", headers=h)).status_code == 200

    pc_h = {"Authorization": f"Bearer {body['pc_token']}"}
    listed = (await client.get("/v2/normal/users/alice/devices", headers=pc_h)).json()
    assert [d["device_id"] for d in listed["devices"]] == ["phone", body["device_id"]]
    links = (await client.get("/pc/links", headers=h)).json()["links"]
    assert [link["label"] for link in links] == ["회사 PC"]

    # PC 토큰은 기존 API 를 못 쓴다 — 친구 · 차단 · 이름 · 사진(test_pc_friends.py)과
    # 일반 단톡 목록(test_device_mailbox.py)만 예외
    for path in (
        "/me",
        "/identity/alice",
        "/prekeys/alice",
        "/pc/links",
    ):
        assert (await client.get(path, headers=pc_h)).status_code == 401, path
    assert (await client.get("/conversations", headers=pc_h)).status_code == 200


async def test_pc_uploads_own_keys_and_others_fetch_bundle(client, register_user):
    h, priv = await _phone(client, register_user, "alice", "01011112222")
    claimed, pc_identity = await _link(client, h, priv)
    pc_h = {"Authorization": f"Bearer {claimed['pc_token']}"}
    spk = b"k" * 32
    upload = {
        "signed_prekey_key_id": 1,
        "signed_prekey_pub_base64": _b64(spk),
        "signed_prekey_signature_base64": _b64(pc_identity.sign(bytes([0x05]) + spk)),
        "signed_prekey_timestamp_ms": 1,
        "one_time_prekeys": [{"key_id": 3, "public_key_base64": _b64(b"o" * 32)}],
    }
    bad = {**upload, "signed_prekey_signature_base64": _b64(priv.sign(bytes([0x05]) + spk))}
    assert (
        await client.put("/v2/normal/devices/self/keys", json=bad, headers=pc_h)
    ).status_code == 400
    r = await client.put("/v2/normal/devices/self/keys", json=upload, headers=pc_h)
    assert r.json()["one_time_prekey_count"] == 1
    # 휴대폰 JWT 로는 PC 키 경로를 못 쓴다
    assert (
        await client.put("/v2/normal/devices/self/keys", json=upload, headers=h)
    ).status_code == 401

    bob_h, _ = await _phone(client, register_user, "bobby", "01033334444")
    bundle = (
        await client.get(
            f"/v2/normal/users/alice/devices/{claimed['device_id']}/prekeys", headers=bob_h
        )
    ).json()
    assert bundle["one_time_prekey"]["key_id"] == 3
    assert bundle["device_certificate"]
    assert bundle["certificate_expires_ms"] > 0


async def test_phone_relogin_kills_pc(client, register_user):
    h, priv = await _phone(client, register_user, "alice", "01011112222")
    claimed, _ = await _link(client, h, priv)
    pc_h = {"Authorization": f"Bearer {claimed['pc_token']}"}
    async with client.session_factory() as db:
        await db.execute(update(User).where(User.username == "alice").values(session_epoch=9))
        await db.commit()
    assert (await client.get("/v2/normal/users/alice/devices", headers=pc_h)).status_code == 401


async def test_revoke_one_all_and_self(client, register_user):
    h, priv = await _phone(client, register_user, "alice", "01011112222")
    first, _ = await _link(client, h, priv)
    second, _ = await _link(client, h, priv)
    third, _ = await _link(client, h, priv)
    started, _ = await _start(client)
    assert (await _approve(client, h, priv, "alice", started)).status_code == 409  # 최대 3대

    assert (await client.delete(f"/pc/links/{first['device_id']}", headers=h)).json()[
        "revoked"
    ] == 1
    gone = {"Authorization": f"Bearer {first['pc_token']}"}
    assert (await client.get("/v2/normal/users/alice/devices", headers=gone)).status_code == 401

    me = {"Authorization": f"Bearer {second['pc_token']}"}
    assert (await client.delete("/pc/self", headers=me)).json()["revoked"] == 1
    assert (await client.post("/pc/links/revoke-all", headers=h)).json()["revoked"] == 1
    assert (await client.get("/pc/links", headers=h)).json()["links"] == []
    assert third["device_id"]


async def test_wrong_secret_expired_and_foreign_approval(client, register_user):
    h, priv = await _phone(client, register_user, "alice", "01011112222")
    started, _ = await _start(client)
    wrong = await client.post(
        f"/pc/pairings/{started['pairing_id']}/claim", json={"claim_secret": "x" * 43}
    )
    assert wrong.status_code == 404

    # 남의 신원 키로 만든 인증서는 거절
    bob_h, bob_priv = await _phone(client, register_user, "bobby", "01033334444")
    assert (await _approve(client, h, bob_priv, "alice", started)).status_code == 400
    # 승인 전에 신형 등록이 없는 휴대폰은 거절
    plain = await register_user(client, "carol", "pw", "01055556666")
    r = await client.post(
        f"/pc/pairings/{started['pairing_id']}/approve",
        json={
            "phone_pairing_pub_base64": _b64(b"p" * 32),
            "approval_capsule": "C",
            "device_certificate": _b64(b"s" * 64),
        },
        headers={"Authorization": f"Bearer {plain}"},
    )
    assert r.status_code == 409

    async with client.session_factory() as db:
        await db.execute(
            update(PcPairing)
            .where(PcPairing.id == started["pairing_id"])
            .values(expires_at=now_utc() - timedelta(seconds=1))
        )
        await db.commit()
    assert (await client.get(f"/pc/pairings/{started['pairing_id']}", headers=h)).status_code == 410
    late = await client.post(
        f"/pc/pairings/{started['pairing_id']}/approve",
        json={
            "phone_pairing_pub_base64": _b64(b"p" * 32),
            "approval_capsule": "C",
            "device_certificate": _b64(b"s" * 64),
        },
        headers=h,
    )
    assert late.status_code == 410
    assert (await _claim(client, started)).status_code == 410


async def test_pairing_start_rate_limit(client):
    for _ in range(5):
        await _start(client)
    r = await client.post(
        "/pc/pairings",
        json={"pc_identity_pub_base64": _b64(b"i" * 32), "pc_pairing_pub_base64": _b64(b"e" * 32)},
    )
    assert r.status_code == 429
