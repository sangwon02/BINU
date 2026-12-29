/**
 * 서명된 ‘지금 AI 모델’ 매니페스트 확인 — 공유 규격 1~3절. 시험 키(시드 0x22×32)로 만든 B200 골든 값을 앱이 같게
 * 확인하는지, 어긋난 것은 모두 null 인지 본다. 운영 키는 시험 키와 섞이지 않는다.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

import { fromBase64, toBase64 } from '@/crypto/encoding';
import { DEFAULT_MODEL_ID, MODELS } from '@/features/assistant/engine/model-registry';
import {
  AI_MANIFEST_DOMAIN,
  AI_MANIFEST_KEYS,
  AI_MANIFEST_PAYLOAD_MAX,
  verifySignedManifest,
} from '@/features/assistant/engine/signed-manifest';

import golden from '../../fixtures/ai-manifest-golden.json';

const SEED = hexToBytes(golden.seed_hex);
const TEST_KEYS = { [golden.kid]: golden.public_hex };
const PROD_HEX = '4c3b7bed102b64c494229af3a71d3677ab6aff847eba317d4534be4a0b364358';

function signBytes(payload: Uint8Array, kid = golden.kid) {
  const domain = new TextEncoder().encode(AI_MANIFEST_DOMAIN);
  const message = new Uint8Array(domain.length + payload.length);
  message.set(domain);
  message.set(payload, domain.length);
  return { v: 1, kid, payload: toBase64(payload), sig: toBase64(ed25519.sign(message, SEED)) };
}

function signed(value: unknown) {
  return signBytes(new TextEncoder().encode(JSON.stringify(value)));
}

const verify = (raw: unknown) => verifySignedManifest(raw, TEST_KEYS);

/** 골든 payload 를 고쳐 쓸 바탕. */
function basePayload(): Record<string, unknown> & {
  model: Record<string, unknown> & { theta: Record<string, unknown> };
  policy: Record<string, unknown>;
} {
  return JSON.parse(golden.valid.payload_json);
}

describe('골든 값(B200 서명기와 같은 바이트)', () => {
  it('정상 봉투를 확인하고 모델 · τ 를 읽는다 — 파일 이름은 id + .gguf', () => {
    const m = verify(golden.valid.envelope);
    expect(m).not.toBeNull();
    expect(m!.seq).toBe(1763251200);
    expect(m!.spec).toEqual({
      id: 'student-pol2-q35-0.8b-q8_0',
      stage: 'sft',
      template: 'student-ep',
      tasks: ['ep', 'pol'],
      file: 'student-pol2-q35-0.8b-q8_0.gguf',
      bytes: 811843168,
      md5: '0123456789abcdef0123456789abcdef',
      sha256: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
      theta: { confirm: 0.5, context: 0.5 },
      nCtx: 2048,
    });
    expect(m!.policy).toEqual({ tau: 0.86, embedding: 'multilingual-e5-small-q8_0' });
    expect(m!.envelope).toEqual(golden.valid.envelope);
  });

  it('policy 가 없으면 null', () => {
    const m = verify(golden.valid_no_policy.envelope);
    expect(m?.spec.id).toBe('student-ep4-q35-0.8b-q8_0');
    expect(m?.seq).toBe(1763251300);
    expect(m?.policy).toBeNull();
  });

  it('payload 는 정렬된 JSON 의 ASCII 바이트 그대로다', () => {
    for (const c of [golden.valid, golden.valid_no_policy, golden.older_seq]) {
      expect(new TextDecoder().decode(fromBase64(c.envelope.payload))).toBe(c.payload_json);
    }
  });

  it('noble 로 DOMAIN || payload 를 시험 시드로 서명하면 골든 서명과 같다(Ed25519 는 결정적)', () => {
    expect(bytesToHex(ed25519.getPublicKey(SEED))).toBe(golden.public_hex);
    expect(new TextEncoder().encode(AI_MANIFEST_DOMAIN)).toHaveLength(20);
    expect(golden.domain).toBe(AI_MANIFEST_DOMAIN);
    for (const c of [golden.valid, golden.valid_no_policy, golden.older_seq]) {
      expect(signBytes(fromBase64(c.envelope.payload)).sig).toBe(c.envelope.sig);
    }
  });

  it('payload 를 고치면(서명은 그대로) null', () => {
    expect(verify(golden.tampered_payload)).toBeNull();
  });

  it('모르는 kid 면 null', () => {
    expect(verify(golden.unknown_kid)).toBeNull();
  });

  it('서명 한 비트만 바뀌어도 null', () => {
    const sig = fromBase64(golden.valid.envelope.sig);
    sig[10] ^= 1;
    expect(verify({ ...golden.valid.envelope, sig: toBase64(sig) })).toBeNull();
  });
});

describe('키', () => {
  it('운영 키 표에는 binu-ai-1 하나만 있고, 시험 키는 없다', () => {
    expect(AI_MANIFEST_KEYS).toEqual({ 'binu-ai-1': PROD_HEX });
    expect(Object.keys(AI_MANIFEST_KEYS)).not.toContain(golden.kid);
    expect(Object.values(AI_MANIFEST_KEYS)).not.toContain(golden.public_hex);
    expect(Object.isFrozen(AI_MANIFEST_KEYS)).toBe(true);
  });

  it('기본(운영 키)으로는 시험 키 매니페스트를 믿지 않는다 — kid 를 바꿔도', () => {
    expect(verifySignedManifest(golden.valid.envelope)).toBeNull();
    expect(verifySignedManifest({ ...golden.valid.envelope, kid: 'binu-ai-1' })).toBeNull();
  });

  it('표의 프로토타입 키(constructor · __proto__ 같은)는 키가 아니다', () => {
    expect(verify({ ...golden.valid.envelope, kid: 'constructor' })).toBeNull();
  });

  it('공개키 hex 가 깨졌으면 던지지 않고 null', () => {
    expect(verifySignedManifest(golden.valid.envelope, { 'test-1': 'zz' })).toBeNull();
    expect(verifySignedManifest(golden.valid.envelope, { 'test-1': 'ab'.repeat(31) })).toBeNull();
  });
});

describe('봉투 모양 · base64', () => {
  const env = golden.valid.envelope;

  it.each<[string, unknown]>([
    ['객체가 아니다', 'x'],
    ['null', null],
    ['배열', [env]],
    ['v 가 2', { ...env, v: 2 }],
    ['v 가 글자', { ...env, v: '1' }],
    ['v 가 없다', { kid: env.kid, payload: env.payload, sig: env.sig }],
    ['kid 대문자', { ...env, kid: 'Test-1' }],
    ['kid 33자', { ...env, kid: `a${'b'.repeat(32)}` }],
    ['kid 가 -로 시작', { ...env, kid: '-test' }],
    ['payload 가 숫자', { ...env, payload: 1 }],
    ['payload 가 빈 글자', { ...env, payload: '' }],
    ['sig 가 없다', { v: 1, kid: env.kid, payload: env.payload }],
    ['sig 가 너무 길다', { ...env, sig: 'A'.repeat(200) }],
  ])('%s → null', (_name, raw) => {
    expect(verify(raw)).toBeNull();
  });

  it('payload 가 16384자를 넘으면 서명이 맞아도 null', () => {
    const big = { ...basePayload(), pad: 'x'.repeat(AI_MANIFEST_PAYLOAD_MAX) };
    const e = signed(big);
    expect(e.payload.length).toBeGreaterThan(AI_MANIFEST_PAYLOAD_MAX);
    expect(verify(e)).toBeNull();
  });

  it('모르는 봉투 키는 버리고 확인한다', () => {
    expect(verify({ ...env, note: 'x' })?.envelope).toEqual(env);
  });

  it.each<[string, string, 'payload' | 'sig']>([
    ['payload 의 = 채움을 뺐다', env.payload.replace(/=+$/, ''), 'payload'],
    ['payload 에 줄바꿈', `${env.payload.slice(0, 40)}\n${env.payload.slice(40)}`, 'payload'],
    ['payload 끝에 = 를 하나 더', `${env.payload}=`, 'payload'],
    ['sig 의 = 채움을 뺐다', env.sig.replace(/=+$/, ''), 'sig'],
    // 마지막 글자의 쓰지 않는 비트만 다르다 — 풀면 같은 64바이트다.
    ['sig 의 남는 비트가 0 이 아니다', env.sig.replace(/Cw==$/, 'Cx=='), 'sig'],
    ['sig 가 base64url', env.sig.replace(/\//g, '_'), 'sig'],
  ])('표준 base64 그대로가 아니면 null — %s', (_name, text, field) => {
    expect(text).not.toBe(env[field]);
    expect(verify({ ...env, [field]: text })).toBeNull();
  });

  it('남는 비트만 다른 sig 도 풀면 같은 바이트다(그래서 다시 인코딩해 비교한다)', () => {
    expect(fromBase64(env.sig.replace(/Cw==$/, 'Cx=='))).toEqual(fromBase64(env.sig));
  });

  it('서명이 64바이트가 아니면 null', () => {
    const sig = fromBase64(env.sig);
    expect(verify({ ...env, sig: toBase64(sig.slice(0, 63)) })).toBeNull();
    expect(verify({ ...env, sig: toBase64(new Uint8Array([...sig, 0])) })).toBeNull();
  });
});

describe('서명이 맞은 뒤 — 글자 · JSON', () => {
  it('UTF-8 이 깨졌으면 null(엄격하게 읽는다)', () => {
    const bytes = new TextEncoder().encode(golden.valid.payload_json);
    const broken = new Uint8Array([...bytes.slice(0, -1), 0xff, 0x7d]);
    expect(verify(signBytes(broken))).toBeNull();
  });

  it('JSON 이 아니거나 객체가 아니면 null', () => {
    expect(verify(signBytes(new TextEncoder().encode('{"kind":')))).toBeNull();
    expect(verify(signed([basePayload()]))).toBeNull();
    expect(verify(signed('binu-ai-manifest'))).toBeNull();
  });

  it('시험 시드로 다시 서명한 골든 payload 는 확인된다(아래 규칙 시험의 바탕)', () => {
    expect(verify(signed(basePayload()))?.spec.id).toBe('student-pol2-q35-0.8b-q8_0');
  });
});

describe('payload 규칙(규격 2절) — 하나라도 어긋나면 거절', () => {
  type Mutate = (p: ReturnType<typeof basePayload>) => void;
  const cases: [string, Mutate][] = [
    ['kind 가 다르다', (p) => (p.kind = 'binu-ai-manifest-v2')],
    ['kind 가 없다', (p) => delete p.kind],
    ['seq 0', (p) => (p.seq = 0)],
    ['seq 음수', (p) => (p.seq = -5)],
    ['seq 소수', (p) => (p.seq = 1.5)],
    ['seq 2^53(안전한 정수 밖)', (p) => (p.seq = 2 ** 53)],
    ['seq 글자', (p) => (p.seq = '1763251200')],
    ['seq 없음', (p) => delete p.seq],
    ['model 없음', (p) => delete (p as Record<string, unknown>).model],
    ['model 이 배열', (p) => (p.model = [] as unknown as typeof p.model)],
    ['id 대문자', (p) => (p.model.id = 'Student-pol2')],
    ['id 가 .으로 시작', (p) => (p.model.id = '.hidden')],
    ['id 에 /', (p) => (p.model.id = 'a/b')],
    ['id 에 공백', (p) => (p.model.id = 'a b')],
    ['id 빈 글자', (p) => (p.model.id = '')],
    ['id 65자', (p) => (p.model.id = `a${'b'.repeat(64)}`)],
    ['id 끝에 줄바꿈', (p) => (p.model.id = 'student\n')],
    ['id 없음', (p) => delete p.model.id],
    ['stage none', (p) => (p.model.stage = 'none')],
    ['stage 없음', (p) => delete p.model.stage],
    ['template 모름', (p) => (p.model.template = 'student-ep2')],
    ['template 없음', (p) => delete p.model.template],
    ['tasks 빈 배열', (p) => (p.model.tasks = [])],
    ['tasks 겹침', (p) => (p.model.tasks = ['ep', 'ep'])],
    ['tasks 모름', (p) => (p.model.tasks = ['ep', 'ocr'])],
    ['tasks 가 글자', (p) => (p.model.tasks = 'ep')],
    ['tasks 없음', (p) => delete p.model.tasks],
    ['bytes 0', (p) => (p.model.bytes = 0)],
    ['bytes 4GiB 넘음', (p) => (p.model.bytes = 4 * 1024 ** 3 + 1)],
    ['bytes 소수', (p) => (p.model.bytes = 10.5)],
    ['bytes 없음', (p) => delete p.model.bytes],
    ['md5 대문자', (p) => (p.model.md5 = '0123456789ABCDEF0123456789ABCDEF')],
    ['md5 31자', (p) => (p.model.md5 = '0123456789abcdef0123456789abcde')],
    ['md5 없음', (p) => delete p.model.md5],
    ['sha256 63자', (p) => (p.model.sha256 = 'a'.repeat(63))],
    ['sha256 hex 아님', (p) => (p.model.sha256 = 'g'.repeat(64))],
    ['sha256 없음', (p) => delete p.model.sha256],
    ['nCtx 2047', (p) => (p.model.nCtx = 2047)],
    ['nCtx 8193', (p) => (p.model.nCtx = 8193)],
    ['nCtx 소수', (p) => (p.model.nCtx = 2048.5)],
    ['nCtx 없음', (p) => delete p.model.nCtx],
    ['theta 없음', (p) => delete (p.model as Record<string, unknown>).theta],
    ['theta.confirm 음수', (p) => (p.model.theta.confirm = -0.01)],
    ['theta.confirm 1 넘음', (p) => (p.model.theta.confirm = 1.01)],
    ['theta.context 글자', (p) => (p.model.theta.context = '0.5')],
    ['theta.context 없음', (p) => delete p.model.theta.context],
    ['policy null', (p) => (p.policy = null as unknown as typeof p.policy)],
    ['policy.tau 0', (p) => (p.policy.tau = 0)],
    ['policy.tau 1', (p) => (p.policy.tau = 1)],
    ['policy.tau 글자', (p) => (p.policy.tau = '0.8')],
    ['policy.tau 없음', (p) => delete p.policy.tau],
    ['policy.embedding 대문자', (p) => (p.policy.embedding = 'E5')],
    ['policy.embedding 없음', (p) => delete p.policy.embedding],
  ];

  it.each(cases)('%s', (_name, mutate) => {
    const p = basePayload();
    mutate(p);
    expect(verify(signed(p))).toBeNull();
  });

  it.each<[string, Mutate]>([
    ['bytes 딱 4GiB', (p) => (p.model.bytes = 4 * 1024 ** 3)],
    ['bytes 1', (p) => (p.model.bytes = 1)],
    ['nCtx 8192', (p) => (p.model.nCtx = 8192)],
    ['theta 0 · 1', (p) => (p.model.theta = { confirm: 0, context: 1 })],
    ['seq 가장 큰 안전한 정수', (p) => (p.seq = Number.MAX_SAFE_INTEGER)],
    ['seq 1', (p) => (p.seq = 1)],
    ['tasks v1 하나', (p) => (p.model.tasks = ['v1'])],
    [
      'template · stage 다른 값',
      (p) => Object.assign(p.model, { template: 'teacher-fewshot-v1', stage: 'pretrained' }),
    ],
    ['policy 없음', (p) => delete (p as Record<string, unknown>).policy],
    ['모르는 키(앞으로 늘 수 있다)', (p) => Object.assign(p, { future: { x: 1 } })],
    ['model 안의 모르는 키', (p) => Object.assign(p.model, { url: 'https://evil.example/x.gguf' })],
    ['id 에 . _ -', (p) => (p.model.id = 'a.b_c-d')],
    ['id 64자', (p) => (p.model.id = `a${'b'.repeat(63)}`)],
  ])('받는다 — %s', (_name, mutate) => {
    const p = basePayload();
    mutate(p);
    expect(verify(signed(p))).not.toBeNull();
  });

  it('모르는 키는 모델 정보에 실리지 않는다', () => {
    const p = basePayload();
    Object.assign(p.model, { url: 'https://evil.example/x.gguf', file: '../../etc/passwd' });
    const m = verify(signed(p));
    expect(m?.spec.file).toBe('student-pol2-q35-0.8b-q8_0.gguf');
    expect(m?.spec).not.toHaveProperty('url');
  });

  it("id 가 'constructor' 여도 앱 안 목록의 프로토타입과 섞이지 않는다", () => {
    const p = basePayload();
    p.model.id = 'constructor';
    const m = verify(signed(p));
    expect(m?.spec.id).toBe('constructor');
    expect(m?.spec.file).toBe('constructor.gguf');
  });
});

describe('앱 안 목록(MODELS)에 있는 id — 그 항목과 같아야 한다', () => {
  const known = MODELS[DEFAULT_MODEL_ID];
  function pointing(changes: Record<string, unknown> = {}) {
    const p = basePayload();
    p.model = {
      id: known.id,
      stage: known.stage,
      template: known.template,
      tasks: [...(known.tasks ?? ['v1'])],
      bytes: known.bytes,
      md5: known.md5,
      sha256: known.sha256,
      nCtx: known.nCtx,
      theta: { ...known.theta },
      ...changes,
    };
    return signed(p);
  }

  it('같으면 받고, 앱 안 항목을 그대로 쓴다', () => {
    expect(verify(pointing())?.spec).toBe(known);
  });

  it('판정 순서만 다르면 같은 것으로 본다', () => {
    const pol1 = MODELS['student-pol1-q35-0.8b-q8_0'];
    const p = basePayload();
    p.model = {
      id: pol1.id,
      stage: pol1.stage,
      template: pol1.template,
      tasks: ['pol', 'ep'],
      bytes: pol1.bytes,
      md5: pol1.md5,
      sha256: pol1.sha256,
      nCtx: pol1.nCtx,
      theta: { ...pol1.theta },
    };
    expect(verify(signed(p))?.spec).toBe(pol1);
  });

  it.each<[string, Record<string, unknown>]>([
    ['크기', { bytes: known.bytes + 1 }],
    ['md5', { md5: 'f'.repeat(32) }],
    ['sha256', { sha256: 'f'.repeat(64) }],
    ['템플릿', { template: 'student-v1' }],
    ['단계', { stage: 'pretrained' }],
    ['판정', { tasks: ['ep', 'pol'] }],
  ])('%s 이 다르면 거절 — 아는 id 를 몰래 다른 파일로 바꾸지 못한다', (_name, changes) => {
    expect(verify(pointing(changes))).toBeNull();
  });

  it('주입한 목록으로도 같은 규칙', () => {
    const e = pointing();
    expect(verifySignedManifest(e, TEST_KEYS, {})?.spec).not.toBe(known);
    expect(
      verifySignedManifest(e, TEST_KEYS, { [known.id]: { ...known, md5: '0'.repeat(32) } }),
    ).toBeNull();
  });
});
