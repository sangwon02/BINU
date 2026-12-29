/**
 * 켤 때 — `current-model.ts` 를 불러오기만 해도 기기에 남긴 매니페스트(MMKV `binu.ai-manifest`)를 다시 확인해 지금
 * 모델 · τ 가 정해진다. 라임이 서비스 싱글톤보다 먼저(서비스가 이 파일을 불러온다).
 *
 * 여기서만 앱이 믿는 키를 시험 키로 바꿔 끼운다(운영 키 표는 `signed-manifest.test.ts` 가 지킨다).
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { hexToBytes } from '@noble/hashes/utils.js';

import { toBase64 } from '@/crypto/encoding';
import { AI_MANIFEST_DOMAIN } from '@/features/assistant/engine/signed-manifest';
import { POLICY_TAU } from '@/features/policy/retrieval/retrieve';

import golden from '../../fixtures/ai-manifest-golden.json';

/** 골든 payload 를 seq 만 바꿔 시험 키로 다시 서명한다 — 싱글톤은 앱 안 바닥(`MANIFEST_MIN_SEQ`)을 쓴다. */
function resigned(payloadJson: string, seq: number) {
  const p = JSON.parse(payloadJson);
  p.seq = seq;
  const payload = new TextEncoder().encode(JSON.stringify(p));
  const domain = new TextEncoder().encode(AI_MANIFEST_DOMAIN);
  const message = new Uint8Array(domain.length + payload.length);
  message.set(domain);
  message.set(payload, domain.length);
  return {
    v: 1,
    kid: golden.kid,
    payload: toBase64(payload),
    sig: toBase64(ed25519.sign(message, hexToBytes(golden.seed_hex))),
  };
}

/** 모듈을 새로 불러와도 남는 MMKV — 앱을 다시 켜는 것과 같다. */
const mockStores = new Map<string, Map<string, string>>();
jest.mock('react-native-mmkv', () => ({
  createMMKV: ({ id = 'mmkv.default' }: { id?: string } = {}) => {
    const store = mockStores.get(id) ?? mockStores.set(id, new Map()).get(id)!;
    return {
      getString: (key: string) => store.get(key),
      set: (key: string, value: string) => store.set(key, value),
      remove: (key: string) => store.delete(key),
    };
  },
}));

jest.mock('@/features/assistant/engine/signed-manifest', () => {
  const actual = jest.requireActual<typeof import('@/features/assistant/engine/signed-manifest')>(
    '@/features/assistant/engine/signed-manifest',
  );
  const fixture = jest.requireActual<typeof import('../../fixtures/ai-manifest-golden.json')>(
    '../../fixtures/ai-manifest-golden.json',
  );
  return { ...actual, AI_MANIFEST_KEYS: { [fixture.kid]: fixture.public_hex } };
});

type Registry = typeof import('@/features/assistant/engine/model-registry');
type Current = typeof import('@/features/assistant/engine/current-model');
type Service = typeof import('@/features/assistant/assistant-service');

/** 앱을 새로 켠다 — 모듈을 처음부터 다시 불러온다. */
function boot(): { registry: Registry; current: Current; service: Service } {
  let loaded: { registry: Registry; current: Current; service: Service } | null = null;
  jest.isolateModules(() => {
    const service = jest.requireActual<Service>('@/features/assistant/assistant-service');
    loaded = {
      service,
      registry: jest.requireActual<Registry>('@/features/assistant/engine/model-registry'),
      current: jest.requireActual<Current>('@/features/assistant/engine/current-model'),
    };
  });
  return loaded!;
}

beforeEach(() => mockStores.clear());

it('남긴 것이 없으면 앱 안 기본 모델 · 앱 안 τ', () => {
  const { registry, current, service } = boot();
  expect(registry.modelSpec().id).toBe(registry.DEFAULT_MODEL_ID);
  expect(current.policyTau()).toBe(POLICY_TAU);
  expect(service.assistantService.modelStore.path).toMatch(
    new RegExp(`${registry.DEFAULT_MODEL_ID}\\.gguf$`),
  );
});

it('남긴 매니페스트를 켤 때 바로 읽는다 — 서비스의 모델 저장소 · τ 가 그 모델을 따른다', () => {
  mockStores.set(
    'binu.ai-manifest',
    new Map([['manifests', JSON.stringify({ current: golden.valid.envelope, previous: [] })]]),
  );
  const { registry, current, service } = boot();
  expect(registry.modelSpec().id).toBe('student-pol2-q35-0.8b-q8_0');
  expect(current.policyTau()).toBe(0.86);
  expect(service.assistantService.modelStore.path).toMatch(/student-pol2-q35-0\.8b-q8_0\.gguf$/);
});

it('받아들인 것은 다음에 켤 때도 남아 있다 — 되돌리기도 계속 막고, 첫 seq 도 남는다', () => {
  const first = boot();
  const floor = first.current.MANIFEST_MIN_SEQ;
  const ep4 = resigned(golden.valid_no_policy.payload_json, floor + 100);
  expect(first.current.currentModel.accept(ep4)).toBe('applied');
  const again = boot();
  expect(again.registry.modelSpec().id).toBe('student-ep4-q35-0.8b-q8_0');
  expect(again.current.currentModel.models().firstSeq).toEqual({
    'student-ep4-q35-0.8b-q8_0': floor + 100,
  });
  expect(again.current.currentModel.accept(resigned(golden.valid.payload_json, floor))).toBe(
    'rejected',
  );
});

it('앱 안 바닥 — 처음 켠 기기도 바닥보다 옛 seq 는 받지 않는다', () => {
  const { registry, current } = boot();
  expect(current.currentModel.accept(golden.valid.envelope)).toBe('rejected');
  expect(registry.modelSpec().id).toBe(registry.DEFAULT_MODEL_ID);
  expect(
    current.currentModel.accept(resigned(golden.valid.payload_json, current.MANIFEST_MIN_SEQ)),
  ).toBe('applied');
  expect(registry.modelSpec().id).toBe('student-pol2-q35-0.8b-q8_0');
});

it('고친 값이 남아 있으면 버리고 앱 안 기본으로', () => {
  mockStores.set(
    'binu.ai-manifest',
    new Map([['manifests', JSON.stringify({ current: golden.tampered_payload, previous: [] })]]),
  );
  const { registry } = boot();
  expect(registry.modelSpec().id).toBe(registry.DEFAULT_MODEL_ID);
});
