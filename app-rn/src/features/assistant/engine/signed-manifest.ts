import { ed25519 } from '@noble/curves/ed25519.js';
import { hexToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';

import { fromBase64, toBase64 } from '@/crypto/encoding';

import {
  MODELS,
  modelTasks,
  type ModelSpec,
  type ModelTask,
  type PromptTemplate,
} from './model-registry';

/**
 * 서명된 ‘지금 AI 모델’ 매니페스트 — 확인만 한다(저장 · 네트워크 없음). 공유 규격 1~3절.
 *
 * 서버는 매니페스트를 저장해 돌려줄 뿐이고, 서명은 B200 에만 있는 Ed25519 키로 오프라인에서 한다. 앱은 여기 박아 둔
 * 공개키로 확인된 것만 믿는다 — 서버가 뚫려도 우리가 서명하지 않은 모델을 휴대폰이 받지 않게.
 *
 * - 서명하는 바이트 = `binu/ai-manifest/v1\n`(20바이트) + payload 바이트. 순수 Ed25519(ctx · ph 없음), 엄격 검증
 *   (`zip215: false` — Python `cryptography` 와 같은 범위만 받는다).
 * - base64 는 표준 알파벳 + `=` 채움이고, 다시 인코딩해 같은 글자여야 한다(같은 바이트를 다른 글자로 쓰지 못하게).
 * - 서명이 맞은 뒤에만 UTF-8(엄격)로 읽고 JSON 을 푼다. 어긋나면 무엇이든 null — 확인하지 않은 값으로 넘어가지 않는다.
 */

/** 서명하는 바이트 앞에 붙는 글자 — 같은 키를 다른 데 쓰더라도 서로 섞이지 않게. */
export const AI_MANIFEST_DOMAIN = 'binu/ai-manifest/v1\n';

/** `payload` 글자 수 한도. */
export const AI_MANIFEST_PAYLOAD_MAX = 16384;

/** 키 id → 공개키(hex, 32바이트). */
export type ManifestKeys = Readonly<Record<string, string>>;

/**
 * 앱이 믿는 공개키 — 운영 키 하나(대기 키를 더할 수 있게 표). 시험 키(`test-1`)는 절대 넣지 않는다. 비밀 시드는 B200
 * `~/.config/binu-ai/model_manifest_ed25519.key` 에만 있다.
 */
export const AI_MANIFEST_KEYS: ManifestKeys = Object.freeze({
  'binu-ai-1': '4c3b7bed102b64c494229af3a71d3677ab6aff847eba317d4534be4a0b364358',
});

/** 서버 `MODEL_ID_PATTERN` 과 같다 — 파일 이름은 `id + '.gguf'` 로 앱이 만든다. */
export const MANIFEST_MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const KID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MD5_PATTERN = /^[0-9a-f]{32}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
/** 64바이트 서명의 base64 는 88자 — 풀기 전에 터무니없이 긴 글자를 거른다. */
const SIG_TEXT_MAX = 128;
const MODEL_BYTES_MAX = 4 * 1024 ** 3;

const STAGES = ['pretrained', 'sft'] as const satisfies readonly ModelSpec['stage'][];
const TEMPLATES = [
  'teacher-fewshot-v1',
  'student-v1',
  'student-ep',
] as const satisfies readonly PromptTemplate[];
const TASKS = ['v1', 'ep', 'pol'] as const satisfies readonly ModelTask[];

/** 봉투 — `payload` · `sig` 는 서버에게 불투명한 글자다. 모르는 키는 버린다. */
export const signedManifestEnvelopeSchema = z.object({
  v: z.literal(1),
  kid: z.string().regex(KID_PATTERN),
  payload: z.string().min(1).max(AI_MANIFEST_PAYLOAD_MAX),
  sig: z.string().min(1).max(SIG_TEXT_MAX),
});

export type SignedManifestEnvelope = z.infer<typeof signedManifestEnvelopeSchema>;

const unitSchema = z.number().min(0).max(1);

/** payload — 규격 2절(앱 · 서버 · 서명기가 같은 검사). 모르는 키는 버리고(앞으로 늘 수 있게), 빠진 키는 거절. */
const manifestPayloadSchema = z.object({
  kind: z.literal('binu-ai-manifest'),
  seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  model: z.object({
    id: z.string().regex(MANIFEST_MODEL_ID_PATTERN),
    stage: z.enum(STAGES),
    template: z.enum(TEMPLATES),
    tasks: z
      .array(z.enum(TASKS))
      .min(1)
      .refine((tasks) => new Set(tasks).size === tasks.length),
    bytes: z.number().int().min(1).max(MODEL_BYTES_MAX),
    md5: z.string().regex(MD5_PATTERN),
    sha256: z.string().regex(SHA256_PATTERN),
    nCtx: z.number().int().min(2048).max(8192),
    theta: z.object({ confirm: unitSchema, context: unitSchema }),
  }),
  policy: z
    .object({
      tau: z.number().gt(0).lt(1),
      embedding: z.string().regex(MANIFEST_MODEL_ID_PATTERN),
    })
    .optional(),
});

/** 보안 파일 검사의 τ — 그 τ 를 정한 카드 검색 모델과 함께 온다. */
export interface ManifestPolicy {
  tau: number;
  embedding: string;
}

/** 확인을 마친 매니페스트. */
export interface VerifiedManifest {
  /** 받은 그대로의 봉투(모르는 키만 뺀) — 저장했다 켤 때 다시 확인한다. */
  envelope: SignedManifestEnvelope;
  seq: number;
  /** 판정 모델 — 앱 안 목록에 있는 id 면 그 항목 그대로. */
  spec: ModelSpec;
  policy: ManifestPolicy | null;
}

const DOMAIN_BYTES = new TextEncoder().encode(AI_MANIFEST_DOMAIN);

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** 표준 base64 를 풀되, 다시 인코딩해 같은 글자일 때만 — 아니면 null. */
function canonicalBase64(text: string): Uint8Array | null {
  try {
    const bytes = fromBase64(text);
    return toBase64(bytes) === text ? bytes : null;
  } catch {
    return null;
  }
}

function sameTasks(a: readonly ModelTask[], b: readonly ModelTask[]): boolean {
  return a.length === b.length && a.every((t) => b.includes(t));
}

/**
 * 봉투를 확인하고 payload 를 읽는다 — 어긋나면 null. `keys` · `compiled` 는 시험에서 바꿔 끼운다.
 *
 * 앱 안 목록(`MODELS`)에 있는 id 면 크기 · md5 · sha256 · 템플릿 · 단계 · 판정이 그 항목과 같아야 한다(아는 id 를
 * 몰래 다른 파일로 바꾸지 못하게). 같으면 앱 안 항목을 그대로 쓴다.
 */
export function verifySignedManifest(
  raw: unknown,
  keys: ManifestKeys = AI_MANIFEST_KEYS,
  compiled: Readonly<Record<string, ModelSpec>> = MODELS,
): VerifiedManifest | null {
  const parsed = signedManifestEnvelopeSchema.safeParse(raw);
  if (!parsed.success) return null;
  const envelope = parsed.data;
  if (!hasOwn(keys, envelope.kid)) return null;
  const pubHex = keys[envelope.kid];
  const payload = canonicalBase64(envelope.payload);
  const sig = canonicalBase64(envelope.sig);
  if (payload === null || sig === null || sig.length !== 64) return null;

  const message = new Uint8Array(DOMAIN_BYTES.length + payload.length);
  message.set(DOMAIN_BYTES);
  message.set(payload, DOMAIN_BYTES.length);
  let ok = false;
  try {
    ok = ed25519.verify(sig, message, hexToBytes(pubHex), { zip215: false });
  } catch {
    ok = false;
  }
  if (!ok) return null;

  // 서명이 맞은 뒤에만 읽는다.
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload));
  } catch {
    return null;
  }
  const body = manifestPayloadSchema.safeParse(value);
  if (!body.success) return null;
  const { seq, model, policy } = body.data;

  let spec: ModelSpec;
  if (hasOwn(compiled, model.id)) {
    const known = compiled[model.id];
    const same =
      known.bytes === model.bytes &&
      known.md5 === model.md5 &&
      known.sha256 === model.sha256 &&
      known.template === model.template &&
      known.stage === model.stage &&
      sameTasks(modelTasks(known), model.tasks);
    if (!same) return null;
    spec = known;
  } else {
    spec = {
      id: model.id,
      stage: model.stage,
      template: model.template,
      tasks: [...model.tasks],
      file: `${model.id}.gguf`,
      bytes: model.bytes,
      md5: model.md5,
      sha256: model.sha256,
      theta: { confirm: model.theta.confirm, context: model.theta.context },
      nCtx: model.nCtx,
    };
  }
  return {
    envelope,
    seq,
    spec,
    policy: policy ? { tau: policy.tau, embedding: policy.embedding } : null,
  };
}
