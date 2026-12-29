/**
 * 라임이 서비스의 보안 파일 판정기 — 지금 모델이 `pol` 을 배웠을 때만, 일정 판정이 모델을 쓰는 조건에서만 준다.
 * 판정기는 일정 판정과 같은 엔진을 부를 때마다 받는다(모델을 내린 뒤에도 새 엔진으로 돈다).
 */
import { initLlama } from 'llama.rn';
import { AppState } from 'react-native';

import type { JudgeRequest } from '@/features/assistant/engine/agent-engine';
import { AssistantService } from '@/features/assistant/assistant-service';
import { InMemoryAssistantDao } from '@/features/assistant/db/assistant-db';
import {
  DEFAULT_MODEL_ID,
  modelSpec,
  type ModelSpec,
} from '@/features/assistant/engine/model-registry';
import type { ModelStore } from '@/features/assistant/engine/model-store';
import { AGENTPLAN_RESPONSE_FORMAT } from '@/features/assistant/engine/templates';
import { policyEmbeddingService } from '@/features/policy/embedding/embedding-service';
import {
  POLICY_JUDGE_N_PREDICT,
  POLICY_RESPONSE_FORMAT,
} from '@/features/policy/judge/judge-prompt';
import { LlamaPolicyJudge } from '@/features/policy/judge/policy-judge';

/** pol 을 배운 모델 — 앱 기본(ep3)은 아직 pol 을 배우지 않아, AI 단계 시험은 이 모델을 기본으로 둔다. */
const POL_MODEL_ID = 'student-pol1-q35-0.8b-q8_0';

/** 시험 안에서 바꾼다 — 참이면 기본 모델을 pol1 로 본다(합성 레지스트리). 거짓이면 진짜 기본(ep3). */
let mockPolDefault = false;

jest.mock('@/features/assistant/engine/model-registry', () => {
  const actual = jest.requireActual<typeof import('@/features/assistant/engine/model-registry')>(
    '@/features/assistant/engine/model-registry',
  );
  return {
    ...actual,
    modelSpec: (id?: string) =>
      actual.modelSpec(id ?? (mockPolDefault ? POL_MODEL_ID : actual.DEFAULT_MODEL_ID)),
  };
});

const completion = jest.fn();
const getFormattedChat = jest.fn();
const release = jest.fn(() => Promise.resolve());

const services: AssistantService[] = [];

async function service(opts: { ready?: boolean; lowPower?: boolean; older?: ModelSpec } = {}) {
  const modelStore = {
    path: 'file:///doc/models/student.gguf',
    state: async () =>
      (opts.ready ?? true) ? { kind: 'ready' as const, path: 'x' } : { kind: 'absent' as const },
    pause: async () => undefined,
  } as unknown as ModelStore;
  const s = new AssistantService({
    openDao: async () => new InMemoryAssistantDao(),
    events: () => [],
    modelStore,
    lowPower: () => opts.lowPower ?? false,
    olderModels: () => (opts.older ? [opts.older] : []),
    modelStoreFor: (spec) =>
      ({
        path: `file:///doc/models/${spec.file}`,
        state: async () => ({ kind: 'ready' as const, path: spec.file }),
      }) as unknown as ModelStore,
  });
  services.push(s);
  await s.refreshModelState();
  return s;
}

beforeEach(() => {
  mockPolDefault = false;
  completion.mockReset().mockResolvedValue({
    text: '{"i":1,"t":[{"n":"pol","c":2}]}',
    content: '{"i":1,"t":[{"n":"pol","c":2}]}',
    interrupted: false,
    tokens_evaluated: 10,
    timings: null,
  });
  getFormattedChat.mockReset().mockResolvedValue({ type: 'jinja', prompt: 'PROMPT' });
  release.mockClear();
  (initLlama as jest.Mock)
    .mockReset()
    .mockResolvedValue({ completion, getFormattedChat, stopCompletion: jest.fn(), release });
});

afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.resetSession()));
});

describe('지금 레지스트리 — 앱 기본 모델(ep3)은 pol 을 배우지 않았다(pol2 전까지)', () => {
  it('모델이 있어도 판정기는 없다 — 보안 파일 판정의 AI 단계는 꺼지고 바로 경고만 돈다', async () => {
    expect(DEFAULT_MODEL_ID).toBe('student-ep3-q35-0.8b-s1-q8_0');
    const s = await service();
    expect(s.policyJudge()).toBeNull();
    s.engineMode = 'llama';
    expect(s.policyJudge()).toBeNull();
  });
});

describe('새 모델을 받는 동안 — 대신 쓰는 옛 모델이 pol 을 배웠는지로 정한다(activeModelSpec)', () => {
  const EP3 = 'student-ep3-q35-0.8b-s1-q8_0';

  it('기본은 pol 모델인데 받아 둔 건 ep3 뿐 — 일정은 ep3 로, 보안 판정기는 없다', async () => {
    mockPolDefault = true;
    const s = await service({ ready: false, older: modelSpec(EP3) });
    expect(s.activeModelSpec()?.id).toBe(EP3);
    expect(s.currentEngine().id).toBe(`llama:${EP3}`);
    expect(s.policyJudge()).toBeNull();
  });

  it('대신 쓰는 옛 모델이 pol 을 배웠으면 그 모델로 판정한다', async () => {
    const s = await service({ ready: false, older: modelSpec(POL_MODEL_ID) });
    const judge = s.policyJudge();
    expect(judge?.modelId).toBe(POL_MODEL_ID);
    await judge?.judge({ rules: ['r'], prev: null, draft: 'd' });
    expect(initLlama).toHaveBeenCalledWith(
      expect.objectContaining({ model: `/doc/models/${modelSpec(POL_MODEL_ID).file}` }),
    );
  });
});

describe('합성 레지스트리 — 기본 모델이 pol 을 배웠다(pol1)', () => {
  beforeEach(() => {
    mockPolDefault = true;
  });

  it('모델이 있으면 판정기를 준다', async () => {
    const s = await service();
    const judge = s.policyJudge();
    expect(judge).toBeInstanceOf(LlamaPolicyJudge);
    expect(judge?.modelId).toBe(POL_MODEL_ID);
  });

  it.each<[string, { ready?: boolean; lowPower?: boolean }, 'auto' | 'rules' | 'scripted']>([
    ['모델을 받지 않았다', { ready: false }, 'auto'],
    ['저전력(자동)', { lowPower: true }, 'auto'],
    ['규칙 엔진을 골랐다', {}, 'rules'],
    ['시연 대본을 골랐다', {}, 'scripted'],
  ])('판정기 없음 — %s', async (_name, opts, mode) => {
    const s = await service(opts);
    s.engineMode = mode;
    expect(s.policyJudge()).toBeNull();
  });

  it('백그라운드에서는 판정기가 없다 — 입력 멈춤 타이머가 내린 모델을 다시 올리지 않는다', async () => {
    const s = await service();
    const real = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    try {
      Object.defineProperty(AppState, 'currentState', {
        configurable: true,
        get: () => 'background',
      });
      expect(s.policyJudge()).toBeNull();
      Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => 'active' });
      expect(s.policyJudge()).not.toBeNull();
    } finally {
      if (real) Object.defineProperty(AppState, 'currentState', real);
    }
    expect(initLlama).not.toHaveBeenCalled();
  });

  it('모델을 고르면 저전력이어도 판정기를 준다(일정 판정과 같다)', async () => {
    const s = await service({ lowPower: true });
    s.engineMode = 'llama';
    expect(s.policyJudge()).not.toBeNull();
  });

  it('일정 판정과 같은 엔진으로 판정 입력을 넣고 출력을 읽는다', async () => {
    const s = await service();
    const judge = s.policyJudge();
    const out = await judge?.judge({
      rules: ['첫 규칙', '둘째 규칙'],
      prev: { sender: 'peer', text: '직전' },
      draft: '초안',
    });
    expect(out).toEqual({ kind: 'violation', index: 1 });
    expect(initLlama).toHaveBeenCalledWith(
      expect.objectContaining({ model: '/doc/models/student.gguf' }),
    );
    expect(getFormattedChat.mock.calls[0][0]).toEqual([
      {
        role: 'user',
        content:
          '[task] judge-pol\n[policy]\n1 첫 규칙\n2 둘째 규칙\n[prev] 상대: 직전\n[draft] 초안',
      },
    ]);
    // 학습 · B200 확인(check_gguf_pol.py)과 같은 조건 — 생각 끔 · POL 문법 · 온도 0 · 24토큰.
    expect(getFormattedChat.mock.calls[0][2]).toEqual({ enable_thinking: false });
    expect(completion.mock.calls[0][0]).toEqual({
      prompt: 'PROMPT',
      response_format: POLICY_RESPONSE_FORMAT,
      n_predict: POLICY_JUDGE_N_PREDICT,
      temperature: 0,
    });
    expect(POLICY_JUDGE_N_PREDICT).toBe(24);
    // 일정 판정 엔진과 같은 것 — 모델을 두 번 올리지 않는다.
    expect(s.currentEngine().id).toBe(`llama:${POL_MODEL_ID}`);
    await s.currentEngine().warm();
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('일정(에피소드) 판정과 보안 파일 판정은 한 모델 · 한 컨텍스트에서 겹치지 않고 차례로 돈다', async () => {
    const s = await service();
    let active = 0;
    let most = 0;
    completion.mockImplementation(async (params: { response_format: unknown }) => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      const text =
        params.response_format === POLICY_RESPONSE_FORMAT
          ? '{"i":0,"r":"policy_ok"}'
          : '{"i":0,"r":"casual_chat"}';
      return { text, content: text, interrupted: false, tokens_evaluated: 10, timings: null };
    });
    const ep: JudgeRequest = {
      input: '[task] judge-ep\n[room] -\n[ep]\n1 상대: 토요일 어때?\n[target] 1',
      route: 'ep.open',
      target: { id: 1, sender: 'peer', text: '토요일 어때?', ts: 0 },
      recent: [],
      tags: [],
      plan: null,
      format: 'ep',
    };
    const [sched, pol] = await Promise.all([
      s.currentEngine().judge(ep),
      s.policyJudge()?.judge({ rules: ['r'], prev: null, draft: 'd' }),
    ]);
    expect(sched.plan).toEqual({ i: 0, r: 'casual_chat' });
    expect(pol).toEqual({ kind: 'ok' });
    expect(most).toBe(1);
    expect(initLlama).toHaveBeenCalledTimes(1);
    expect(completion.mock.calls.map(([p]) => p.response_format)).toEqual([
      AGENTPLAN_RESPONSE_FORMAT,
      POLICY_RESPONSE_FORMAT,
    ]);
    expect(getFormattedChat.mock.calls.map(([m]) => m[0].content.split('\n')[0])).toEqual([
      '[task] judge-ep',
      '[task] judge-pol',
    ]);
  });

  it('모델을 내린 뒤에도 같은 판정기가 새 엔진으로 돈다', async () => {
    const s = await service();
    const judge = s.policyJudge();
    await judge?.judge({ rules: ['r'], prev: null, draft: 'd' });
    await s.resetSession();
    await s.refreshModelState();
    await judge?.judge({ rules: ['r'], prev: null, draft: 'd' });
    expect(release).toHaveBeenCalledTimes(1);
    expect(initLlama).toHaveBeenCalledTimes(2);
  });
});

it('로그아웃(resetSession)은 카드 검색 모델도 내린다', async () => {
  const spy = jest.spyOn(policyEmbeddingService, 'release');
  const s = await service();
  await s.resetSession();
  expect(spy).toHaveBeenCalled();
  spy.mockRestore();
});
