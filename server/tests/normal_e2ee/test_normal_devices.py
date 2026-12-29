"""PC 비누 · 연결 기기 목록 · 번들 (`/v2/normal/*`)."""

from datetime import timedelta

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from sqlalchemy import update

from binu_server.db.models import User
from binu_server.db.normal_devices import DeviceOneTimePrekey, DeviceSignedPrekey, NormalDevice
from binu_server.helpers import now_utc


@pytest.fixture(autouse=True)
def _pc_enabled(monkeypatch):
    monkeypatch.setenv("BINU_PC_ENABLED", "1")


async def _user(client, register_user, auth_headers, b64, name, phone):
    token = await register_user(client, name, "pw", phone)
    priv = Ed25519PrivateKey.generate()
    identity = b64(priv.public_key().public_bytes_raw())
    r = await client.post(
        "/identity/register",
        json={"user_id": name, "identity_pub_base64": identity},
        headers=auth_headers(token),
    )
    assert r.status_code == 201, r.text
    spk = b"s" * 32
    r = await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 1,
            "signed_prekey_pub_base64": b64(spk),
            "signed_prekey_signature_base64": b64(priv.sign(bytes([0x05]) + spk)),
            "signed_prekey_timestamp_ms": 1_000_000,
            "one_time_prekeys": [{"key_id": 1, "public_key_base64": b64(b"o" * 32)}],
        },
        headers=auth_headers(token),
    )
    assert r.status_code == 201, r.text
    return token, identity


async def _add_pc(client, user_id, phone_identity, *, epoch=0, device_id="pc-1", **extra):
    async with client.session_factory() as db:
        db.add(
            NormalDevice(
                user_id=user_id,
                device_id=device_id,
                kind="pc",
                identity_pub_base64="PCID",
                approved_by_identity_base64=phone_identity,
                device_certificate="CERT",
                label="회사 PC",
                bound_session_epoch=epoch,
                expires_at=now_utc() + timedelta(days=30),
                **extra,
            )
        )
        db.add(
            DeviceSignedPrekey(
                user_id=user_id,
                device_id=device_id,
                key_id=1,
                public_key_base64="SPK",
                signature_base64="SIG",
                timestamp_ms=1,
            )
        )
        db.add(
            DeviceOneTimePrekey(
                user_id=user_id, device_id=device_id, key_id=9, public_key_base64="OPK"
            )
        )
        await db.commit()


async def test_disabled_flag_hides_routes(client, register_user, auth_headers, b64, monkeypatch):
    token, _ = await _user(client, register_user, auth_headers, b64, "alice", "01011112222")
    monkeypatch.setenv("BINU_PC_ENABLED", "0")
    r = await client.get("/v2/normal/users/alice/devices", headers=auth_headers(token))
    assert r.status_code == 404


async def test_phone_registration_requires_matching_identity(
    client, register_user, auth_headers, b64
):
    token, identity = await _user(client, register_user, auth_headers, b64, "alice", "01011112222")
    h = auth_headers(token)
    before = (await client.get("/v2/normal/users/alice/devices", headers=h)).json()
    assert before["normal_md_v2"] is False
    assert [d["device_id"] for d in before["devices"]] == ["phone"]

    bad = await client.put(
        "/v2/normal/devices/phone", json={"identity_pub_base64": b64(b"x" * 32)}, headers=h
    )
    assert bad.status_code == 409

    ok = await client.put(
        "/v2/normal/devices/phone", json={"identity_pub_base64": identity}, headers=h
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["normal_md_v2"] is True
    assert ok.json()["device_set_etag"] != before["device_set_etag"]


async def test_new_login_turns_off_md2_and_pcs(client, register_user, auth_headers, b64):
    a_token, a_identity = await _user(
        client, register_user, auth_headers, b64, "alice", "01011112222"
    )
    b_token, _ = await _user(client, register_user, auth_headers, b64, "bobby", "01033334444")
    await client.put(
        "/v2/normal/devices/phone",
        json={"identity_pub_base64": a_identity},
        headers=auth_headers(a_token),
    )
    await _add_pc(client, "alice", a_identity)

    listed = (
        await client.get("/v2/normal/users/alice/devices", headers=auth_headers(b_token))
    ).json()
    assert [d["device_id"] for d in listed["devices"]] == ["phone", "pc-1"]
    assert "label" not in listed["devices"][1]  # PC 이름은 남에게 안 보인다

    async with client.session_factory() as db:
        await db.execute(update(User).where(User.username == "alice").values(session_epoch=5))
        await db.commit()
    after = (
        await client.get("/v2/normal/users/alice/devices", headers=auth_headers(b_token))
    ).json()
    assert after["normal_md_v2"] is False
    assert [d["device_id"] for d in after["devices"]] == ["phone"]
    r = await client.get(
        "/v2/normal/users/alice/devices/pc-1/prekeys", headers=auth_headers(b_token)
    )
    assert r.status_code == 404


@pytest.mark.parametrize(
    "extra",
    [
        {"revoked_at": now_utc()},
        {"approved_by_identity_base64": "OLD-PHONE-ID"},
    ],
)
async def test_revoked_or_foreign_identity_pc_is_hidden(
    client, register_user, auth_headers, b64, extra
):
    token, identity = await _user(client, register_user, auth_headers, b64, "alice", "01011112222")
    await client.put(
        "/v2/normal/devices/phone",
        json={"identity_pub_base64": identity},
        headers=auth_headers(token),
    )
    if "approved_by_identity_base64" in extra:
        await _add_pc(client, "alice", extra["approved_by_identity_base64"])
    else:
        await _add_pc(client, "alice", identity, **extra)
    listed = (
        await client.get("/v2/normal/users/alice/devices", headers=auth_headers(token))
    ).json()
    assert [d["device_id"] for d in listed["devices"]] == ["phone"]


async def test_recently_unlinked_pc_is_listed_apart(client, register_user, auth_headers, b64):
    """해제 · 만료 · 다시 로그인한 PC 는 8일 동안 따로 준다 — 그 전에 보낸 글을 받는 쪽이 확인할 수 있게."""
    token, identity = await _user(client, register_user, auth_headers, b64, "alice", "01011112222")
    other, _ = await _user(client, register_user, auth_headers, b64, "bobby", "01033334444")
    h = auth_headers(token)
    me = {"identity_pub_base64": identity}
    plain = (await client.put("/v2/normal/devices/phone", json=me, headers=h)).json()
    now = now_utc()
    await _add_pc(client, "alice", identity, device_id="gone", revoked_at=now - timedelta(days=7))
    await _add_pc(client, "alice", identity, device_id="old", revoked_at=now - timedelta(days=9))
    await _add_pc(client, "alice", "OLD-PHONE-ID", device_id="foreign", revoked_at=now)
    await _add_pc(client, "alice", identity, device_id="relogin", epoch=99)
    await _add_pc(client, "alice", identity, device_id="expired")
    async with client.session_factory() as db:
        await db.execute(
            update(NormalDevice)
            .where(NormalDevice.device_id == "expired")
            .values(expires_at=now - timedelta(days=1))
        )
        await db.commit()

    url = "/v2/normal/users/alice/devices"
    listed = (await client.get(url, headers=auth_headers(other))).json()
    assert [d["device_id"] for d in listed["devices"]] == ["phone"]
    assert listed["device_set_etag"] == plain["device_set_etag"]  # 보낼 기기 목록은 그대로다
    assert {d["device_id"] for d in listed["former_devices"]} == {"gone", "relogin", "expired"}
    assert listed["former_devices"][0]["device_certificate"] == "CERT"
    assert "label" not in listed["former_devices"][0]
    # 해제된 PC 의 열쇠는 안 준다 — 새 글을 보낼 수 없다.
    r = await client.get(f"{url}/gone/prekeys", headers=auth_headers(other))
    assert r.status_code == 404


async def test_bundles_phone_uses_legacy_pool_pc_uses_device_pool(
    client, register_user, auth_headers, b64
):
    a_token, a_identity = await _user(
        client, register_user, auth_headers, b64, "alice", "01011112222"
    )
    b_token, _ = await _user(client, register_user, auth_headers, b64, "bobby", "01033334444")
    await client.put(
        "/v2/normal/devices/phone",
        json={"identity_pub_base64": a_identity},
        headers=auth_headers(a_token),
    )
    await _add_pc(client, "alice", a_identity)
    h = auth_headers(b_token)

    phone = (await client.get("/v2/normal/users/alice/devices/phone/prekeys", headers=h)).json()
    assert phone["identity_pub_base64"] == a_identity
    assert phone["one_time_prekey"]["key_id"] == 1
    # 같은 재고라 구형 경로에서는 이제 OPK 가 없다
    legacy = (await client.get("/prekeys/alice", headers=h)).json()
    assert legacy["one_time_prekey"] is None
    assert set(legacy) == {"user_id", "identity_pub_base64", "signed_prekey", "one_time_prekey"}

    pc = (await client.get("/v2/normal/users/alice/devices/pc-1/prekeys", headers=h)).json()
    assert pc["identity_pub_base64"] == "PCID"
    assert pc["device_certificate"] == "CERT"
    assert pc["one_time_prekey"] == {"key_id": 9, "public_key_base64": "OPK"}
    again = (await client.get("/v2/normal/users/alice/devices/pc-1/prekeys", headers=h)).json()
    assert again["one_time_prekey"] is None


async def test_device_lists_batch_skips_unknown(client, register_user, auth_headers, b64):
    token, _ = await _user(client, register_user, auth_headers, b64, "alice", "01011112222")
    r = await client.post(
        "/v2/normal/device-lists",
        json={"user_ids": ["alice", "nobody1", "alice"]},
        headers=auth_headers(token),
    )
    assert r.status_code == 200
    assert [x["user_id"] for x in r.json()["lists"]] == ["alice"]


async def test_legacy_identity_response_unchanged(client, register_user, auth_headers, b64):
    token, identity = await _user(client, register_user, auth_headers, b64, "alice", "01011112222")
    await _add_pc(client, "alice", identity)
    r = await client.get("/identity/alice", headers=auth_headers(token))
    assert r.json() == {"user_id": "alice", "identity_pub_base64": identity}
