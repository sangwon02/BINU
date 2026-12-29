"""Real SQLite transactions, public key signatures and HTTP epoch boundaries."""

import asyncio
import base64
import hashlib
from copy import deepcopy

import httpx
import pytest
import pytest_asyncio
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from binu_server import app
from binu_server.api.deps import create_access_token
from binu_server.db import session as database
from binu_server.db.epoch_prekeys import EpochOneTimePrekey, EpochSignedPrekey
from binu_server.db.models import Follow, User
from binu_server.db.normal_e2ee import NormalIdentity, NormalModuleIdentity, OneTimePrekey
from binu_server.schemas.epoch_prekeys import PROFILE


def b64(raw):
    return base64.b64encode(raw).decode("ascii")


def pub(label):
    return b64(hashlib.sha256(label.encode()).digest())


def headers(user):
    return {"Authorization": f"Bearer {create_access_token(user)}"}


def payload(key, spk=1, ids=(1, 2, 3)):
    public = pub(f"spk:{spk}")
    return {
        "profile": PROFILE,
        "identity_pub_base64": b64(key.public_key().public_bytes_raw()),
        "signed_prekey": {
            "key_id": spk,
            "public_key_base64": public,
            "signature_base64": b64(key.sign(b"\x05" + base64.b64decode(public))),
            "timestamp_ms": 1700000000000 + spk,
        },
        "one_time_prekeys": [{"key_id": i, "public_key_base64": pub(f"opk:{i}")} for i in ids],
    }


def request(key, request_id=1, room="room-a"):
    return {
        "profile": PROFILE,
        "identity_pub_base64": b64(key.public_key().public_bytes_raw()),
        "request_id": f"{request_id:032x}",
        "room_id": room,
    }


@pytest_asyncio.fixture
async def harness(tmp_path, monkeypatch):
    # Separate connections expose real SQLite write contention; StaticPool's one
    # shared connection cannot model concurrent independent transactions.
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'prekeys.db'}")
    factory = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with engine.begin() as conn:
        await conn.run_sync(database.Base.metadata.create_all)
    monkeypatch.setattr(database, "AsyncSessionLocal", factory)
    keys = {user: Ed25519PrivateKey.generate() for user in ("alice", "bob", "carol", "outsider")}
    async with factory() as session:
        for user, key in keys.items():
            session.add(User(username=user, password="test", nickname=user))
            session.add(
                NormalIdentity(
                    user_id=user, identity_pub_base64=b64(key.public_key().public_bytes_raw())
                )
            )
        for peer in ("alice", "carol"):
            session.add(Follow(follower_username=peer, followee_username="bob"))
            session.add(Follow(follower_username="bob", followee_username=peer))
        await session.commit()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield client, keys, factory
    await engine.dispose()


async def upload(client, body, user="bob"):
    return await client.post("/epoch/body/prekeys/upload", json=body, headers=headers(user))


async def claim(client, body, user="alice"):
    return await client.post("/epoch/body/prekeys/bob/claim", json=body, headers=headers(user))


async def inventory(client, user="bob"):
    return await client.get("/epoch/body/prekeys/inventory", headers=headers(user))


async def test_module_reset_retires_old_keys_and_restarts_at_monotonic_id(harness):
    client, keys, factory = harness
    auth = headers("bob")
    module_pub = pub("module:bob")
    body = {
        "profile": PROFILE,
        "module_identity_pub_base64": module_pub,
        "reset_id": "a" * 32,
    }
    await upload(client, payload(keys["bob"], ids=(2, 3)))
    first = await claim(client, request(keys["bob"]))
    assert first.status_code == 200
    reset_url = "/epoch/body/prekeys/reset"
    assert (await client.post(reset_url, json=body, headers=auth)).status_code == 403
    async with factory() as session:
        session.add(NormalModuleIdentity(user_id="bob", module_identity_pub_base64=module_pub))
        await session.commit()
    recovered = await client.post(reset_url, json=body, headers=auth)
    assert recovered.status_code == 200, recovered.text
    assert recovered.json()["signed_prekey_id"] is None
    assert recovered.json()["next_key_id"] == 4
    assert (await inventory(client)).json()["one_time_count"] == 0
    assert (await claim(client, request(keys["bob"]))).status_code == 409
    assert (await upload(client, payload(keys["bob"], ids=(2, 3)))).status_code == 409
    assert (await upload(client, payload(keys["bob"], spk=4, ids=(5, 6)))).status_code == 201
    retry = await client.post(reset_url, json=body, headers=auth)
    assert retry.json() == recovered.json()
    assert (await inventory(client)).json()["signed_prekey_id"] == 4



async def test_upload_claim_retry_never_resurrects_and_isolates_normal(harness):
    client, keys, factory = harness
    async with factory() as session:
        session.add(OneTimePrekey(user_id="bob", key_id=1, public_key_base64=pub("normal")))
        await session.commit()
    body = payload(keys["bob"])
    response = await upload(client, body)
    assert response.status_code == 201, response.text
    assert response.json()["one_time_count"] == 3
    assert response.headers["cache-control"] == "no-store"
    first = await claim(client, request(keys["bob"]))
    assert first.status_code == 200, first.text
    assert (await claim(client, request(keys["bob"]))).json() == first.json()
    assert (await upload(client, body)).json()["one_time_count"] == 2
    assert (await inventory(client)).json()["one_time_count"] == 2
    async with factory() as session:
        assert (await session.execute(select(OneTimePrekey))).scalar_one().public_key_base64 == pub(
            "normal"
        )
        assert len((await session.execute(select(EpochOneTimePrekey))).scalars().all()) == 3


async def test_concurrent_claims_are_unique_and_duplicate_request_is_idempotent(harness):
    client, keys, _ = harness
    assert (await upload(client, payload(keys["bob"], ids=tuple(range(1, 11))))).status_code == 201
    results = await asyncio.gather(*(claim(client, request(keys["bob"], i)) for i in range(1, 9)))
    assert [r.status_code for r in results] == [200] * 8
    assert len({r.json()["one_time_prekey"]["key_id"] for r in results}) == 8
    retries = await asyncio.gather(*(claim(client, request(keys["bob"], 9)) for _ in range(4)))
    assert [r.status_code for r in retries] == [200] * 4
    assert all(r.json() == retries[0].json() for r in retries)
    assert (await inventory(client)).json()["one_time_count"] == 1


async def test_rotation_retains_claimed_bundle_retires_old_and_rejects_stale(harness):
    client, keys, _ = harness
    original = payload(keys["bob"])
    await upload(client, original)
    first = await claim(client, request(keys["bob"]))
    rotated = payload(keys["bob"], spk=2, ids=(4, 5))
    assert (await upload(client, rotated)).json()["one_time_count"] == 2
    assert (await claim(client, request(keys["bob"]))).json() == first.json()
    second = await claim(client, request(keys["bob"], 2))
    assert second.json()["signed_prekey"]["key_id"] == 2
    assert second.json()["one_time_prekey"]["key_id"] == 4
    assert (await upload(client, original)).status_code == 409
    retired_reuse = payload(keys["bob"], spk=2, ids=(2,))
    assert (await upload(client, retired_reuse)).status_code == 409
    assert (await inventory(client)).json()["one_time_count"] == 1


async def test_exhaustion_conflict_and_requestor_scope(harness):
    client, keys, _ = harness
    await upload(client, payload(keys["bob"], ids=(1, 2)))
    first = await claim(client, request(keys["bob"]))
    assert first.status_code == 200
    assert (await claim(client, request(keys["bob"], room="other"))).status_code == 409
    # Same request ID from a distinct authorized requestor is a separate claim.
    second = await claim(client, request(keys["bob"]), "carol")
    assert second.json()["one_time_prekey"] != first.json()["one_time_prekey"]
    empty = await claim(client, request(keys["bob"], 3))
    assert empty.status_code == 409
    assert empty.json()["detail"] == "epoch_prekeys_exhausted"
    assert empty.headers["cache-control"] == "no-store"


async def test_identity_auth_and_peer_gate(harness):
    client, keys, _ = harness
    body = payload(keys["bob"])
    assert (await client.post("/epoch/body/prekeys/upload", json=body)).status_code == 401
    assert (await upload(client, body, "alice")).status_code == 409
    bad_signature = deepcopy(body)
    bad_signature["signed_prekey"]["signature_base64"] = b64(bytes(64))
    assert (await upload(client, bad_signature)).status_code == 400
    await upload(client, body)
    assert (await claim(client, request(keys["alice"]))).status_code == 409
    assert (await claim(client, request(keys["bob"]), "bob")).status_code == 403
    assert (await claim(client, request(keys["bob"]), "outsider")).status_code == 403
    assert (await inventory(client)).json()["one_time_count"] == 3


async def test_identity_rotation_namespaces_and_owner_binding(harness):
    client, keys, _ = harness
    await upload(client, payload(keys["bob"]))
    await claim(client, request(keys["bob"]))
    new_key = Ed25519PrivateKey.generate()
    registration = {
        "user_id": "bob",
        "identity_pub_base64": b64(new_key.public_key().public_bytes_raw()),
    }
    assert (
        await client.post("/identity/register", json=registration, headers=headers("alice"))
    ).status_code == 403
    assert (await inventory(client)).json()["identity_pub_base64"] == payload(keys["bob"])[
        "identity_pub_base64"
    ]
    assert (
        await client.post("/identity/register", json=registration, headers=headers("bob"))
    ).status_code == 201
    assert (await inventory(client)).json()["one_time_count"] == 0
    assert (await claim(client, request(keys["bob"]))).status_code == 409
    assert (await upload(client, payload(keys["bob"]))).status_code == 409
    assert (await upload(client, payload(new_key))).status_code == 201
    assert (await claim(client, request(new_key))).json()["identity_pub_base64"] == registration[
        "identity_pub_base64"
    ]


async def test_upload_conflict_rolls_back_rotation_and_partial_insert(harness):
    client, keys, factory = harness
    original = payload(keys["bob"])
    await upload(client, original)
    conflict = payload(keys["bob"], spk=2, ids=(4, 1))
    assert (await upload(client, conflict)).status_code == 409
    result = (await inventory(client)).json()
    assert result["signed_prekey_id"] == 1
    assert result["one_time_count"] == 3
    async with factory() as session:
        assert len((await session.execute(select(EpochSignedPrekey))).scalars().all()) == 1
        assert len((await session.execute(select(EpochOneTimePrekey))).scalars().all()) == 3
    changed = deepcopy(original)
    changed["signed_prekey"]["timestamp_ms"] += 1
    assert (await upload(client, changed)).status_code == 409
    changed = deepcopy(original)
    changed["one_time_prekeys"][0]["public_key_base64"] = pub("different")
    assert (await upload(client, changed)).status_code == 409


@pytest.mark.parametrize(
    "mutation",
    [
        lambda b: b.update(profile="wrong"),
        lambda b: b.update(private_key="forbidden"),
        lambda b: b["signed_prekey"].update(key_id=True),
        lambda b: b["signed_prekey"].update(key_id=0),
        lambda b: b["signed_prekey"].update(key_id=0x100000000),
        lambda b: b["signed_prekey"].update(public_key_base64="A" * 44),
        lambda b: b["one_time_prekeys"].append(b["one_time_prekeys"][0]),
        lambda b: b.update(
            one_time_prekeys=[
                {"key_id": i, "public_key_base64": pub(str(i))} for i in range(1, 102)
            ]
        ),
    ],
)
async def test_upload_strict_schema(harness, mutation):
    client, keys, _ = harness
    body = payload(keys["bob"])
    mutation(body)
    assert (await upload(client, body)).status_code == 422


@pytest.mark.parametrize(
    "field,value",
    [("request_id", "A" * 32), ("room_id", "한" * 33), ("room_id", "a\x00"), ("room_id", "")],
)
async def test_claim_strict_schema(harness, field, value):
    client, keys, _ = harness
    body = request(keys["bob"])
    body[field] = value
    assert (await claim(client, body)).status_code == 422


async def test_claim_commit_failure_keeps_key_available(harness, monkeypatch):
    from sqlalchemy.ext.asyncio import AsyncSession

    client, keys, _ = harness
    await upload(client, payload(keys["bob"], ids=(1,)))
    original_commit = AsyncSession.commit

    async def failed_commit(session):
        await session.flush()
        raise RuntimeError("simulated commit failure")

    monkeypatch.setattr(AsyncSession, "commit", failed_commit)
    with pytest.raises(RuntimeError, match="simulated commit failure"):
        await claim(client, request(keys["bob"]))
    monkeypatch.setattr(AsyncSession, "commit", original_commit)
    assert (await inventory(client)).json()["one_time_count"] == 1
    assert (await claim(client, request(keys["bob"]))).json()["one_time_prekey"]["key_id"] == 1
