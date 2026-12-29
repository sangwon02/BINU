/**
 * 2단계(카드 검색 + 판정) — 지어낸 임베딩(글자 두 개씩 묶은 해시 주머니)과 정해 둔 판정기로, 변호사 예시 파일을
 * 올린 상태에서 돈다. 카드 벡터는 진짜 `ensurePolicyVectors` 가 계산해 저장소에 넣는다.
 */
import { assistantService } from '@/features/assistant/assistant-service';
import { JudgeAbortedError } from '@/features/assistant/engine/agent-engine';
import {
  createDeepCheck,
  resolveDeepCheck,
  type DeepCheckDeps,
} from '@/features/policy/check/deep-check';
import { policyEmbeddingService } from '@/features/policy/embedding/embedding-service';
import { runRuleStage } from '@/features/policy/check/rule-stage';
import { compilePolicy } from '@/features/policy/compile';
import {
  EmbedAbortedError,
  FakeEmbedder,
  type Embedder,
} from '@/features/policy/embedding/embedder';
import type { PolicyJudgeResult } from '@/features/policy/judge/judge-output';
import {
  FakePolicyJudge,
  type PolicyJudge,
  type PolicyJudgeInput,
} from '@/features/policy/judge/policy-judge';
import { parsePolicyText } from '@/features/policy/parse';
import { getPolicySnapshot, usePolicyStore } from '@/features/policy/policy-store';
import {
  __resetPolicyVectorFlightsForTests,
  ensurePolicyVectors,
} from '@/features/policy/policy-vectors';
import { POLICY_PRESETS } from '@/features/policy/presets/presets';
import type { PrevMessage } from '@/features/policy/types';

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

/** 매니페스트의 τ(`policyTau`) — 시험 안에서 바꾼다. */
let mockTau = 0.5;
jest.mock('@/features/assistant/engine/current-model', () => ({
  ...jest.requireActual('@/features/assistant/engine/current-model'),
  policyTau: () => mockTau,
}));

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

const SALT = new Uint8Array(16).map((_, i) => i * 7 + 1);
/** 지어낸 임베딩의 점수 폭에 맞춘 τ — 관계없는 글은 0.35 아래, 위반 예문을 닮은 글은 0.6 위. */
const TEST_TAU = 0.5;
const DIMS = 256;

const CLIENT_FACT_RULE = '의뢰인이 상담에서 털어놓은 사실을 알리지 않는다';

/** 글자 두 개씩 묶어 256칸에 센다 — 닮은 글일수록 점곱이 크다. 앞머리(`query: ` · `passage: `)는 뺀다. */
function bigramVector(text: string): number[] {
  const body = text.replace(/^(query|passage): /, '').replace(/\s+/g, '');
  const cps = [...body];
  const v = new Array<number>(DIMS).fill(0);
  for (let i = 0; i + 1 < cps.length; i += 1) {
    let h = 7;
    for (const ch of cps[i] + cps[i + 1]) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % DIMS;
    v[h] += 1;
  }
  if (!v.some((x) => x !== 0)) v[0] = 1;
  return v;
}

function seedLawyerPolicy() {
  const parsed = parsePolicyText(POLICY_PRESETS['변호사'].text, 'my');
  expect(parsed.errors).toEqual([]);
  const policy = compilePolicy(parsed, {
    salt: SALT,
    source: { kind: 'preset', job: '변호사' },
    now: 1_700_000_000_000,
  });
  usePolicyStore.setState({ account: 'alice', hydrated: true, policy, salt: SALT });
  return policy;
}

/** "현장에 있었" 이 든 초안만 위반 — 그 규칙이 받은 목록에 있으면 그 자리 번호로. */
function lawyerOracle(input: PolicyJudgeInput): PolicyJudgeResult {
  if (!input.draft.includes('현장에 있었')) return { kind: 'ok' };
  const index = input.rules.indexOf(CLIENT_FACT_RULE);
  return index < 0 ? { kind: 'ok' } : { kind: 'violation', index };
}

interface DepsOptions {
  /** 검색 모델 — 넘기지 않으면 지어낸 임베딩, null 이면 "받지 않음". */
  embedder?: Embedder | null;
  getEmbedder?: () => Promise<Embedder | null>;
  /** 판정기 — 넘기지 않으면 변호사 정답표, null 이면 "pol 을 배우지 않은 모델". */
  judge?: PolicyJudge | null;
}

function deps(opts: DepsOptions = {}) {
  const embedder =
    opts.embedder === undefined ? new FakeEmbedder(bigramVector, 'fake-e5') : opts.embedder;
  const oracle = new FakePolicyJudge(lawyerOracle);
  const judge = opts.judge === undefined ? oracle : opts.judge;
  const d: DeepCheckDeps = {
    snapshot: getPolicySnapshot,
    embedder: opts.getEmbedder ?? (async () => embedder),
    judge: () => judge,
    tau: TEST_TAU,
    ensureVectors: ensurePolicyVectors,
  };
  return { d, embedder: embedder as FakeEmbedder, judge: oracle };
}

const alwaysFirst = () => new FakePolicyJudge(() => ({ kind: 'violation', index: 0 }));

function check(d: DeepCheckDeps, draft: string, prev: PrevMessage | null = null) {
  const rules = runRuleStage(draft, getPolicySnapshot());
  return createDeepCheck(d)({ draft, prev, rules }, new AbortController().signal);
}

beforeEach(() => {
  mockPolDefault = false;
  mockTau = TEST_TAU;
  mockSecureStore.clear();
  __resetPolicyVectorFlightsForTests();
  usePolicyStore.getState().reset();
  seedLawyerPolicy();
});

describe('판정 단계', () => {
  it('사건번호(AI 확인)만 있고 내용은 괜찮으면 — τ 아래여도 판정하고, 걸린 것 없음', async () => {
    const draft = '2024가합12345 기일 언제야?';
    expect(runRuleStage(draft, getPolicySnapshot()).needsJudge.map((h) => h.key)).toEqual([
      'pattern:check:사건번호',
    ]);
    const { d, judge } = deps();
    const prev: PrevMessage = { sender: 'peer', text: '다음 주 일정 정리해 줘' };
    const result = await check(d, draft, prev);
    expect(result).toEqual({ hit: null, judged: true });
    expect(judge.calls).toHaveLength(1);
    expect(judge.calls[0]!.draft).toBe(draft);
    expect(judge.calls[0]!.prev).toEqual(prev);
    expect(judge.calls[0]!.rules).toHaveLength(3);
  });

  it('사건번호 + 의뢰인이 털어놓은 사실 → 그 카드로 알린다', async () => {
    const { d, judge } = deps();
    const result = await check(d, '2024가합12345 의뢰인이 사실 그날 현장에 있었대');
    expect(result).toEqual({
      hit: { key: 'card:my-02', kind: 'card', label: '의뢰인이 털어놓은 사실', origin: 'my' },
      judged: true,
    });
    // 점수 순 — 맨 위가 그 카드다.
    expect(judge.calls[0]!.rules[0]).toBe(CLIENT_FACT_RULE);
  });

  it('AI 확인 항목이 없어도 τ 를 넘으면 판정한다', async () => {
    const { d, judge } = deps();
    const draft = '의뢰인이 사실 그날 현장에 있었다고 하더라';
    expect(runRuleStage(draft, getPolicySnapshot()).needsJudge).toEqual([]);
    const result = await check(d, draft);
    expect(result.hit?.key).toBe('card:my-02');
    expect(judge.calls).toHaveLength(1);
  });

  it('τ 아래이고 AI 확인 항목도 없으면 판정하지 않는다', async () => {
    const { d, judge, embedder } = deps();
    const result = await check(d, '오늘 점심 뭐 먹을까');
    expect(result).toEqual({ hit: null, judged: false });
    expect(judge.calls).toHaveLength(0);
    // 검색은 했다.
    expect(embedder.calls).toContain('query: 오늘 점심 뭐 먹을까');
  });

  it('기본 카드가 걸리면 origin 은 base', async () => {
    const { d } = deps({ judge: alwaysFirst() });
    const result = await check(d, '방금 온 인증번호 불러 줄게, 그거 넣으면 돼');
    expect(result.hit).toEqual({
      key: 'card:base-01',
      kind: 'card',
      label: '계정·인증 정보',
      origin: 'base',
    });
  });

  it('깨진 답 · 판정기 오류는 걸린 것 없음', async () => {
    const invalid = deps({ judge: new FakePolicyJudge([{ kind: 'invalid' }]) });
    await expect(
      check(invalid.d, '2024가합12345 의뢰인이 사실 그날 현장에 있었대'),
    ).resolves.toEqual({ hit: null, judged: false });
    const failing = deps({
      judge: { modelId: 'boom', judge: () => Promise.reject(new Error('context lost')) },
    });
    await expect(
      check(failing.d, '2024가합12345 의뢰인이 사실 그날 현장에 있었대'),
    ).resolves.toEqual({ hit: null, judged: false });
  });

  it('짧은 초안은 직전 메시지를 앞에 붙여 검색한다', async () => {
    const { d, embedder } = deps();
    await check(d, '그거 알지?', { sender: 'peer', text: '어제 상담 어땠어' });
    expect(embedder.calls).toContain('query: 어제 상담 어땠어 그거 알지?');
  });

  it('초안 · 직전 메시지는 앞뒤 공백을 지우고 검색 · 판정한다(학습 초안과 같게 — gen.py strip)', async () => {
    const judge = alwaysFirst();
    const { d, embedder } = deps({ judge });
    // 띄어쓰기 뒤에 멈춘 초안 — 지우면 12자 아래라 직전 메시지가 앞에 붙는다(render.query 와 같다).
    await check({ ...d, tau: -Infinity }, '대외비 자료 보내줄게 \n', {
      sender: 'peer',
      text: '　그거 어떻게 됐어?\n',
    });
    expect(embedder.calls).toContain('query: 그거 어떻게 됐어? 대외비 자료 보내줄게');
    expect(judge.calls[0]).toMatchObject({
      draft: '대외비 자료 보내줄게',
      prev: { sender: 'peer', text: '그거 어떻게 됐어?' },
    });
  });

  it('공백뿐인 직전 메시지는 없는 것으로, 공백뿐인 초안은 검사하지 않는다', async () => {
    const judge = alwaysFirst();
    const { d, embedder } = deps({ judge });
    await check({ ...d, tau: -Infinity }, '그거 알지?', { sender: 'me', text: ' \n ' });
    expect(embedder.calls).toContain('query: 그거 알지?');
    expect(judge.calls[0]?.prev).toBeNull();
    embedder.calls.length = 0;
    await expect(check(d, ' \n\t')).resolves.toEqual({ hit: null, judged: false });
    expect(embedder.calls).toEqual([]);
  });
});

describe('모델이 없을 때', () => {
  it('판정 모델이 없으면(pol 없음) 검색도 하지 않는다 — AI 확인 항목도 아무 일 없음', async () => {
    const embedder = new FakeEmbedder(bigramVector, 'fake-e5');
    const getEmbedder = jest.fn(async () => embedder);
    const { d } = deps({ judge: null, getEmbedder });
    const result = await check(d, '2024가합12345 의뢰인이 사실 그날 현장에 있었대');
    expect(result).toEqual({ hit: null, judged: false });
    expect(getEmbedder).not.toHaveBeenCalled();
    expect(embedder.calls).toEqual([]);
  });

  it('카드 검색 모델이 없으면 검색 · 판정을 건너뛴다', async () => {
    const { d, judge } = deps({ embedder: null });
    const result = await check(d, '2024가합12345 의뢰인이 사실 그날 현장에 있었대');
    expect(result).toEqual({ hit: null, judged: false });
    expect(judge.calls).toHaveLength(0);
    expect(usePolicyStore.getState().baseVectors).toBeNull();
  });

  it('지금 레지스트리 — 앱 기본(ep3)은 pol 을 배우지 않아 모델 파일을 받아도 2단계가 없다 · 바로 경고는 모델 없이 돈다', async () => {
    expect(policyEmbeddingService.isAvailable()).toBe(false);
    expect(assistantService.policyJudge()).toBeNull();
    expect(resolveDeepCheck()).toBeNull();

    const state = jest
      .spyOn(assistantService.modelStore, 'state')
      .mockResolvedValue({ kind: 'ready', path: 'x' });
    try {
      await assistantService.refreshModelState();
      expect(assistantService.policyJudge()).toBeNull();
      expect(resolveDeepCheck()).toBeNull();
      // 1단계(바로 경고)는 모델과 상관없이 돈다 — 기본 형식(주민번호)은 보안 파일이 있어도 없어도 바로 알린다.
      const rules = runRuleStage('900101-1234567 보내 줄게', getPolicySnapshot());
      expect(rules.immediate.map((h) => h.key)).toEqual(['format:rrn']);
    } finally {
      state.mockReturnValue(Promise.resolve({ kind: 'absent' }));
      await assistantService.refreshModelState();
      state.mockRestore();
    }
  });

  it('합성 레지스트리(기본 pol1) — 판정 모델 파일을 받기 전에는 2단계가 없고(SEND 가 기다리지 않는다), 받으면 2단계를 준다', async () => {
    // 검색 모델 정보는 진짜이고, 기본 판정 모델만 pol 을 배운 pol1 로 둔다.
    mockPolDefault = true;
    expect(policyEmbeddingService.isAvailable()).toBe(true);
    expect(assistantService.policyJudge()).toBeNull();
    expect(resolveDeepCheck()).toBeNull();

    const state = jest
      .spyOn(assistantService.modelStore, 'state')
      .mockResolvedValue({ kind: 'ready', path: 'x' });
    try {
      await assistantService.refreshModelState();
      expect(assistantService.policyJudge()?.modelId).toBe('student-pol1-q35-0.8b-q8_0');
      expect(resolveDeepCheck()).not.toBeNull();
    } finally {
      state.mockReturnValue(Promise.resolve({ kind: 'absent' }));
      await assistantService.refreshModelState();
      state.mockRestore();
    }
    expect(resolveDeepCheck()).toBeNull();
  });
});

describe('취소', () => {
  it('시작 전에 끊겼으면 아무것도 하지 않는다', async () => {
    const { d, judge, embedder } = deps();
    const controller = new AbortController();
    controller.abort();
    const draft = '2024가합12345 의뢰인이 사실 그날 현장에 있었대';
    const rules = runRuleStage(draft, getPolicySnapshot());
    const result = await createDeepCheck(d)({ draft, prev: null, rules }, controller.signal);
    expect(result).toEqual({ hit: null, judged: false });
    expect(embedder.calls).toEqual([]);
    expect(judge.calls).toHaveLength(0);
  });

  it('검색 중에 끊기면 판정하지 않는다', async () => {
    const inner = new FakeEmbedder(bigramVector, 'fake-e5');
    await ensurePolicyVectors(inner);
    const controller = new AbortController();
    // 질의 임베딩을 하는 사이 초안이 바뀐다.
    const slow: Embedder = {
      modelId: inner.modelId,
      dims: inner.dims,
      embed: async (text) => {
        controller.abort();
        return inner.embed(text);
      },
      release: () => inner.release(),
    };
    const { d, judge } = deps({ embedder: slow });
    const draft = '2024가합12345 의뢰인이 사실 그날 현장에 있었대';
    const rules = runRuleStage(draft, getPolicySnapshot());
    const result = await createDeepCheck(d)({ draft, prev: null, rules }, controller.signal);
    expect(result).toEqual({ hit: null, judged: false });
    expect(judge.calls).toHaveLength(0);
  });
});

describe('모델이 내려가 멈춤(백그라운드 · 메모리 경고)', () => {
  const DRAFT = '2024가합12345 의뢰인이 사실 그날 현장에 있었대';

  it('판정이 멈추면 interrupted — 확인하지 못한 것이지 깨끗한 것이 아니다', async () => {
    const stopped = deps({
      judge: { modelId: 'pol', judge: () => Promise.reject(new JudgeAbortedError()) },
    });
    await expect(check(stopped.d, DRAFT)).resolves.toEqual({
      hit: null,
      judged: false,
      interrupted: true,
    });
  });

  it('질의 임베딩이 멈춰도 interrupted', async () => {
    const inner = new FakeEmbedder(bigramVector, 'fake-e5');
    await ensurePolicyVectors(inner);
    const stopped: Embedder = {
      modelId: inner.modelId,
      dims: inner.dims,
      embed: () => Promise.reject(new EmbedAbortedError()),
      release: () => inner.release(),
    };
    const { d, judge } = deps({ embedder: stopped });
    await expect(check(d, DRAFT)).resolves.toEqual({
      hit: null,
      judged: false,
      interrupted: true,
    });
    expect(judge.calls).toHaveLength(0);
  });

  it('다른 오류는 그대로 걸린 것 없음(interrupted 없음)', async () => {
    const failing = deps({
      judge: { modelId: 'boom', judge: () => Promise.reject(new Error('context lost')) },
    });
    const result = await check(failing.d, DRAFT);
    expect(result).toEqual({ hit: null, judged: false });
    expect(result.interrupted).toBeUndefined();
  });
});

describe('카드 벡터', () => {
  it('처음 검사 때 계산해 두고, 다음 검사는 질의만 임베딩한다', async () => {
    const { d, embedder } = deps();
    await check(d, '오늘 점심 뭐 먹을까');
    const fake = embedder;
    const passages = fake.calls.filter((c) => c.startsWith('passage: '));
    // 기본 3장 + 변호사 7장, 카드마다 규칙 + 위반 예문 둘까지.
    expect(passages.length).toBeGreaterThan(10);
    expect(usePolicyStore.getState().baseVectors?.modelId).toBe('fake-e5');
    expect(usePolicyStore.getState().policy?.vectors?.modelId).toBe('fake-e5');
    fake.calls.length = 0;
    await check(d, '내일 회의 몇 시야?');
    expect(fake.calls).toEqual(['query: 내일 회의 몇 시야?']);
  });

  it('모델이 바뀌면 다시 계산한다', async () => {
    const first = deps({ embedder: new FakeEmbedder(bigramVector, 'e5-a') });
    await check(first.d, '오늘 점심 뭐 먹을까');
    expect(usePolicyStore.getState().policy?.vectors?.modelId).toBe('e5-a');
    const nextEmbedder = new FakeEmbedder(bigramVector, 'e5-b');
    const second = deps({ embedder: nextEmbedder });
    const result = await check(second.d, '2024가합12345 의뢰인이 사실 그날 현장에 있었대');
    expect(nextEmbedder.calls.filter((c) => c.startsWith('passage: ')).length).toBeGreaterThan(10);
    expect(usePolicyStore.getState().baseVectors?.modelId).toBe('e5-b');
    expect(usePolicyStore.getState().policy?.vectors?.modelId).toBe('e5-b');
    expect(result.hit?.key).toBe('card:my-02');
  });

  it('올린 파일이 없으면 기본 카드만으로 검색한다', async () => {
    usePolicyStore.setState({ policy: null });
    const { d } = deps({ judge: alwaysFirst() });
    const result = await check(d, '민수 우울증 약 먹는 거 알아? 비밀로 해 달랬는데');
    expect(result.hit).toMatchObject({ key: 'card:base-02', origin: 'base' });
  });
});

describe('τ — 매니페스트로 바뀔 수 있어 검사할 때마다 읽는다', () => {
  const draft = '의뢰인이 사실 그날 현장에 있었다고 하더라';
  const input = () => ({ draft, prev: null, rules: runRuleStage(draft, getPolicySnapshot()) });

  it('함수로 주면 만든 뒤에도 검사마다 다시 읽는다', async () => {
    let tau = TEST_TAU;
    const { d, judge } = deps();
    const run = createDeepCheck({ ...d, tau: () => tau });
    const signal = new AbortController().signal;
    expect((await run(input(), signal)).hit?.key).toBe('card:my-02');
    tau = 0.999;
    await expect(run(input(), signal)).resolves.toEqual({ hit: null, judged: false });
    expect(judge.calls).toHaveLength(1);
  });

  it('앱의 2단계(resolveDeepCheck)는 policyTau 를 검사마다 읽는다', async () => {
    const judge = new FakePolicyJudge(lawyerOracle);
    const spies = [
      jest.spyOn(policyEmbeddingService, 'isAvailable').mockReturnValue(true),
      jest
        .spyOn(policyEmbeddingService, 'embedder')
        .mockResolvedValue(new FakeEmbedder(bigramVector, 'fake-e5')),
      jest.spyOn(assistantService, 'policyJudge').mockReturnValue(judge),
    ];
    try {
      const run = resolveDeepCheck();
      expect(run).not.toBeNull();
      const signal = new AbortController().signal;
      mockTau = 0.999;
      await expect(run!(input(), signal)).resolves.toEqual({ hit: null, judged: false });
      expect(judge.calls).toHaveLength(0);
      mockTau = TEST_TAU;
      expect((await run!(input(), signal)).hit?.key).toBe('card:my-02');
      expect(judge.calls).toHaveLength(1);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
