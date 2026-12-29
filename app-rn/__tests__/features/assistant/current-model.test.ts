/**
 * 지금 AI 모델(서명된 매니페스트) — 받아들이는 규칙(seq · 같은 seq), 앞서 쓰던 모델 2개, 기기에 남기고 다시 확인하기,
 * 서버에 묻기(로그인 · 10분 간격 · 404 · 망 오류), 레지스트리(`modelSpec()`) 바꾸기, 보안 파일 τ.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { hexToBytes } from '@noble/hashes/utils.js';

import { ApiRequestError } from '@/api/client';
import { endpoints, publicPaths } from '@/api/endpoints';
import { toBase64 } from '@/crypto/encoding';
import {
  CurrentModel,
  MANIFEST_MIN_SEQ,
  MANIFEST_SYNC_INTERVAL_MS,
  fetchCurrentManifest,
  type ManifestStorage,
} from '@/features/assistant/engine/current-model';
import {
  DEFAULT_MODEL_ID,
  MODELS,
  isOlderModel,
  knownModelSpecs,
  modelOfferKey,
  modelSpec,
  setRuntimeModels,
} from '@/features/assistant/engine/model-registry';
import { AI_MANIFEST_DOMAIN } from '@/features/assistant/engine/signed-manifest';
import { POLICY_TAU } from '@/features/policy/retrieval/retrieve';

import golden from '../../fixtures/ai-manifest-golden.json';

const mockRequest = jest.fn();
jest.mock('@/api/client', () => ({
  ...jest.requireActual('@/api/client'),
  apiClient: { request: (...a: unknown[]) => mockRequest(...a) },
}));

const SEED = hexToBytes(golden.seed_hex);
const TEST_KEYS = { [golden.kid]: golden.public_hex };
const POL2 = 'student-pol2-q35-0.8b-q8_0';
const EP4 = 'student-ep4-q35-0.8b-q8_0';

function signed(value: unknown) {
  const payload = new TextEncoder().encode(JSON.stringify(value));
  const domain = new TextEncoder().encode(AI_MANIFEST_DOMAIN);
  const message = new Uint8Array(domain.length + payload.length);
  message.set(domain);
  message.set(payload, domain.length);
  return {
    v: 1,
    kid: golden.kid,
    payload: toBase64(payload),
    sig: toBase64(ed25519.sign(message, SEED)),
  };
}

/** 골든 payload 에서 id · seq · τ (· 파일 정보)만 바꾼 매니페스트. */
function manifest(opts: {
  id?: string;
  seq: number;
  tau?: number;
  embedding?: string;
  file?: { bytes?: number; md5?: string; sha256?: string };
}) {
  const p = JSON.parse(golden.valid.payload_json);
  p.seq = opts.seq;
  if (opts.id) p.model.id = opts.id;
  if (opts.tau !== undefined) p.policy.tau = opts.tau;
  if (opts.embedding !== undefined) p.policy.embedding = opts.embedding;
  Object.assign(p.model, opts.file);
  return signed(p);
}

class MemoryStorage implements ManifestStorage {
  readonly values = new Map<string, string>();
  getString(key: string) {
    return this.values.get(key);
  }
  set(key: string, value: string) {
    this.values.set(key, value);
  }
}

function make(
  opts: {
    storage?: ManifestStorage | null;
    keys?: Record<string, string>;
    fetchManifest?: () => Promise<unknown>;
    loggedIn?: () => boolean;
    now?: () => number;
    registry?: boolean;
    /** 기본 0 — 골든 seq 는 앱 안 바닥보다 옛것이다. null 이면 앱 안 바닥(`MANIFEST_MIN_SEQ`). */
    minSeq?: number | null;
  } = {},
) {
  const onChange = jest.fn();
  const storage = opts.storage === undefined ? new MemoryStorage() : opts.storage;
  const minSeq = opts.minSeq === undefined ? 0 : opts.minSeq;
  const cm = new CurrentModel({
    storage,
    keys: opts.keys ?? TEST_KEYS,
    ...(minSeq !== null && { minSeq }),
    ...(opts.fetchManifest && { fetchManifest: opts.fetchManifest }),
    loggedIn: opts.loggedIn ?? (() => true),
    ...(opts.now && { now: opts.now }),
    onChange: (models) => {
      onChange(models);
      if (opts.registry) setRuntimeModels(models);
    },
  });
  return { cm, onChange, storage };
}

afterEach(() => {
  setRuntimeModels({ current: null, previous: [] });
  mockRequest.mockReset();
});

describe('받아들이기', () => {
  it('처음 받은 확인된 매니페스트는 받아들인다 — 켤 때 한 번, 바뀔 때 한 번 알린다', () => {
    const { cm, onChange } = make();
    expect(onChange).toHaveBeenCalledWith({ current: null, previous: [], seq: null, firstSeq: {} });
    expect(cm.accept(golden.valid.envelope)).toBe('applied');
    expect(cm.manifest()?.seq).toBe(1763251200);
    expect(cm.models().current?.id).toBe(POL2);
    expect(cm.models().previous).toEqual([]);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('같은 seq 에 같은 payload 는 그대로(알리지 않는다)', () => {
    const { cm, onChange } = make();
    cm.accept(golden.valid.envelope);
    expect(cm.accept({ ...golden.valid.envelope })).toBe('same');
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('같은 seq 에 다른 내용은 거절 — 지금 것을 지킨다', () => {
    const { cm } = make();
    cm.accept(golden.valid.envelope);
    expect(cm.accept(manifest({ seq: 1763251200, tau: 0.9 }))).toBe('rejected');
    expect(cm.policy()?.tau).toBe(0.86);
  });

  it('더 옛 seq(되돌리기)는 거절', () => {
    const { cm, onChange } = make();
    cm.accept(golden.valid_no_policy.envelope);
    expect(cm.accept(golden.older_seq.envelope)).toBe('rejected');
    expect(cm.accept(golden.valid.envelope)).toBe('rejected');
    expect(cm.models().current?.id).toBe(EP4);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('서명이 틀리거나 모르는 kid 면 거절하고 아무것도 남기지 않는다', () => {
    const { cm, storage } = make();
    expect(cm.accept(golden.tampered_payload)).toBe('rejected');
    expect(cm.accept(golden.unknown_kid)).toBe('rejected');
    expect(cm.accept({ hello: 'world' })).toBe('rejected');
    expect(cm.manifest()).toBeNull();
    expect((storage as MemoryStorage).values.size).toBe(0);
  });

  it('새 seq 면 지금 모델은 앞서 쓰던 모델로 — 다른 모델 2개까지, 새것부터', () => {
    const { cm } = make();
    cm.accept(manifest({ id: 'model-a', seq: 10 }));
    cm.accept(manifest({ id: 'model-b', seq: 20 }));
    expect(cm.models().previous.map((s) => s.id)).toEqual(['model-a']);
    cm.accept(manifest({ id: 'model-c', seq: 30 }));
    cm.accept(manifest({ id: 'model-d', seq: 40 }));
    expect(cm.models().current?.id).toBe('model-d');
    expect(cm.models().previous.map((s) => s.id)).toEqual(['model-c', 'model-b']);
  });

  it('같은 모델의 새 seq(τ 만 바뀜)는 앞서 쓰던 모델을 늘리지 않는다', () => {
    const { cm } = make();
    cm.accept(manifest({ id: 'model-a', seq: 10 }));
    cm.accept(manifest({ id: 'model-b', seq: 20, tau: 0.8 }));
    cm.accept(manifest({ id: 'model-b', seq: 30, tau: 0.7 }));
    expect(cm.policy()?.tau).toBe(0.7);
    expect(cm.models().previous.map((s) => s.id)).toEqual(['model-a']);
  });

  it('앞서 쓰던 모델로 다시 바꾸면(새 seq) 앞서 쓰던 목록에서 뺀다', () => {
    const { cm } = make();
    cm.accept(manifest({ id: 'model-a', seq: 10 }));
    cm.accept(manifest({ id: 'model-b', seq: 20 }));
    cm.accept(manifest({ id: 'model-a', seq: 30 }));
    expect(cm.models().current?.id).toBe('model-a');
    expect(cm.models().previous.map((s) => s.id)).toEqual(['model-b']);
  });
});

describe('앱 안 바닥(MANIFEST_MIN_SEQ)', () => {
  it('이 빌드를 만든 날(2026-11-15T15:00Z)의 seq', () => {
    expect(new Date(MANIFEST_MIN_SEQ * 1000).toISOString()).toBe('2026-11-15T15:00:00.000Z');
  });

  it('바닥보다 옛 seq 는 처음 설치한 기기에서도 거절 — 바닥과 같은 seq 부터 받는다', () => {
    const { cm, storage } = make({ minSeq: null });
    expect(cm.accept(golden.valid.envelope)).toBe('rejected');
    expect(cm.accept(manifest({ seq: MANIFEST_MIN_SEQ - 1 }))).toBe('rejected');
    expect(cm.manifest()).toBeNull();
    expect((storage as MemoryStorage).values.size).toBe(0);
    expect(cm.accept(manifest({ seq: MANIFEST_MIN_SEQ }))).toBe('applied');
    expect(cm.manifest()?.seq).toBe(MANIFEST_MIN_SEQ);
  });

  it('바닥은 끼워 바꿀 수 있다', () => {
    const { cm } = make({ minSeq: 20 });
    expect(cm.accept(manifest({ seq: 19 }))).toBe('rejected');
    expect(cm.accept(manifest({ seq: 20 }))).toBe('applied');
  });
});

describe('아는 매니페스트 모델의 id 를 다른 파일로 다시 쓰기', () => {
  it.each<[string, { bytes?: number; md5?: string; sha256?: string }]>([
    ['크기', { bytes: 811843169 }],
    ['md5', { md5: 'f'.repeat(32) }],
    ['sha256', { sha256: 'f'.repeat(64) }],
  ])('지금 모델과 %s 가 다르면 거절 — 지금 것을 지킨다', (_name, file) => {
    const { cm } = make();
    cm.accept(manifest({ id: 'model-a', seq: 10 }));
    expect(cm.accept(manifest({ id: 'model-a', seq: 20, file }))).toBe('rejected');
    expect(cm.manifest()?.seq).toBe(10);
  });

  it('앞서 쓰던 모델의 id 도 같다 — 같은 파일이면 새 seq 로 다시 내보낼 수 있다', () => {
    const { cm } = make();
    cm.accept(manifest({ id: 'model-a', seq: 10 }));
    cm.accept(manifest({ id: 'model-b', seq: 20 }));
    expect(cm.accept(manifest({ id: 'model-a', seq: 30, file: { md5: 'f'.repeat(32) } }))).toBe(
      'rejected',
    );
    expect(cm.models().current?.id).toBe('model-b');
    expect(cm.accept(manifest({ id: 'model-a', seq: 40, tau: 0.7 }))).toBe('applied');
    expect(cm.models().current?.id).toBe('model-a');
  });
});

describe('첫 seq — 모델의 나이', () => {
  /** 앱 안 ep3 를 가리키는 매니페스트(그 항목과 같은 파일 정보). */
  function pointingAtDefault(seq: number) {
    const known = MODELS[DEFAULT_MODEL_ID];
    const p = JSON.parse(golden.valid.payload_json);
    p.seq = seq;
    Object.assign(p.model, {
      id: known.id,
      tasks: known.tasks,
      bytes: known.bytes,
      md5: known.md5,
      sha256: known.sha256,
    });
    return signed(p);
  }

  it('처음 지금 모델이 된 seq 만 남긴다 — 되돌려 다시 내보내도 그대로, 앱 안 id 는 남기지 않는다', () => {
    const { cm, storage } = make();
    cm.accept(manifest({ id: 'model-a', seq: 10 }));
    cm.accept(manifest({ id: 'model-b', seq: 20 }));
    cm.accept(manifest({ id: 'model-a', seq: 30 }));
    expect(cm.accept(pointingAtDefault(40))).toBe('applied');
    expect(cm.models().firstSeq).toEqual({ 'model-a': 10, 'model-b': 20 });
    expect(JSON.parse((storage as MemoryStorage).values.get('firstSeq')!)).toEqual({
      'model-a': 10,
      'model-b': 20,
    });
    // 다시 켜도 그대로.
    expect(make({ storage }).cm.models().firstSeq).toEqual({ 'model-a': 10, 'model-b': 20 });
  });

  it.each<[string, string]>([
    ['JSON 이 아니다', 'not json{'],
    ['배열', '[1,2]'],
    ['null', 'null'],
  ])('깨졌으면 버린다 — %s', (_name, text) => {
    const storage = new MemoryStorage();
    storage.set('firstSeq', text);
    const { cm } = make({ storage });
    expect(cm.models().firstSeq).toEqual({});
    cm.accept(manifest({ id: 'model-a', seq: 10 }));
    expect(cm.models().firstSeq).toEqual({ 'model-a': 10 });
  });

  it('이상한 값은 하나씩 건너뛴다', () => {
    const storage = new MemoryStorage();
    storage.set(
      'firstSeq',
      JSON.stringify({ 'model-a': 10, 'Bad Id': 5, 'model-b': -1, 'model-c': 1.5, 'model-d': '7' }),
    );
    expect(make({ storage }).cm.models().firstSeq).toEqual({ 'model-a': 10 });
  });
});

describe('옛 모델인가(isOlderModel) — 나이 (첫 seq, 앱 안 순서)', () => {
  const EP3 = MODELS[DEFAULT_MODEL_ID];
  const POL1 = MODELS['student-pol1-q35-0.8b-q8_0'];
  const V1 = MODELS['student-v1-q3-0.6b-lr5e-5-q8_0'];

  it('앱 안 항목은 적은 순서 — 같은 모델은 옛 모델이 아니다', () => {
    expect(isOlderModel(V1, EP3)).toBe(true);
    expect(isOlderModel(EP3, POL1)).toBe(true);
    expect(isOlderModel(POL1, EP3)).toBe(false);
    expect(isOlderModel(EP3, EP3)).toBe(false);
  });

  it('앞으로(ep3 → pol2): 앱 안 ep3 는 옛 모델, 앱 안으로 되돌리면(pol2 → ep3) pol2 는 옛 모델이 아니다', () => {
    const { cm } = make({ registry: true });
    cm.accept(golden.valid.envelope);
    expect(isOlderModel(EP3)).toBe(true);
    expect(isOlderModel(modelSpec(POL2), EP3)).toBe(false);
  });

  it('매니페스트 모델끼리 되돌려도(pol3 → pol2, 새 seq) 나이는 처음 seq — pol3 는 옛 모델이 아니다', () => {
    const { cm } = make({ registry: true });
    cm.accept(manifest({ id: 'model-a', seq: 10 }));
    cm.accept(manifest({ id: 'model-b', seq: 20 }));
    cm.accept(manifest({ id: 'model-a', seq: 30 }));
    expect(modelSpec().id).toBe('model-a');
    expect(isOlderModel(modelSpec('model-b'))).toBe(false);
    expect(isOlderModel(EP3)).toBe(true);
    // 다시 앞으로 — 둘 다 옛 모델이다.
    cm.accept(manifest({ id: 'model-c', seq: 40 }));
    expect(isOlderModel(modelSpec('model-a'))).toBe(true);
    expect(isOlderModel(modelSpec('model-b'))).toBe(true);
  });

  it('첫 seq 를 모르는 매니페스트 모델은 옛 모델이 아니다 — 지금 모델의 것을 모르면 앱 안 항목만', () => {
    setRuntimeModels({
      current: { ...EP3, id: 'model-x', file: 'model-x.gguf' },
      previous: [{ ...EP3, id: 'model-y', file: 'model-y.gguf' }],
    });
    expect(isOlderModel({ id: 'model-y' })).toBe(false);
    expect(isOlderModel(EP3)).toBe(true);
    setRuntimeModels({
      current: { ...EP3, id: 'model-x', file: 'model-x.gguf' },
      previous: [{ ...EP3, id: 'model-y', file: 'model-y.gguf' }],
      firstSeq: { 'model-y': 5 },
    });
    expect(isOlderModel({ id: 'model-y' })).toBe(false);
  });
});

describe('새 모델 제안의 답 표(modelOfferKey)', () => {
  it('매니페스트가 없으면 모델 id 만 — 있으면 id@seq(같은 모델을 새 seq 로 내보내면 바뀐다)', () => {
    expect(modelOfferKey()).toBe(DEFAULT_MODEL_ID);
    const { cm } = make({ registry: true });
    cm.accept(golden.valid.envelope);
    expect(modelOfferKey()).toBe(`${POL2}@1763251200`);
    cm.accept(manifest({ seq: 1763251201, tau: 0.7 }));
    expect(modelOfferKey()).toBe(`${POL2}@1763251201`);
  });
});

describe('기기에 남기기', () => {
  it('다시 켜면 남긴 것을 다시 확인해 그대로 쓴다', () => {
    const storage = new MemoryStorage();
    const first = make({ storage }).cm;
    first.accept(manifest({ id: 'model-a', seq: 10 }));
    first.accept(golden.valid.envelope);
    const { cm, onChange } = make({ storage });
    expect(cm.manifest()?.seq).toBe(1763251200);
    expect(cm.models().current?.id).toBe(POL2);
    expect(cm.models().previous.map((s) => s.id)).toEqual(['model-a']);
    expect(cm.policy()).toEqual({ tau: 0.86, embedding: 'multilingual-e5-small-q8_0' });
    expect(onChange).toHaveBeenCalledWith(cm.models());
    // 다시 켠 뒤에도 되돌리기를 막는다.
    expect(cm.accept(golden.older_seq.envelope)).toBe('rejected');
    expect(cm.accept(golden.valid.envelope)).toBe('same');
  });

  it('남긴 것도 키로 다시 확인한다 — 앱이 믿지 않는 키의 것은 버린다', () => {
    const storage = new MemoryStorage();
    make({ storage }).cm.accept(golden.valid.envelope);
    const { cm } = make({ storage, keys: { 'binu-ai-1': 'ab'.repeat(32) } });
    expect(cm.manifest()).toBeNull();
    expect(cm.models()).toMatchObject({ current: null, previous: [], seq: null });
  });

  it.each<[string, string]>([
    ['JSON 이 아니다', 'not json{'],
    ['배열', '[]'],
    ['null', 'null'],
    ['고친 봉투', JSON.stringify({ current: golden.tampered_payload, previous: [] })],
    ['모양이 다르다', JSON.stringify({ current: 'x', previous: 'y' })],
  ])('깨진 저장 값은 무시한다 — %s', (_name, text) => {
    const storage = new MemoryStorage();
    storage.set('manifests', text);
    const { cm } = make({ storage });
    expect(cm.manifest()).toBeNull();
    expect(cm.accept(golden.valid.envelope)).toBe('applied');
  });

  it('앞서 쓰던 목록의 깨진 것 · 지금보다 새 seq · 같은 id 는 버린다', () => {
    const storage = new MemoryStorage();
    storage.set(
      'manifests',
      JSON.stringify({
        current: manifest({ id: 'model-c', seq: 30 }),
        previous: [
          golden.tampered_payload,
          manifest({ id: 'model-x', seq: 99 }),
          manifest({ id: 'model-c', seq: 5 }),
          manifest({ id: 'model-a', seq: 10 }),
          manifest({ id: 'model-b', seq: 20 }),
        ],
      }),
    );
    const { cm } = make({ storage });
    expect(cm.models().current?.id).toBe('model-c');
    expect(cm.models().previous.map((s) => s.id)).toEqual(['model-b', 'model-a']);
  });

  it('저장소를 못 읽거나 못 써도 돈다 — 이번 실행 동안은 받은 것을 쓴다', () => {
    const broken: ManifestStorage = {
      getString: () => {
        throw new Error('io');
      },
      set: () => {
        throw new Error('io');
      },
    };
    const { cm } = make({ storage: broken });
    expect(cm.accept(golden.valid.envelope)).toBe('applied');
    expect(cm.models().current?.id).toBe(POL2);
    expect(make({ storage: null }).cm.accept(golden.valid.envelope)).toBe('applied');
  });
});

describe('서버에 묻기', () => {
  it('로그인 전에는 묻지 않는다', async () => {
    const fetchManifest = jest.fn(async () => golden.valid.envelope);
    const { cm } = make({ fetchManifest, loggedIn: () => false });
    await expect(cm.sync({ force: true })).resolves.toBe('signed-out');
    expect(fetchManifest).not.toHaveBeenCalled();
  });

  it('10분에 한 번 — force 면 바로, 10분이 지나면 다시', async () => {
    let now = 1_000_000;
    const fetchManifest = jest.fn(async () => golden.valid.envelope);
    const { cm } = make({ fetchManifest, now: () => now });
    await expect(cm.sync()).resolves.toBe('applied');
    now += MANIFEST_SYNC_INTERVAL_MS - 1;
    await expect(cm.sync()).resolves.toBe('throttled');
    expect(fetchManifest).toHaveBeenCalledTimes(1);
    await expect(cm.sync({ force: true })).resolves.toBe('same');
    expect(fetchManifest).toHaveBeenCalledTimes(2);
    now += MANIFEST_SYNC_INTERVAL_MS;
    await expect(cm.sync()).resolves.toBe('same');
    expect(fetchManifest).toHaveBeenCalledTimes(3);
  });

  it('동시에 부르면 한 번만 묻는다', async () => {
    let release: (v: unknown) => void = () => undefined;
    const fetchManifest = jest.fn(() => new Promise<unknown>((r) => (release = r)));
    const { cm } = make({ fetchManifest });
    const a = cm.sync({ force: true });
    const b = cm.sync({ force: true });
    release(golden.valid.envelope);
    await expect(Promise.all([a, b])).resolves.toEqual(['applied', 'applied']);
    expect(fetchManifest).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => Promise<unknown>, string]>([
    ['서버에 없다(404 → null)', async () => null, 'missing'],
    [
      '망 오류',
      async () => {
        throw new ApiRequestError(0, 'request timed out');
      },
      'failed',
    ],
    ['깨진 봉투', async () => ({ v: 1, kid: 'test-1', payload: 'x', sig: 'y' }), 'rejected'],
    ['옛 seq', async () => golden.older_seq.envelope, 'rejected'],
  ])('%s — 가진 것을 지킨다(지우지 않는다)', async (_name, fetchManifest, result) => {
    const { cm } = make({ fetchManifest });
    cm.accept(golden.valid.envelope);
    await expect(cm.sync({ force: true })).resolves.toBe(result);
    expect(cm.models().current?.id).toBe(POL2);
  });

  it('기본 출처 — GET /ai/model/current, 10초 제한, 401 로 로그아웃시키지 않는다', async () => {
    mockRequest.mockResolvedValue(golden.valid.envelope);
    await expect(fetchCurrentManifest()).resolves.toEqual(golden.valid.envelope);
    expect(mockRequest).toHaveBeenCalledWith('/ai/model/current', {
      timeoutMs: 10_000,
      skipUnauthorizedHandler: true,
    });
    expect(endpoints.aiModelCurrent).toBe('/ai/model/current');
    // 로그인이 필요한 경로다.
    expect(publicPaths).not.toContain(endpoints.aiModelCurrent);
  });

  it('기본 출처 — 404(옛 서버 · 아직 없음)는 null, 다른 오류는 던진다', async () => {
    mockRequest.mockRejectedValueOnce(new ApiRequestError(404, 'No current AI model'));
    await expect(fetchCurrentManifest()).resolves.toBeNull();
    mockRequest.mockRejectedValueOnce(new ApiRequestError(500, 'boom'));
    await expect(fetchCurrentManifest()).rejects.toThrow('boom');
  });
});

describe('레지스트리 — modelSpec()', () => {
  it('받아들이면 지금 모델이 바뀌고, 받기 전 · 없으면 앱 안 기본', () => {
    expect(modelSpec().id).toBe(DEFAULT_MODEL_ID);
    const { cm } = make({ registry: true });
    cm.accept(golden.valid.envelope);
    expect(modelSpec().id).toBe(POL2);
    expect(modelSpec().file).toBe(`${POL2}.gguf`);
    expect(modelSpec(POL2)).toBe(modelSpec());
    // 앱 안 항목은 그대로 찾는다.
    expect(modelSpec(DEFAULT_MODEL_ID)).toBe(MODELS[DEFAULT_MODEL_ID]);
    expect(() => modelSpec('nope')).toThrow('unknown model: nope');
    expect(() => modelSpec('constructor')).toThrow();
  });

  it('앞서 쓰던 매니페스트 모델도 id 로 찾고, 옛 모델 후보에 든다(앱 안 목록 다음, 옛것부터)', () => {
    const { cm } = make({ registry: true });
    cm.accept(golden.valid.envelope);
    cm.accept(golden.valid_no_policy.envelope);
    expect(modelSpec().id).toBe(EP4);
    expect(modelSpec(POL2).file).toBe(`${POL2}.gguf`);
    expect(knownModelSpecs().map((s) => s.id)).toEqual([...Object.keys(MODELS), POL2, EP4]);
  });

  it('앱 안 id 를 가리키는 매니페스트는 목록에 두 번 들지 않는다', () => {
    const known = MODELS['student-pol1-q35-0.8b-q8_0'];
    const p = JSON.parse(golden.valid.payload_json);
    p.seq = 1;
    Object.assign(p.model, {
      id: known.id,
      bytes: known.bytes,
      md5: known.md5,
      sha256: known.sha256,
    });
    const { cm } = make({ registry: true });
    expect(cm.accept(signed(p))).toBe('applied');
    expect(modelSpec()).toBe(known);
    expect(knownModelSpecs().map((s) => s.id)).toEqual(Object.keys(MODELS));
  });
});

describe('보안 파일 τ', () => {
  it('매니페스트가 없으면 앱 안 값', () => {
    expect(make().cm.policyTau()).toBe(POLICY_TAU);
  });

  it('카드 검색 모델이 앱의 것과 같으면 매니페스트의 τ', () => {
    const { cm } = make();
    cm.accept(golden.valid.envelope);
    expect(cm.policyTau()).toBe(0.86);
  });

  it('카드 검색 모델이 다르면 앱 안 값 — 그 τ 는 다른 점수 폭의 것이다', () => {
    const { cm } = make();
    cm.accept(manifest({ seq: 1763251201, embedding: 'multilingual-e5-base-q8_0' }));
    expect(cm.policyTau()).toBe(POLICY_TAU);
  });

  it('policy 가 없는 매니페스트면 앱 안 값', () => {
    const { cm } = make();
    cm.accept(golden.valid_no_policy.envelope);
    expect(cm.policyTau()).toBe(POLICY_TAU);
  });
});
