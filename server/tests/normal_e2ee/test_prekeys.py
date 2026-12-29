"""정상 채팅 prekey 라우터 테스트."""

import asyncio
import hashlib

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey


def _otp(key_id: int, b64_fn) -> dict:
    return {
        "key_id": key_id,
        "public_key_base64": b64_fn(b"otp_pub_" + str(key_id).encode()),
    }


#: username → 그 계정의 identity 개인키. 서버가 업로드 시점에
#: `Ed25519(identity_pub, 0x05‖spk_pub)` 를 검증하므로, 가짜 바이트로는 더 이상
#: 업로드가 통과하지 않는다. 테스트도 실제로 서명해야 한다.
_IDENTITY_KEYS: dict[str, Ed25519PrivateKey] = {}


def _spk_pub_bytes(username: str, key_id: int) -> bytes:
    """이 (계정, key_id) 의 결정론적 32B SPK 공개키 자리값."""
    return hashlib.sha256(f"spk:{username}:{key_id}".encode()).digest()


def _spk_pub(username: str, key_id: int, b64_fn) -> str:
    return b64_fn(_spk_pub_bytes(username, key_id))


def _spk_sig(username: str, key_id: int, b64_fn) -> str:
    """`0x05 ‖ spk_pub` 에 대한 진짜 Ed25519 서명 (앱 형식과 동일)."""
    sig = _IDENTITY_KEYS[username].sign(bytes([0x05]) + _spk_pub_bytes(username, key_id))
    return b64_fn(sig)


async def _register_and_identity(
    client, register_user, auth_headers, b64, username: str, phone: str
) -> str:
    token = await register_user(client, username, "pw", phone)
    priv = Ed25519PrivateKey.generate()
    _IDENTITY_KEYS[username] = priv
    identity = b64(priv.public_key().public_bytes_raw())
    await client.post(
        "/identity/register",
        json={"user_id": username, "identity_pub_base64": identity},
        headers=auth_headers(token),
    )
    return token


async def test_upload_prekeys_requires_identity(client, register_user, auth_headers, b64):
    token = await register_user(client, "alice", "pw", "01000000201")
    resp = await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 1,
            "signed_prekey_pub_base64": b64(b"signed_pub"),
            "signed_prekey_signature_base64": b64(b"signed_sig"),
            "signed_prekey_timestamp_ms": 1_000_000,
            "one_time_prekeys": [_otp(1, b64)],
        },
        headers=auth_headers(token),
    )
    assert resp.status_code == 404
    assert resp.json()["detail"] == "identity not registered"


async def test_upload_prekeys_ok_and_inventory(
    client, register_user, auth_headers, b64
):
    token = await _register_and_identity(
        client, register_user, auth_headers, b64, "alice", "01000000202"
    )
    resp = await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 7,
            "signed_prekey_pub_base64": _spk_pub("alice", 7, b64),
            "signed_prekey_signature_base64": _spk_sig("alice", 7, b64),
            "signed_prekey_timestamp_ms": 1_000_000,
            "one_time_prekeys": [_otp(1, b64), _otp(2, b64), _otp(3, b64)],
        },
        headers=auth_headers(token),
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["one_time_prekey_count"] == 3
    inv = await client.get("/prekeys/inventory", headers=auth_headers(token))
    assert inv.status_code == 200
    assert inv.json()["one_time_count"] == 3
    assert inv.json()["signed_prekey_age_days"] is not None


async def test_get_bundle_atomic_pop(client, register_user, auth_headers, b64):
    token_a = await _register_and_identity(
        client, register_user, auth_headers, b64, "alice", "01000000203"
    )
    token_b = await register_user(client, "bobby", "pw", "01000000204")
    await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 1,
            "signed_prekey_pub_base64": _spk_pub("alice", 1, b64),
            "signed_prekey_signature_base64": _spk_sig("alice", 1, b64),
            "signed_prekey_timestamp_ms": 1_000_000,
            "one_time_prekeys": [_otp(10, b64), _otp(11, b64), _otp(12, b64)],
        },
        headers=auth_headers(token_a),
    )
    seen_ids = set()
    for _ in range(3):
        r = await client.get("/prekeys/alice", headers=auth_headers(token_b))
        assert r.status_code == 200
        otp = r.json()["one_time_prekey"]
        assert otp is not None
        seen_ids.add(otp["key_id"])
    assert seen_ids == {10, 11, 12}
    r4 = await client.get("/prekeys/alice", headers=auth_headers(token_b))
    assert r4.status_code == 200
    assert r4.json()["one_time_prekey"] is None
    assert r4.json()["signed_prekey"]["key_id"] == 1


async def test_get_bundle_concurrent_pop_no_dup(
    client, register_user, auth_headers, b64
):
    token_a = await _register_and_identity(
        client, register_user, auth_headers, b64, "alice", "01000000205"
    )
    token_b = await register_user(client, "bobby", "pw", "01000000206")
    await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 1,
            "signed_prekey_pub_base64": _spk_pub("alice", 1, b64),
            "signed_prekey_signature_base64": _spk_sig("alice", 1, b64),
            "signed_prekey_timestamp_ms": 1_000_000,
            "one_time_prekeys": [_otp(i, b64) for i in range(100, 110)],
        },
        headers=auth_headers(token_a),
    )
    results = await asyncio.gather(
        *(client.get("/prekeys/alice", headers=auth_headers(token_b)) for _ in range(5))
    )
    ids = [
        r.json()["one_time_prekey"]["key_id"]
        for r in results
        if r.json()["one_time_prekey"]
    ]
    assert len(ids) == len(set(ids)), f"duplicate pops: {ids}"


async def test_get_bundle_missing_identity_404(client, register_user, auth_headers):
    token = await register_user(client, "alice", "pw", "01000000207")
    resp = await client.get("/prekeys/ghost", headers=auth_headers(token))
    assert resp.status_code == 404


async def test_get_bundle_missing_signed_404(client, register_user, auth_headers, b64):
    token = await _register_and_identity(
        client, register_user, auth_headers, b64, "alice", "01000000208"
    )
    token_b = await register_user(client, "bobby", "pw", "01000000209")
    _ = token
    resp = await client.get("/prekeys/alice", headers=auth_headers(token_b))
    assert resp.status_code == 404
    assert resp.json()["detail"] == "signed prekey not uploaded"


async def test_replenish_appends_otps(client, register_user, auth_headers, b64):
    token = await _register_and_identity(
        client, register_user, auth_headers, b64, "alice", "01000000210"
    )
    await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 1,
            "signed_prekey_pub_base64": _spk_pub("alice", 1, b64),
            "signed_prekey_signature_base64": _spk_sig("alice", 1, b64),
            "signed_prekey_timestamp_ms": 1_000_000,
            "one_time_prekeys": [_otp(1, b64)],
        },
        headers=auth_headers(token),
    )
    resp = await client.post(
        "/prekeys/replenish",
        json={"one_time_prekeys": [_otp(2, b64), _otp(3, b64), _otp(4, b64)]},
        headers=auth_headers(token),
    )
    assert resp.status_code == 201
    assert resp.json()["one_time_prekey_count"] == 4


async def test_replenish_duplicate_key_id_rejected(
    client, register_user, auth_headers, b64
):
    token = await _register_and_identity(
        client, register_user, auth_headers, b64, "alice", "01000000211"
    )
    await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 1,
            "signed_prekey_pub_base64": _spk_pub("alice", 1, b64),
            "signed_prekey_signature_base64": _spk_sig("alice", 1, b64),
            "signed_prekey_timestamp_ms": 1_000_000,
            "one_time_prekeys": [_otp(1, b64)],
        },
        headers=auth_headers(token),
    )
    resp = await client.post(
        "/prekeys/replenish",
        json={"one_time_prekeys": [_otp(1, b64)]},
        headers=auth_headers(token),
    )
    assert resp.status_code == 409


async def test_upload_replaces_current_signed(
    client, register_user, auth_headers, b64
):
    token = await _register_and_identity(
        client, register_user, auth_headers, b64, "alice", "01000000212"
    )
    await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 1,
            "signed_prekey_pub_base64": _spk_pub("alice", 1, b64),
            "signed_prekey_signature_base64": _spk_sig("alice", 1, b64),
            "signed_prekey_timestamp_ms": 1_000_000,
            "one_time_prekeys": [],
        },
        headers=auth_headers(token),
    )
    await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 2,
            "signed_prekey_pub_base64": _spk_pub("alice", 2, b64),
            "signed_prekey_signature_base64": _spk_sig("alice", 2, b64),
            "signed_prekey_timestamp_ms": 2_000_000,
            "one_time_prekeys": [],
        },
        headers=auth_headers(token),
    )
    token_b = await register_user(client, "bobby", "pw", "01000000213")
    got = await client.get("/prekeys/alice", headers=auth_headers(token_b))
    assert got.json()["signed_prekey"]["key_id"] == 2


async def test_inventory_no_prekeys(client, register_user, auth_headers, b64):
    token = await _register_and_identity(
        client, register_user, auth_headers, b64, "alice", "01000000214"
    )
    inv = await client.get("/prekeys/inventory", headers=auth_headers(token))
    assert inv.status_code == 200
    body = inv.json()
    assert body["one_time_count"] == 0
    assert body["signed_prekey_age_days"] is None


async def test_prekey_upload_requires_auth(client, b64):
    resp = await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 1,
            "signed_prekey_pub_base64": b64(b"pub"),
            "signed_prekey_signature_base64": b64(b"sig"),
            "signed_prekey_timestamp_ms": 1,
            "one_time_prekeys": [],
        },
    )
    assert resp.status_code == 401


# ---------------------------------------------------------------------------
# SPK 서명 검증 (2026-09-08)
#
# `GET /prekeys/{user_id}` 는 번들을 두 테이블에서 합친다 — identity_pub 은
# NormalIdentity, 서명은 SignedPrekey. 짝이 어긋나면 세션을 **먼저 여는 쪽**만
# X3dhSignatureInvalid 로 실패하고 받는 쪽은 멀쩡하다. 그래서 증상이
# "상대가 먼저 보내기 전엔 내가 못 보낸다" 로 나타나 원인을 앱에서 찾게 된다.
# 어긋난 짝이 저장되는 자리가 업로드였으므로, 여기서 fail-closed 로 막는다.
# ---------------------------------------------------------------------------


async def test_upload_rejects_signature_from_another_identity(
    client, register_user, auth_headers, b64
):
    """다른 키로 서명한 SPK 는 400 — 이게 실제로 겪은 그 상황이다."""
    token = await _register_and_identity(
        client, register_user, auth_headers, b64, "alice", "01000000220"
    )
    stranger = Ed25519PrivateKey.generate()
    spk_pub = _spk_pub_bytes("alice", 1)
    resp = await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 1,
            "signed_prekey_pub_base64": b64(spk_pub),
            "signed_prekey_signature_base64": b64(stranger.sign(bytes([0x05]) + spk_pub)),
            "signed_prekey_timestamp_ms": 1_000_000,
            "one_time_prekeys": [],
        },
        headers=auth_headers(token),
    )
    assert resp.status_code == 400
    assert "does not verify" in resp.json()["detail"]


async def test_upload_rejects_signature_over_wrong_key(client, register_user, auth_headers, b64):
    """서명은 내 키로 했지만 **다른 spk_pub** 에 대한 것이면 400 (도메인 태그 포함 검증)."""
    token = await _register_and_identity(
        client, register_user, auth_headers, b64, "alice", "01000000221"
    )
    resp = await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 1,
            "signed_prekey_pub_base64": _spk_pub("alice", 1, b64),
            # key_id 2 의 공개키에 대한 서명을 1 자리에 넣는다.
            "signed_prekey_signature_base64": _spk_sig("alice", 2, b64),
            "signed_prekey_timestamp_ms": 1_000_000,
            "one_time_prekeys": [],
        },
        headers=auth_headers(token),
    )
    assert resp.status_code == 400


async def test_upload_after_identity_rotation_must_be_resigned(
    client, register_user, auth_headers, b64
):
    """identity 를 회전한 뒤 **옛 키로 서명한** SPK 를 올리면 400.

    이게 막히지 않으면 서버에 `새 identity + 옛 서명` 이 남고, 그 뒤로 이 사용자에게
    먼저 말 거는 사람은 전부 조용히 실패한다. 회전 자체는 정상 경로이므로(재설치 ·
    Keystore 손실) 거절 대상은 회전이 아니라 **짝이 안 맞는 업로드** 다.
    """
    token = await _register_and_identity(
        client, register_user, auth_headers, b64, "alice", "01000000222"
    )
    old_priv = _IDENTITY_KEYS["alice"]
    spk_pub = _spk_pub_bytes("alice", 1)

    # 새 identity 로 회전 (서버는 이 시점에 옛 prekey 를 지운다).
    new_priv = Ed25519PrivateKey.generate()
    rotated = await client.post(
        "/identity/register",
        json={"user_id": "alice", "identity_pub_base64": b64(new_priv.public_key().public_bytes_raw())},
        headers=auth_headers(token),
    )
    assert rotated.status_code in (200, 201)

    stale = await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 1,
            "signed_prekey_pub_base64": b64(spk_pub),
            "signed_prekey_signature_base64": b64(old_priv.sign(bytes([0x05]) + spk_pub)),
            "signed_prekey_timestamp_ms": 1_000_000,
            "one_time_prekeys": [],
        },
        headers=auth_headers(token),
    )
    assert stale.status_code == 400

    # 새 키로 다시 서명하면 통과해야 한다 — 회전 자체를 막으면 안 된다.
    ok = await client.post(
        "/prekeys/upload",
        json={
            "signed_prekey_key_id": 1,
            "signed_prekey_pub_base64": b64(spk_pub),
            "signed_prekey_signature_base64": b64(new_priv.sign(bytes([0x05]) + spk_pub)),
            "signed_prekey_timestamp_ms": 1_000_000,
            "one_time_prekeys": [],
        },
        headers=auth_headers(token),
    )
    assert ok.status_code == 201
