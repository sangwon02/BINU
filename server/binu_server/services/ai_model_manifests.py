"""지금 AI 모델 매니페스트 — 서버가 앱에 "지금 쓸 모델"을 알려 준다.

새 모델(ep4 · pol2 …)을 앱 빌드 없이 내보내려고, B200 에서 오프라인 Ed25519 키로 서명한 봉투를
올리고(``POST /ai/model/current``, 허용된 계정만) 앱이 받아(``GET /ai/model/current``) 앱 안 공개키로
직접 검증한다. 개인키는 B200 에만 있다 — 서버가 털려도 서명하지 않은 모델을 앱에 돌리게 할 수 없다.

봉투: ``{"v": 1, "kid": "...", "payload": "<표준 base64>", "sig": "<64바이트 서명의 표준 base64>"}``.
서명하는 바이트 = ``MANIFEST_DOMAIN`` + payload 바이트. 서버도 앱 · 서명기와 같은 규칙으로 검증한다 —
틀린 봉투는 올리기 단계에서 막고, 되돌리기(``seq`` 가 지금보다 작거나 같음)도 막는다. 앞서 올린 model id 를
다른 파일(크기 · md5 · sha256)로 다시 쓰는 것도 막는다.

공개키: ``BINU_AI_MANIFEST_KEYS``(``kid:hex,kid:hex``)가 있으면 그 목록, 없으면
``AI_MANIFEST_PUBLIC_KEYS``. 부를 때마다 다시 읽는다(``BINU_AI_MODEL_UPLOADERS`` 와 같은 방식).
"""

import base64
import json
import logging
import math
import os
import re
from typing import Any, NoReturn

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from binu_server.db.models import AiModel, AiModelManifest
from binu_server.db.session import get_db
from binu_server.schemas.ai_models import AI_MODEL_MAX_BYTES, MD5_PATTERN, MODEL_ID_PATTERN
from binu_server.services.ai_models import _assert_uploader

logger = logging.getLogger(__name__)

# 운영 키. 개인키(raw 32바이트)는 B200 ``~/.config/binu-ai/model_manifest_ed25519.key`` 에만 있다.
# 사전(map)인 까닭: 나중에 예비 키를 함께 둘 수 있게. 시험 키(test-1)는 여기 넣지 않는다.
AI_MANIFEST_PUBLIC_KEYS: dict[str, str] = {
    "binu-ai-1": "4c3b7bed102b64c494229af3a71d3677ab6aff847eba317d4534be4a0b364358",
}

# 서명하는 바이트의 앞머리(20바이트, 줄바꿈으로 끝난다) — 다른 용도의 서명과 섞이지 않게.
MANIFEST_DOMAIN = b"binu/ai-manifest/v1\n"
MANIFEST_KIND = "binu-ai-manifest"
PAYLOAD_MAX_CHARS = 16384
# sig 는 정확히 64바이트(base64 88자)여야 한다. 여기서는 디코드 전에 터무니없이 긴 값만 거른다.
SIG_MAX_CHARS = 256
ED25519_SIG_LEN = 64
# 앱(JS)의 안전한 정수 끝.
SEQ_MAX = 2**53 - 1
N_CTX_MIN, N_CTX_MAX = 2048, 8192

KID_PATTERN = r"^[a-z0-9][a-z0-9-]{0,31}$"
SHA256_PATTERN = r"^[0-9a-f]{64}$"
_PUB_HEX_PATTERN = r"^[0-9a-f]{64}$"

MODEL_STAGES = frozenset({"pretrained", "sft"})
MODEL_TEMPLATES = frozenset({"teacher-fewshot-v1", "student-v1", "student-ep"})
MODEL_TASKS = frozenset({"v1", "ep", "pol"})


def ai_manifest_public_keys() -> dict[str, str]:
    """``{kid: 공개키 hex}``. env 가 있으면 그것이 이긴다(빈 값이면 어떤 봉투도 받지 않는다)."""
    raw = os.getenv("BINU_AI_MANIFEST_KEYS")
    if raw is None:
        return dict(AI_MANIFEST_PUBLIC_KEYS)
    keys: dict[str, str] = {}
    for entry in raw.split(","):
        if not entry.strip():
            continue
        kid, sep, pub_hex = entry.partition(":")
        kid, pub_hex = kid.strip(), pub_hex.strip().lower()
        if not sep or not _full(KID_PATTERN, kid) or not _full(_PUB_HEX_PATTERN, pub_hex):
            logger.warning("BINU_AI_MANIFEST_KEYS 항목 하나를 건너뜁니다(형식: kid:64자리 hex)")
            continue
        keys[kid] = pub_hex
    return keys


def _full(pattern: str, value: object) -> bool:
    # fullmatch: `$` 가 끝 줄바꿈 앞에서 맞는 구멍을 막는다("abc\n" 거부).
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def _bad_envelope(what: str) -> NoReturn:
    raise HTTPException(status_code=422, detail=f"invalid manifest envelope: {what}")


def _bad_payload(what: str) -> NoReturn:
    raise HTTPException(status_code=422, detail=f"invalid manifest payload: {what}")


def _canonical_b64(value: str, field: str) -> bytes:
    """표준 base64(= 패딩) 이고, 다시 인코드하면 같은 문자열이어야 한다(공백 · urlsafe · 남는 = 거부)."""
    try:
        raw: bytes | None = base64.b64decode(value, validate=True)
    except ValueError:  # binascii.Error 포함 · ASCII 밖 문자도 ValueError
        raw = None
    if raw is None or base64.b64encode(raw).decode("ascii") != value:
        _bad_envelope(f"{field} is not canonical base64")
    return raw


def _reject_constant(name: str) -> NoReturn:
    raise ValueError(f"non-finite number {name}")


def _is_int(value: object) -> bool:
    # bool 은 int 의 하위형이라 따로 막는다. 1.0 같은 float 도 받지 않는다.
    return type(value) is int


def _is_finite_number(value: object) -> bool:
    return type(value) is int or (type(value) is float and math.isfinite(value))


def validate_manifest_payload(obj: object) -> dict[str, Any]:
    """payload 규칙(앱 · 서명기와 같다). 모르는 키는 무시하고, 빠진 필수 키는 거부한다."""
    if not isinstance(obj, dict):
        _bad_payload("not a JSON object")
    if obj.get("kind") != MANIFEST_KIND:
        _bad_payload("kind")
    seq = obj.get("seq")
    if not _is_int(seq) or not 1 <= seq <= SEQ_MAX:
        _bad_payload("seq")

    model = obj.get("model")
    if not isinstance(model, dict):
        _bad_payload("model")
    if not _full(MODEL_ID_PATTERN, model.get("id")):
        _bad_payload("model.id")
    stage = model.get("stage")
    if not isinstance(stage, str) or stage not in MODEL_STAGES:
        _bad_payload("model.stage")
    template = model.get("template")
    if not isinstance(template, str) or template not in MODEL_TEMPLATES:
        _bad_payload("model.template")
    tasks = model.get("tasks")
    if (
        not isinstance(tasks, list)
        or not tasks
        or not all(isinstance(t, str) for t in tasks)
        or len(set(tasks)) != len(tasks)
        or not set(tasks) <= MODEL_TASKS
    ):
        _bad_payload("model.tasks")
    size = model.get("bytes")
    if not _is_int(size) or not 1 <= size <= AI_MODEL_MAX_BYTES:
        _bad_payload("model.bytes")
    if not _full(MD5_PATTERN, model.get("md5")):
        _bad_payload("model.md5")
    if not _full(SHA256_PATTERN, model.get("sha256")):
        _bad_payload("model.sha256")
    n_ctx = model.get("nCtx")
    if not _is_int(n_ctx) or not N_CTX_MIN <= n_ctx <= N_CTX_MAX:
        _bad_payload("model.nCtx")
    theta = model.get("theta")
    if not isinstance(theta, dict):
        _bad_payload("model.theta")
    for name in ("confirm", "context"):
        value = theta.get(name)
        if not _is_finite_number(value) or not 0 <= value <= 1:
            _bad_payload(f"model.theta.{name}")

    # policy 는 없어도 된다. 키가 있으면(null 포함) 규칙을 다 지켜야 한다.
    if "policy" in obj:
        policy = obj["policy"]
        if not isinstance(policy, dict):
            _bad_payload("policy")
        tau = policy.get("tau")
        if not _is_finite_number(tau) or not 0 < tau < 1:
            _bad_payload("policy.tau")
        if not _full(MODEL_ID_PATTERN, policy.get("embedding")):
            _bad_payload("policy.embedding")
    return obj


def verify_manifest_envelope(envelope: object) -> tuple[dict[str, Any], dict[str, Any]]:
    """봉투 검증 → (저장할 봉투 네 키, 검증한 payload). 틀리면 422.

    순서: 모양 · 크기 → kid → base64 · 서명 길이 → 서명 → payload. payload JSON 은 서명이 맞은 뒤에만 읽는다.
    """
    if not isinstance(envelope, dict):
        _bad_envelope("not an object")
    version, kid = envelope.get("v"), envelope.get("kid")
    payload, sig = envelope.get("payload"), envelope.get("sig")
    if not _is_int(version) or version != 1:
        _bad_envelope("v must be 1")
    if not _full(KID_PATTERN, kid):
        _bad_envelope("kid")
    if not isinstance(payload, str) or len(payload) > PAYLOAD_MAX_CHARS:
        _bad_envelope("payload")
    if not isinstance(sig, str) or len(sig) > SIG_MAX_CHARS:
        _bad_envelope("sig")

    pub_hex = ai_manifest_public_keys().get(kid)
    if pub_hex is None:
        raise HTTPException(status_code=422, detail="unknown manifest kid")

    payload_bytes = _canonical_b64(payload, "payload")
    sig_bytes = _canonical_b64(sig, "sig")
    if len(sig_bytes) != ED25519_SIG_LEN:
        _bad_envelope("sig must be 64 bytes")

    try:
        Ed25519PublicKey.from_public_bytes(bytes.fromhex(pub_hex)).verify(
            sig_bytes, MANIFEST_DOMAIN + payload_bytes
        )
    except (InvalidSignature, ValueError):
        raise HTTPException(status_code=422, detail="bad signature") from None

    try:
        obj = json.loads(payload_bytes.decode("utf-8"), parse_constant=_reject_constant)
    except (ValueError, RecursionError):  # UnicodeDecodeError · JSONDecodeError 포함
        obj = None  # 아래 검증이 "not a JSON object" 로 거부한다
    parsed = validate_manifest_payload(obj)
    return {"v": 1, "kid": kid, "payload": payload, "sig": sig}, parsed


async def _max_seq() -> int | None:
    async with get_db() as db:
        return (await db.execute(select(func.max(AiModelManifest.seq)))).scalar()


def _stored_model(envelope_text: str) -> dict[str, Any] | None:
    """저장한 봉투의 payload.model — 올릴 때 검증한 값이라 깨졌을 리 없지만, 깨졌으면 None."""
    try:
        payload = json.loads(base64.b64decode(json.loads(envelope_text)["payload"]))
        model = payload["model"]
    except (ValueError, KeyError, TypeError):
        return None
    return model if isinstance(model, dict) else None


def _same_file(a: dict[str, Any], b: dict[str, Any]) -> bool:
    return all(a.get(key) == b.get(key) for key in ("bytes", "md5", "sha256"))


def _seq_conflict(current_seq: int | None) -> HTTPException:
    return HTTPException(
        status_code=409,
        detail={"message": "seq must be greater than the current seq", "current_seq": current_seq},
    )


async def current_manifest_envelope() -> dict[str, Any]:
    """지금 봉투(seq 가 가장 큰 행) — 저장한 그대로. 없으면 404."""
    async with get_db() as db:
        row = (
            await db.execute(select(AiModelManifest).order_by(AiModelManifest.seq.desc()).limit(1))
        ).scalar_one_or_none()
    if row is None:
        raise HTTPException(
            status_code=404,
            detail="No current AI model",
            headers={"Cache-Control": "no-store"},
        )
    return json.loads(row.envelope)


async def publish_manifest(username: str, envelope: object) -> dict[str, Any]:
    """봉투 올리기 — 검증 → seq 가 지금보다 커야(409) → 같은 model id 를 다른 파일로 다시 쓰지 않아야(422)
    → 가리키는 모델 파일이 준비돼 있고 같아야(422)."""
    _assert_uploader(username)
    stored, payload = verify_manifest_envelope(envelope)
    seq, model = payload["seq"], payload["model"]
    try:
        async with get_db() as db:
            current_seq = (await db.execute(select(func.max(AiModelManifest.seq)))).scalar()
            if current_seq is not None and seq <= current_seq:
                raise _seq_conflict(current_seq)
            # 앞서 올린 같은 id 의 매니페스트는 모두 같은 파일(크기 · md5 · sha256)이어야 한다 — 앱은 id 로
            # 받아 둔 파일을 알아보므로, 같은 id 를 다른 파일로 바꾸면 앱이 옛 파일을 새 모델로 쓴다.
            earlier = (
                await db.execute(
                    select(AiModelManifest.envelope).where(AiModelManifest.model_id == model["id"])
                )
            ).scalars()
            for text in earlier:
                prior = _stored_model(text)
                if prior is None:
                    # 같은 파일인지 알 수 없다 — 내보내지 않는다.
                    logger.warning("저장한 매니페스트를 읽지 못했습니다(model_id=%s)", model["id"])
                if prior is None or not _same_file(prior, model):
                    raise HTTPException(
                        status_code=422, detail="model id reused with a different file"
                    )
            file_row = (
                await db.execute(select(AiModel).where(AiModel.id == model["id"]))
            ).scalar_one_or_none()
            # 앱이 받을 파일이 아직 없거나 서명한 파일과 다르면 내보내지 않는다.
            if (
                file_row is None
                or file_row.status != "ready"
                or file_row.md5 != model["md5"]
                or file_row.size_bytes != model["bytes"]
            ):
                raise HTTPException(status_code=422, detail="model file not ready or differs")
            db.add(
                AiModelManifest(
                    seq=seq,
                    model_id=model["id"],
                    envelope=json.dumps(stored, sort_keys=True, separators=(",", ":")),
                    created_by=username,
                )
            )
            await db.flush()
    except IntegrityError:
        # 같은 seq 를 동시에 올렸다 — 먼저 들어간 쪽이 이긴다.
        raise _seq_conflict(await _max_seq()) from None
    return {"seq": seq, "model_id": model["id"]}
