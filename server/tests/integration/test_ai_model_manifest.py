"""HTTP-level tests for the signed "current AI model" manifest (지금 모델 알려 주기).

  - ``POST /ai/model/current``  봉투 올리기 (허용된 계정만) — 서명 · payload 검증 · seq 되돌리기 막기
  - ``GET  /ai/model/current``  앱이 받는 지금 봉투 (로그인 사용자, 저장한 그대로)

골든 벡터(``tests/fixtures/ai_manifest_golden.json``)는 시험 키(test-1, seed 0x22*32)로 서명했다 —
운영 키가 아니다. 규칙을 어긴 payload 는 같은 시험 키로 이 파일에서 서명해, 서명은 통과하고 검증에서
떨어지는지 본다.
"""

import base64
import copy
import json
from pathlib import Path

import pytest
import sqlalchemy
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from sqlalchemy import select

import binu_server.services.ai_model_manifests as manifests_service
from binu_server.db.models import AiModel, AiModelManifest

GOLDEN = json.loads(
    (Path(__file__).resolve().parents[1] / "fixtures" / "ai_manifest_golden.json").read_text(
        encoding="utf-8"
    )
)
TEST_KID = GOLDEN["kid"]
TEST_KEY = Ed25519PrivateKey.from_private_bytes(bytes.fromhex(GOLDEN["seed_hex"]))
VALID = GOLDEN["valid"]["envelope"]
NO_POLICY = GOLDEN["valid_no_policy"]["envelope"]
OLDER = GOLDEN["older_seq"]["envelope"]
VALID_PAYLOAD = json.loads(GOLDEN["valid"]["payload_json"])
NO_POLICY_PAYLOAD = json.loads(GOLDEN["valid_no_policy"]["payload_json"])
VALID_SEQ = VALID_PAYLOAD["seq"]
MODEL_ID = VALID_PAYLOAD["model"]["id"]
# 골든 payload 의 md5 · bytes 와 같은 값 — 실제 파일 없이 ai_models 행만 만든다.
MD5 = "0123456789abcdef0123456789abcdef"
SIZE = 811843168
PROD_PUB_HEX = "4c3b7bed102b64c494229af3a71d3677ab6aff847eba317d4534be4a0b364358"
_DROP = object()


@pytest.fixture(autouse=True)
def _env(tmp_path, monkeypatch):
    monkeypatch.setenv("BINU_MEDIA_BACKEND", "local")
    monkeypatch.setenv("BINU_MEDIA_ROOT", str(tmp_path / "media"))
    monkeypatch.setenv("BINU_AI_MODEL_UPLOADERS", "alice")
    monkeypatch.setenv("BINU_AI_MANIFEST_KEYS", f"{TEST_KID}:{GOLDEN['public_hex']}")


async def _verify_phone(client, phone):
    req = await client.post("/auth/sms/request", json={"phone": phone})
    await client.post("/auth/sms/verify", json={"phone": phone, "code": req.json()["dev_code"]})


async def _account(client, username, phone):
    await _verify_phone(client, phone)
    await client.post(
        "/register",
        json={"username": username, "password": "Test1234!", "nickname": username, "phone": phone},
    )
    start = await client.post("/login", json={"username": username, "password": "Test1234!"})
    ticket = start.json()["ticket"]
    req = await client.post("/login/sms/request", json={"ticket": ticket})
    done = await client.post(
        "/login/verify", json={"ticket": ticket, "code": req.json()["dev_code"]}
    )
    return {"Authorization": f"Bearer {done.json()['access_token']}"}


async def _model_row(client, model_id=MODEL_ID, *, status="ready", md5=MD5, size=SIZE):
    async with client.session_factory() as db:
        db.add(AiModel(id=model_id, md5=md5, size_bytes=size, status=status, uploaded_by="alice"))
        await db.commit()


async def _rows(client):
    async with client.session_factory() as db:
        return (
            (await db.execute(select(AiModelManifest).order_by(AiModelManifest.seq)))
            .scalars()
            .all()
        )


def _sign_bytes(raw: bytes, *, kid=TEST_KID, domain=manifests_service.MANIFEST_DOMAIN) -> dict:
    return {
        "v": 1,
        "kid": kid,
        "payload": base64.b64encode(raw).decode("ascii"),
        "sig": base64.b64encode(TEST_KEY.sign(domain + raw)).decode("ascii"),
    }


def _encode(obj) -> bytes:
    # 서명기와 같은 직렬화. NaN · Infinity 시험만 allow_nan 이 필요하다.
    return json.dumps(
        obj, ensure_ascii=True, sort_keys=True, separators=(",", ":"), allow_nan=True
    ).encode("ascii")


def _sign(obj, **kw) -> dict:
    return _sign_bytes(_encode(obj), **kw)


def _variant(path: str, value, base=VALID_PAYLOAD) -> dict:
    obj = copy.deepcopy(base)
    *parents, leaf = path.split(".")
    node = obj
    for key in parents:
        node = node[key]
    if value is _DROP:
        del node[leaf]
    else:
        node[leaf] = value
    return obj


async def _publish(client, auth, envelope):
    return await client.post("/ai/model/current", json=envelope, headers=auth)


def test_signing_helper_reproduces_the_golden_vectors():
    # 이 파일이 서명하는 방식이 골든(B200 서명기 · 앱과 공유)과 바이트까지 같다.
    for name in ("valid", "valid_no_policy", "older_seq"):
        case = GOLDEN[name]
        assert _sign_bytes(case["payload_json"].encode("ascii")) == case["envelope"]
        assert _encode(json.loads(case["payload_json"])).decode("ascii") == case["payload_json"]


async def test_publish_then_app_gets_the_signed_envelope_verbatim(client):
    alice = await _account(client, "alice", "01000000001")
    bobby = await _account(client, "bobby", "01000000002")
    await _model_row(client)

    # 봉투의 모르는 키는 버린다 — 저장 · 응답은 v · kid · payload · sig 네 키뿐.
    created = await _publish(client, alice, {**VALID, "note": "ignored"})
    assert created.status_code == 201, created.text
    assert created.json() == {"seq": VALID_SEQ, "model_id": MODEL_ID}

    got = await client.get("/ai/model/current", headers=bobby)
    assert got.status_code == 200, got.text
    assert got.headers["cache-control"] == "no-store"
    assert got.json() == VALID
    # 서명이 걸린 문자열은 한 글자도 바뀌지 않는다.
    assert f'"payload":"{VALID["payload"]}"' in got.text
    assert f'"sig":"{VALID["sig"]}"' in got.text

    (row,) = await _rows(client)
    assert row.seq == VALID_SEQ and row.model_id == MODEL_ID and row.created_by == "alice"
    assert row.envelope == json.dumps(VALID, sort_keys=True, separators=(",", ":"))

    # 파일 받을 주소를 묻는 기존 경로는 그대로다(/ai/model/current 와 서로 가리지 않는다).
    info = await client.get(f"/ai/model?id={MODEL_ID}", headers=bobby)
    assert info.status_code == 200, info.text
    assert info.json()["id"] == MODEL_ID
    assert info.json()["bytes"] == SIZE and info.json()["md5"] == MD5
    assert (await client.get("/ai/model?id=current", headers=bobby)).status_code == 404


async def test_get_requires_login_and_is_404_until_published(client):
    assert (await client.get("/ai/model/current")).status_code == 401
    bobby = await _account(client, "bobby", "01000000002")
    none = await client.get("/ai/model/current", headers=bobby)
    assert none.status_code == 404
    assert none.json() == {"detail": "No current AI model"}
    assert none.headers["cache-control"] == "no-store"


async def test_only_uploaders_publish_and_login_is_required(client):
    bobby = await _account(client, "bobby", "01000000002")
    await _model_row(client)
    assert (await _publish(client, {}, VALID)).status_code == 401
    forbidden = await _publish(client, bobby, VALID)
    assert forbidden.status_code == 403
    assert forbidden.json()["detail"] == "Not allowed to upload AI models"
    assert (await client.get("/ai/model/current", headers=bobby)).status_code == 404


async def test_unknown_kid_is_rejected(client, monkeypatch):
    alice = await _account(client, "alice", "01000000001")
    await _model_row(client)
    bad = await _publish(client, alice, GOLDEN["unknown_kid"])
    assert bad.status_code == 422
    assert bad.json()["detail"] == "unknown manifest kid"
    # 운영 kid 라도 지금 키 목록에 없으면 모른다.
    assert (await _publish(client, alice, {**VALID, "kid": "binu-ai-1"})).status_code == 422

    # env 가 없으면 운영 키만 — 시험 키로 서명한 봉투는 받지 않는다.
    monkeypatch.delenv("BINU_AI_MANIFEST_KEYS")
    unknown = await _publish(client, alice, VALID)
    assert unknown.status_code == 422
    assert unknown.json()["detail"] == "unknown manifest kid"
    assert await _rows(client) == []


async def test_tampered_payload_or_wrong_signature_is_rejected(client):
    alice = await _account(client, "alice", "01000000001")
    await _model_row(client)
    # seq 만 1 늘린 payload + 원래 서명.
    tampered = await _publish(client, alice, GOLDEN["tampered_payload"])
    assert tampered.status_code == 422
    assert tampered.json()["detail"] == "bad signature"
    # 다른 봉투의 서명.
    swapped = await _publish(client, alice, {**VALID, "sig": OLDER["sig"]})
    assert swapped.json()["detail"] == "bad signature"
    # 앞머리(domain) 없이 서명한 것 — 다른 용도의 서명을 매니페스트로 쓰지 못한다.
    no_domain = _sign(VALID_PAYLOAD, domain=b"")
    assert (await _publish(client, alice, no_domain)).json()["detail"] == "bad signature"
    assert await _rows(client) == []


def _flip_last_data_char(value: str) -> str:
    # 패딩 앞 마지막 글자의 남는 비트를 켠다 — 디코드 결과는 같지만 표준(canonical) 꼴이 아니다.
    body = value.rstrip("=")
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    flipped = alphabet[alphabet.index(body[-1]) + 1]
    out = body[:-1] + flipped + value[len(body) :]
    assert base64.b64decode(out) == base64.b64decode(value)
    return out


@pytest.mark.parametrize(
    "field, mutate",
    [
        ("payload", lambda s: s + "="),
        ("payload", lambda s: s.rstrip("=")),
        ("payload", lambda s: s[:40] + "\n" + s[40:]),
        ("payload", lambda s: s[:40] + " " + s[40:]),
        ("payload", lambda s: s + "\n"),
        ("payload", _flip_last_data_char),
        ("sig", lambda s: s.replace("/", "_").replace("+", "-")),
        ("sig", lambda s: s + "="),
        ("sig", lambda s: s.rstrip("=")),
        ("sig", _flip_last_data_char),
        ("sig", lambda s: "é" + s[1:]),
    ],
    ids=[
        "payload-extra-pad",
        "payload-no-pad",
        "payload-newline",
        "payload-space",
        "payload-trailing-newline",
        "payload-nonzero-pad-bits",
        "sig-urlsafe",
        "sig-extra-pad",
        "sig-no-pad",
        "sig-nonzero-pad-bits",
        "sig-non-ascii",
    ],
)
async def test_non_canonical_base64_is_rejected(client, field, mutate):
    alice = await _account(client, "alice", "01000000001")
    await _model_row(client)
    assert "/" in VALID["sig"]  # urlsafe 시험이 실제로 글자를 바꾸는지
    bad = await _publish(client, alice, {**VALID, field: mutate(VALID[field])})
    assert bad.status_code == 422, bad.text
    assert bad.json()["detail"] == f"invalid manifest envelope: {field} is not canonical base64"
    assert await _rows(client) == []


@pytest.mark.parametrize("sig_len", [0, 63, 65, 128])
async def test_signature_must_be_64_bytes(client, sig_len):
    alice = await _account(client, "alice", "01000000001")
    raw = (base64.b64decode(VALID["sig"]) * 2)[:sig_len]
    bad = await _publish(client, alice, {**VALID, "sig": base64.b64encode(raw).decode("ascii")})
    assert bad.status_code == 422
    assert bad.json()["detail"] == "invalid manifest envelope: sig must be 64 bytes"


@pytest.mark.parametrize(
    "envelope",
    [
        [VALID],
        "envelope",
        {k: v for k, v in VALID.items() if k != "v"},
        {**VALID, "v": 2},
        {**VALID, "v": True},
        {**VALID, "v": "1"},
        {**VALID, "v": 1.0},
        {k: v for k, v in VALID.items() if k != "kid"},
        {**VALID, "kid": "Test-1"},
        {**VALID, "kid": "-test"},
        {**VALID, "kid": "test-1\n"},
        {**VALID, "kid": "k" * 33},
        {**VALID, "kid": 1},
        {k: v for k, v in VALID.items() if k != "payload"},
        {**VALID, "payload": {"kind": "binu-ai-manifest"}},
        {**VALID, "payload": "A" * (manifests_service.PAYLOAD_MAX_CHARS + 4)},
        {k: v for k, v in VALID.items() if k != "sig"},
        {**VALID, "sig": None},
        {**VALID, "sig": "A" * 400},
    ],
    ids=[
        "array",
        "string",
        "v-missing",
        "v-2",
        "v-bool",
        "v-string",
        "v-float",
        "kid-missing",
        "kid-upper",
        "kid-leading-dash",
        "kid-trailing-newline",
        "kid-too-long",
        "kid-number",
        "payload-missing",
        "payload-object",
        "payload-too-long",
        "sig-missing",
        "sig-null",
        "sig-too-long",
    ],
)
async def test_envelope_shape_and_caps_are_checked_first(client, envelope):
    alice = await _account(client, "alice", "01000000001")
    bad = await _publish(client, alice, envelope)
    assert bad.status_code == 422, bad.text
    assert bad.json()["detail"].startswith("invalid manifest envelope:")


@pytest.mark.parametrize(
    "path, value",
    [
        ("kind", "binu-ai-manifest-v2"),
        ("kind", _DROP),
        ("seq", 0),
        ("seq", -1),
        ("seq", True),
        ("seq", 1.5),
        ("seq", float(VALID_SEQ)),
        ("seq", 2**53),
        ("seq", str(VALID_SEQ)),
        ("seq", _DROP),
        ("model", _DROP),
        ("model", "student-pol2-q35-0.8b-q8_0"),
        ("model.id", "Student-pol2"),
        ("model.id", "../etc"),
        ("model.id", "-student"),
        ("model.id", "a" * 65),
        ("model.id", "student\n"),
        ("model.id", _DROP),
        ("model.stage", "rl"),
        ("model.stage", ["sft"]),
        ("model.stage", _DROP),
        ("model.template", "student-v9"),
        ("model.template", _DROP),
        ("model.tasks", []),
        ("model.tasks", ["ep", "ep"]),
        ("model.tasks", ["ep", "chat"]),
        ("model.tasks", "ep"),
        ("model.tasks", [["ep"]]),
        ("model.tasks", _DROP),
        ("model.bytes", 0),
        ("model.bytes", True),
        ("model.bytes", 4 * 1024**3 + 1),
        ("model.bytes", float(SIZE)),
        ("model.bytes", str(SIZE)),
        ("model.bytes", _DROP),
        ("model.md5", MD5.upper()),
        ("model.md5", MD5[:-1]),
        ("model.md5", _DROP),
        ("model.sha256", "AB" * 32),
        ("model.sha256", "ab" * 31),
        ("model.sha256", _DROP),
        ("model.nCtx", 1024),
        ("model.nCtx", 8193),
        ("model.nCtx", 2048.0),
        ("model.nCtx", _DROP),
        ("model.theta", _DROP),
        ("model.theta", [0.5, 0.5]),
        ("model.theta.confirm", 1.5),
        ("model.theta.confirm", -0.1),
        ("model.theta.confirm", True),
        ("model.theta.confirm", "0.5"),
        ("model.theta.confirm", float("nan")),
        ("model.theta.context", float("inf")),
        ("model.theta.context", _DROP),
        ("policy", None),
        ("policy", "multilingual-e5-small-q8_0"),
        ("policy.tau", 0),
        ("policy.tau", 1),
        ("policy.tau", 1.0),
        ("policy.tau", -0.5),
        ("policy.tau", float("nan")),
        ("policy.tau", _DROP),
        ("policy.embedding", "E5-small"),
        ("policy.embedding", _DROP),
    ],
)
async def test_payload_rules_are_checked_after_the_signature(client, path, value):
    alice = await _account(client, "alice", "01000000001")
    await _model_row(client)
    bad = await _publish(client, alice, _sign(_variant(path, value)))
    assert bad.status_code == 422, bad.text
    assert bad.json()["detail"].startswith("invalid manifest payload:")
    assert await _rows(client) == []


@pytest.mark.parametrize(
    "raw",
    [
        b"not json",
        b"[]",
        b'"binu-ai-manifest"',
        b"\xff\xfe{}",
        b"\xef\xbb\xbf" + GOLDEN["valid"]["payload_json"].encode("ascii"),
        GOLDEN["valid"]["payload_json"].replace('"confirm":0.5', '"confirm":1e999').encode(),
        GOLDEN["valid"]["payload_json"].replace('"tau":0.86', '"tau":-Infinity').encode(),
        b"",
    ],
    ids=["text", "array", "string", "bad-utf8", "bom", "overflow-inf", "neg-infinity", "empty"],
)
async def test_signed_payload_that_is_not_a_valid_json_object_is_rejected(client, raw):
    alice = await _account(client, "alice", "01000000001")
    bad = await _publish(client, alice, _sign_bytes(raw))
    assert bad.status_code == 422, bad.text
    assert bad.json()["detail"].startswith("invalid manifest payload:")


async def test_unknown_payload_keys_are_ignored(client):
    alice = await _account(client, "alice", "01000000001")
    await _model_row(client)
    extra = _variant("future", {"x": 1}, base=_variant("model.quant", "q8_0"))
    created = await _publish(client, alice, _sign(extra))
    assert created.status_code == 201, created.text


async def test_seq_must_grow_and_older_or_equal_is_409(client):
    alice = await _account(client, "alice", "01000000001")
    await _model_row(client)
    assert (await _publish(client, alice, VALID)).status_code == 201

    for envelope in (
        VALID,  # 같은 봉투 다시
        OLDER,  # 더 옛 seq
        _sign(_variant("model.theta.confirm", 0.6)),  # 같은 seq 다른 내용
        # seq 검사가 모델 파일 검사보다 먼저다(없는 모델이어도 409).
        _sign(_variant("seq", VALID_SEQ - 1, base=_variant("model.id", "missing-model"))),
    ):
        conflict = await _publish(client, alice, envelope)
        assert conflict.status_code == 409, conflict.text
        detail = conflict.json()["detail"]
        assert detail["current_seq"] == VALID_SEQ
        assert detail["message"]

    assert (await client.get("/ai/model/current", headers=alice)).json() == VALID
    assert [r.seq for r in await _rows(client)] == [VALID_SEQ]


@pytest.mark.parametrize(
    "row",
    [
        None,
        {"status": "pending"},
        {"md5": "f" * 32},
        {"size": SIZE - 1},
        {"model_id": "other-model"},
    ],
    ids=["missing", "pending", "md5-differs", "size-differs", "other-id"],
)
async def test_model_file_must_be_ready_and_match(client, row):
    alice = await _account(client, "alice", "01000000001")
    if row is not None:
        await _model_row(client, **row)
    bad = await _publish(client, alice, VALID)
    assert bad.status_code == 422, bad.text
    assert bad.json()["detail"] == "model file not ready or differs"
    assert (await client.get("/ai/model/current", headers=alice)).status_code == 404


@pytest.mark.parametrize(
    "path, value",
    [("model.bytes", SIZE + 1), ("model.md5", "f" * 32), ("model.sha256", "f" * 64)],
    ids=["bytes", "md5", "sha256"],
)
async def test_model_id_reused_with_a_different_file_is_422(client, path, value):
    alice = await _account(client, "alice", "01000000001")
    await _model_row(client)
    assert (await _publish(client, alice, VALID)).status_code == 201
    # 같은 id 를 새 seq 로 — 파일 정보 하나만 다르다(sha256 은 ai_models 행 검사로는 알 수 없다).
    reused = _variant(path, value, base=_variant("seq", VALID_SEQ + 10))
    bad = await _publish(client, alice, _sign(reused))
    assert bad.status_code == 422, bad.text
    assert bad.json()["detail"] == "model id reused with a different file"
    assert (await client.get("/ai/model/current", headers=alice)).json() == VALID
    assert [r.seq for r in await _rows(client)] == [VALID_SEQ]


async def test_model_id_reuse_is_checked_against_every_earlier_manifest(client):
    alice = await _account(client, "alice", "01000000001")
    await _model_row(client)
    await _model_row(client, NO_POLICY_PAYLOAD["model"]["id"])
    assert (await _publish(client, alice, VALID)).status_code == 201
    assert (await _publish(client, alice, NO_POLICY)).status_code == 201
    # 지금이 아닌 앞서 올린 pol2 와도 견준다.
    reused = _variant("model.sha256", "f" * 64, base=_variant("seq", NO_POLICY_PAYLOAD["seq"] + 1))
    bad = await _publish(client, alice, _sign(reused))
    assert bad.status_code == 422, bad.text
    assert bad.json()["detail"] == "model id reused with a different file"


async def test_same_model_id_with_the_same_file_can_be_republished(client):
    alice = await _account(client, "alice", "01000000001")
    await _model_row(client)
    await _model_row(client, NO_POLICY_PAYLOAD["model"]["id"])
    assert (await _publish(client, alice, VALID)).status_code == 201
    assert (await _publish(client, alice, NO_POLICY)).status_code == 201
    # 되돌리기 — 같은 파일의 pol2 를 더 큰 seq 로(τ 만 바꿔) 다시 내보낸다.
    rollback = _sign(
        _variant("policy.tau", 0.9, base=_variant("seq", NO_POLICY_PAYLOAD["seq"] + 1))
    )
    created = await _publish(client, alice, rollback)
    assert created.status_code == 201, created.text
    assert (await client.get("/ai/model/current", headers=alice)).json() == rollback


async def test_history_is_kept_and_current_is_the_highest_seq(client):
    alice = await _account(client, "alice", "01000000001")
    bobby = await _account(client, "bobby", "01000000002")
    await _model_row(client)
    await _model_row(client, NO_POLICY_PAYLOAD["model"]["id"])

    assert (await _publish(client, alice, VALID)).status_code == 201
    second = await _publish(client, alice, NO_POLICY)
    assert second.status_code == 201, second.text
    assert second.json() == {
        "seq": NO_POLICY_PAYLOAD["seq"],
        "model_id": NO_POLICY_PAYLOAD["model"]["id"],
    }

    assert (await client.get("/ai/model/current", headers=bobby)).json() == NO_POLICY
    rows = await _rows(client)
    assert [(r.seq, r.model_id) for r in rows] == [
        (VALID_SEQ, MODEL_ID),
        (NO_POLICY_PAYLOAD["seq"], NO_POLICY_PAYLOAD["model"]["id"]),
    ]
    assert json.loads(rows[0].envelope) == VALID


async def test_concurrent_publish_of_the_same_seq_is_409(client, monkeypatch):
    alice = await _account(client, "alice", "01000000001")
    await _model_row(client)
    # 다른 요청이 같은 seq 를 먼저 넣었다 — 이 요청의 seq 검사는 그 전에 지나갔다고 친다.
    async with client.session_factory() as db:
        db.add(
            AiModelManifest(
                seq=VALID_SEQ,
                model_id=MODEL_ID,
                envelope=json.dumps(VALID, sort_keys=True, separators=(",", ":")),
                created_by="alice",
            )
        )
        await db.commit()
    real_func = manifests_service.func
    calls = []

    class _RacyFunc:
        @staticmethod
        def max(column):
            calls.append(column)
            return sqlalchemy.null() if len(calls) == 1 else real_func.max(column)

    monkeypatch.setattr(manifests_service, "func", _RacyFunc)
    conflict = await _publish(client, alice, _sign(_variant("model.theta.confirm", 0.6)))
    assert conflict.status_code == 409, conflict.text
    assert conflict.json()["detail"]["current_seq"] == VALID_SEQ
    assert len(calls) == 2
    assert (await client.get("/ai/model/current", headers=alice)).json() == VALID
    assert len(await _rows(client)) == 1


def test_default_keys_are_production_only(monkeypatch):
    monkeypatch.delenv("BINU_AI_MANIFEST_KEYS", raising=False)
    keys = manifests_service.ai_manifest_public_keys()
    assert keys == {"binu-ai-1": PROD_PUB_HEX}
    # 시험 키는 운영 키 목록에 절대 들어가지 않는다.
    assert TEST_KID not in keys
    assert GOLDEN["public_hex"] not in keys.values()
    assert GOLDEN["public_hex"] not in manifests_service.AI_MANIFEST_PUBLIC_KEYS.values()


def test_key_env_overrides_and_skips_malformed_entries(monkeypatch):
    hex_upper = GOLDEN["public_hex"].upper()
    monkeypatch.setenv(
        "BINU_AI_MANIFEST_KEYS", f" test-1 : {hex_upper} , no-colon, Bad:{'0' * 64}, k2:zz ,"
    )
    assert manifests_service.ai_manifest_public_keys() == {"test-1": GOLDEN["public_hex"]}
    # 빈 값이면 어떤 봉투도 믿지 않는다(운영 키로 돌아가지 않는다).
    monkeypatch.setenv("BINU_AI_MANIFEST_KEYS", "")
    assert manifests_service.ai_manifest_public_keys() == {}
