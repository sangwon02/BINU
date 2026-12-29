/**
 * 카드 검색 벡터 채우기 — 계산 · 저장 · 한 번만 돌기 · 부른 쪽이 그만둬도 끝까지 · 정책이 바뀌면 붙이지 않기.
 * 임베딩은 지어낸 것(글자 코드 몇 칸)이다.
 */
import { baseCards, compilePolicy } from '@/features/policy/compile';
import {
  EmbedAbortedError,
  FakeEmbedder,
  type Embedder,
} from '@/features/policy/embedding/embedder';
import { policyEmbeddingService } from '@/features/policy/embedding/embedding-service';
import { parsePolicyText } from '@/features/policy/parse';
import { __resetPolicyStorageForTests, readPolicyJson } from '@/features/policy/policy-storage';
import { usePolicyStore } from '@/features/policy/policy-store';
import {
  __resetPolicyVectorFlightsForTests,
  ensurePolicyVectors,
  ensurePolicyVectorsIfReady,
} from '@/features/policy/policy-vectors';
import { POLICY_PRESETS } from '@/features/policy/presets/presets';
import { vectorsFit } from '@/features/policy/retrieval/card-vectors';
import type { CompiledPolicy } from '@/features/policy/types';

/** pol 을 배운 모델 — 앱 기본(ep3)은 아직 pol 을 배우지 않아, 2단계 시험은 이 모델을 기본으로 둔다. */
const mockPolModelId = 'student-pol1-q35-0.8b-q8_0';
/** 시험 안에서 바꾼다 — 참이면 기본 판정 모델을 pol1 로 본다(합성 레지스트리). 거짓이면 진짜 기본(ep3). */
let mockPolDefault = false;

jest.mock('@/features/assistant/engine/model-registry', () => {
  const actual = jest.requireActual<typeof import('@/features/assistant/engine/model-registry')>(
    '@/features/assistant/engine/model-registry',
  );
  return {
    ...actual,
    modelSpec: (id?: string) =>
      actual.modelSpec(id ?? (mockPolDefault ? mockPolModelId : actual.DEFAULT_MODEL_ID)),
  };
});

const mockSecureStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

const SALT = new Uint8Array(16).map((_, i) => 200 - i);

/** 글자 코드를 8칸에 나눠 센다 — 값은 상관없고 모양(차원 · 개수)만 본다. */
function charVector(text: string): number[] {
  const v = new Array<number>(8).fill(0);
  for (const ch of text) v[(ch.codePointAt(0) ?? 0) % 8] += 1;
  return v;
}

function officeWorkerPolicy(now = 1_700_000_000_000): CompiledPolicy {
  const parsed = parsePolicyText(POLICY_PRESETS['회사원'].text, 'my');
  return compilePolicy(parsed, { salt: SALT, source: { kind: 'preset', job: '회사원' }, now });
}

function seed(policy: CompiledPolicy | null = officeWorkerPolicy()) {
  usePolicyStore.setState({ account: 'alice', hydrated: true, policy, salt: SALT });
  return policy;
}

/** 문이 열릴 때까지 임베딩을 붙잡아 두는 모델. */
function gatedEmbedder(modelId = 'e5-gated') {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const inner = new FakeEmbedder(charVector, modelId);
  const embedder: Embedder = {
    modelId,
    dims: 0,
    embed: async (text, signal) => {
      await gate;
      return inner.embed(text, signal);
    },
    release: () => inner.release(),
  };
  return { embedder, inner, open: () => open() };
}

/** 기본 카드 + 내 카드 벡터 수 — 한 번 계산할 때 임베딩하는 글 수. */
function passageCount(policy: CompiledPolicy): number {
  return [...policy.cards, ...baseCards()].reduce((n, c) => n + c.passages.length, 0);
}

const passageCalls = (e: FakeEmbedder) => e.calls.filter((c) => c.startsWith('passage: '));

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  mockSecureStore.clear();
  __resetPolicyStorageForTests();
  __resetPolicyVectorFlightsForTests();
  usePolicyStore.getState().reset();
});

describe('ensurePolicyVectors', () => {
  it('기본 · 내 카드 벡터를 계산해 메모리 · 디스크에 둔다', async () => {
    const policy = officeWorkerPolicy();
    seed(policy);
    const embedder = new FakeEmbedder(charVector, 'e5-a');
    const out = await ensurePolicyVectors(embedder);

    const state = usePolicyStore.getState();
    expect(state.baseVectors).toBe(out.base);
    expect(out.base.cardIds).toEqual(['base-01', 'base-02', 'base-03']);
    expect(state.policy?.vectors).toBe(out.user);
    expect(vectorsFit(out.user, policy.cards, 'e5-a')).toBe(true);
    // 카드마다 규칙 + 위반 예문 둘까지.
    expect(out.user?.counts).toEqual(policy.cards.map((c) => c.passages.length));
    expect(passageCalls(embedder)).toHaveLength(passageCount(policy));

    // 내 카드 벡터는 정책과 함께 저장된다(다시 켜도 계산하지 않게).
    await settle();
    const saved = JSON.parse((await readPolicyJson('alice')) ?? 'null') as CompiledPolicy | null;
    expect(saved?.vectors).toEqual(out.user);
  });

  it('맞는 벡터가 있으면 다시 계산하지 않는다', async () => {
    seed();
    const embedder = new FakeEmbedder(charVector, 'e5-a');
    await ensurePolicyVectors(embedder);
    embedder.calls.length = 0;
    await ensurePolicyVectors(embedder);
    expect(embedder.calls).toEqual([]);
  });

  it('같은 모델의 계산은 하나만 돈다', async () => {
    seed();
    const { embedder, inner, open } = gatedEmbedder();
    const a = ensurePolicyVectors(embedder);
    const b = ensurePolicyVectors(embedder);
    open();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.base).toBe(rb.base);
    expect(ra.user).toBe(rb.user);
    expect(passageCalls(inner)).toHaveLength(passageCount(usePolicyStore.getState().policy!));
  });

  it('부른 쪽이 그만둬도 계산은 끝까지 해 둔다', async () => {
    seed();
    const { embedder, inner, open } = gatedEmbedder();
    const controller = new AbortController();
    const waiting = ensurePolicyVectors(embedder, controller.signal);
    controller.abort();
    await expect(waiting).rejects.toBeInstanceOf(EmbedAbortedError);
    open();
    await settle();
    expect(usePolicyStore.getState().baseVectors?.modelId).toBe('e5-gated');
    // 이어 부르면 기본 카드는 이미 있다 — 내 카드만 계산한다(그것도 한 번만).
    const out = await ensurePolicyVectors(embedder);
    expect(out.user?.modelId).toBe('e5-gated');
    const baseCalls = passageCalls(inner).filter((c) => c.includes('계정 비밀번호'));
    expect(baseCalls).toHaveLength(1);
  });

  it('계산하는 사이 정책이 바뀌면 옛 카드 벡터를 새 정책에 붙이지 않는다', async () => {
    seed();
    const { embedder, open } = gatedEmbedder();
    const running = ensurePolicyVectors(embedder);
    const replaced = officeWorkerPolicy(1_800_000_000_000);
    usePolicyStore.setState({ policy: replaced });
    open();
    await running;
    expect(usePolicyStore.getState().policy).toBe(replaced);
    expect(usePolicyStore.getState().policy?.vectors).toBeNull();
  });

  it('로그아웃하는 사이 끝난 계산도 붙이지 않는다', async () => {
    seed();
    const { embedder, open } = gatedEmbedder();
    const running = ensurePolicyVectors(embedder);
    usePolicyStore.getState().reset();
    open();
    await running;
    expect(usePolicyStore.getState().policy).toBeNull();
  });

  it('올린 파일이 없으면 기본 카드만', async () => {
    seed(null);
    const out = await ensurePolicyVectors(new FakeEmbedder(charVector, 'e5-a'));
    expect(out.user).toBeNull();
    expect(out.base.cardIds).toHaveLength(3);
  });
});

describe('ensurePolicyVectorsIfReady', () => {
  it('카드 검색 모델이 없으면 아무것도 하지 않는다', async () => {
    seed();
    await ensurePolicyVectorsIfReady(async () => null);
    expect(usePolicyStore.getState().baseVectors).toBeNull();
    expect(usePolicyStore.getState().policy?.vectors).toBeNull();
  });

  it('있으면 채우고, 실패는 삼킨다', async () => {
    seed();
    await ensurePolicyVectorsIfReady(async () => new FakeEmbedder(charVector, 'e5-a'));
    expect(usePolicyStore.getState().policy?.vectors?.modelId).toBe('e5-a');
    const broken: Embedder = {
      modelId: 'e5-broken',
      dims: 0,
      embed: () => Promise.reject(new Error('context lost')),
      release: async () => undefined,
    };
    await expect(ensurePolicyVectorsIfReady(async () => broken)).resolves.toBeUndefined();
    await expect(
      ensurePolicyVectorsIfReady(() => Promise.reject(new Error('fs'))),
    ).resolves.toBeUndefined();
  });

  it('기본값은 이 판의 카드 검색 모델 — 앱 기본 판정 모델(ep3)이 pol 을 배우지 않아 쓰지 않고, 아무것도 하지 않는다', async () => {
    seed();
    expect(policyEmbeddingService.isAvailable()).toBe(false);
    await expect(policyEmbeddingService.embedder()).resolves.toBeNull();
    await ensurePolicyVectorsIfReady();
    expect(usePolicyStore.getState().baseVectors).toBeNull();
  });

  it('합성 레지스트리(기본 pol1) — 쓸 수 있는 판이지만 받아 두지 않았으면 아무것도 하지 않는다', async () => {
    mockPolDefault = true;
    try {
      seed();
      expect(policyEmbeddingService.isAvailable()).toBe(true);
      await expect(policyEmbeddingService.embedder()).resolves.toBeNull();
      await ensurePolicyVectorsIfReady();
      expect(usePolicyStore.getState().baseVectors).toBeNull();
    } finally {
      mockPolDefault = false;
    }
  });
});
