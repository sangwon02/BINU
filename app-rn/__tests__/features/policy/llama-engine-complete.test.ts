/**
 * LlamaEngine.complete — 보안 파일 판정이 일정 판정과 한 컨텍스트를 동시에 쓰지 않는가, 아직 돌지 않은 일정 판정보다
 * 앞에 서는가(앞줄), 프롬프트 · 문법을 `judge` 와 같은 순서로 넘기는가, 취소 · 내리기를 같게 다루는가.
 */
import { initLlama } from 'llama.rn';

import { JudgeAbortedError, type JudgeRequest } from '@/features/assistant/engine/agent-engine';
import { LlamaEngine } from '@/features/assistant/engine/llama-engine';
import {
  DEFAULT_MODEL_ID,
  modelSpec,
  modelSupports,
  sessionFormat,
} from '@/features/assistant/engine/model-registry';
import { AGENTPLAN_RESPONSE_FORMAT } from '@/features/assistant/engine/templates';
import {
  POLICY_JUDGE_N_PREDICT,
  POLICY_RESPONSE_FORMAT,
} from '@/features/policy/judge/judge-prompt';

const completion = jest.fn();
const getFormattedChat = jest.fn();
const stopCompletion = jest.fn();
const release = jest.fn(() => Promise.resolve());

/**
 * pol 을 배운 모델(pol1) — 일정(에피소드)과 보안 파일 판정을 한 파일 · 한 컨텍스트로 한다. 앱 기본은 아직 ep3 라
 * 이름으로 고른다(pol2 가 기본이 되면 같은 길을 탄다).
 */
const spec = modelSpec('student-pol1-q35-0.8b-q8_0');

/** 분석기가 넣는 에피소드 입력 — 기본 모델 템플릿(student-ep)의 형식이다. */
function request(text: string): JudgeRequest {
  return {
    input: `[task] judge-ep\n[room] -\n[ep]\n1 상대: ${text}\n[target] 1`,
    route: 'ep.open',
    target: { id: 1, sender: 'peer', text, ts: 0 },
    recent: [],
    tags: [],
    plan: null,
    format: 'ep',
  };
}

it('pol1 — 에피소드 일정 판정과 보안 파일 판정을 같은 엔진이 한다(앱 기본 ep3 는 일정 판정만)', () => {
  expect(sessionFormat(spec.template)).toBe('ep');
  expect(modelSupports(spec, 'ep')).toBe(true);
  expect(modelSupports(spec, 'pol')).toBe(true);
  expect(DEFAULT_MODEL_ID).toBe('student-ep3-q35-0.8b-s1-q8_0');
  expect(modelSupports(modelSpec(), 'pol')).toBe(false);
});

const POL_REQUEST = {
  messages: [
    { role: 'user' as const, content: '[task] judge-pol\n[policy]\n1 r\n[prev] -\n[draft] d' },
  ],
  responseFormat: POLICY_RESPONSE_FORMAT,
  nPredict: POLICY_JUDGE_N_PREDICT,
};

const result = (text: string, extra: object = {}) => ({
  text,
  content: text,
  interrupted: false,
  tokens_evaluated: 40,
  timings: { cache_n: 0, prompt_n: 40, prompt_ms: 50.4, predicted_n: 9, predicted_ms: 30.6 },
  ...extra,
});

beforeEach(() => {
  completion.mockReset();
  stopCompletion.mockReset();
  release.mockClear();
  getFormattedChat.mockReset().mockResolvedValue({
    type: 'jinja',
    prompt: 'PROMPT',
    generation_prompt: '<|im_start|>assistant\n',
    grammar: 'root ::= "x"',
  });
  (initLlama as jest.Mock)
    .mockReset()
    .mockResolvedValue({ completion, getFormattedChat, stopCompletion, release });
});

it('프롬프트를 스키마 없이 만든 뒤 판정 문법 · 24토큰 · 온도 0 으로 부른다', async () => {
  completion.mockResolvedValue(result('{"i":1,"t":[{"n":"pol","c":1}]}'));
  const out = await new LlamaEngine(spec, { modelPath: '/m' }).complete(POL_REQUEST);

  const [messages, template, options] = getFormattedChat.mock.calls[0];
  expect(messages).toEqual(POL_REQUEST.messages);
  expect(template).toBeNull();
  expect(options).toEqual({ enable_thinking: false });
  const params = completion.mock.calls[0][0];
  // 프롬프트 글자만 넘긴다(생성 프롬프트 · jinja 문법이 끼면 출력 앞에 붙는다).
  expect(params).toEqual({
    prompt: 'PROMPT',
    response_format: POLICY_RESPONSE_FORMAT,
    n_predict: 24,
    temperature: 0,
  });
  expect(out).toEqual({
    raw: '{"i":1,"t":[{"n":"pol","c":1}]}',
    timing: { prefillMs: 50, decodeMs: 31, promptTokens: 40, cachedTokens: 0, generatedTokens: 9 },
  });
});

it('일정 판정과 보안 파일 판정은 겹치지 않는다 — 돌던 일정 판정 → 보안 파일 판정 → 줄 선 일정 판정', async () => {
  let active = 0;
  let most = 0;
  const order: string[] = [];
  getFormattedChat.mockImplementation(async (messages: { content: string }[]) => ({
    type: 'jinja',
    prompt: `PROMPT:${messages[0].content.split('\n')[0]}`,
  }));
  completion.mockImplementation(
    async (params: { prompt: string; response_format: unknown; n_predict: number }) => {
      active += 1;
      most = Math.max(most, active);
      const kind = params.response_format === POLICY_RESPONSE_FORMAT ? 'pol' : 'sched';
      order.push(`start:${kind}`);
      await new Promise((r) => setTimeout(r, 5));
      order.push(`end:${kind}`);
      active -= 1;
      return result(kind === 'pol' ? '{"i":0,"r":"policy_ok"}' : '{"i":0,"r":"no_travel"}');
    },
  );
  const llama = new LlamaEngine(spec, { modelPath: '/m' });
  const [a, b, c] = await Promise.all([
    llama.judge(request('a')),
    llama.complete(POL_REQUEST),
    llama.judge(request('b')),
  ]);
  expect(most).toBe(1);
  expect(order).toEqual([
    'start:sched',
    'end:sched',
    'start:pol',
    'end:pol',
    'start:sched',
    'end:sched',
  ]);
  expect(a.plan).toEqual({ i: 0, r: 'no_travel' });
  expect(b.raw).toBe('{"i":0,"r":"policy_ok"}');
  expect(c.plan).toEqual({ i: 0, r: 'no_travel' });
  expect(initLlama).toHaveBeenCalledTimes(1);
  // 판정마다 자기 입력 · 문법 · 길이 — 서로 섞이지 않는다(일정은 에피소드 입력 + AgentPlan, 보안은 judge-pol + POL).
  expect(completion.mock.calls.map(([p]) => [p.prompt, p.response_format, p.n_predict])).toEqual([
    ['PROMPT:[task] judge-ep', AGENTPLAN_RESPONSE_FORMAT, 160],
    ['PROMPT:[task] judge-pol', POLICY_RESPONSE_FORMAT, POLICY_JUDGE_N_PREDICT],
    ['PROMPT:[task] judge-ep', AGENTPLAN_RESPONSE_FORMAT, 160],
  ]);
});

it('일정 판정 입력 형식이 틀려 던져도(고정 창 입력) 줄 선 보안 파일 판정은 돈다', async () => {
  completion.mockResolvedValue(result('{"i":0,"r":"policy_ok"}'));
  const llama = new LlamaEngine(spec, { modelPath: '/m' });
  const wrong = llama.judge({ ...request('a'), input: '[task] judge\n…', format: 'v1' });
  const pol = llama.complete(POL_REQUEST);
  await expect(wrong).rejects.toThrow('format mismatch');
  await expect(pol).resolves.toMatchObject({ raw: '{"i":0,"r":"policy_ok"}' });
  expect(completion).toHaveBeenCalledTimes(1);
});

it('앞 호출이 실패해도 다음 호출은 돈다', async () => {
  completion
    .mockRejectedValueOnce(new Error('native'))
    .mockResolvedValueOnce(result('{"i":0,"r":"policy_ok"}'));
  const llama = new LlamaEngine(spec, { modelPath: '/m' });
  const first = llama.judge(request('a'));
  const second = llama.complete(POL_REQUEST);
  await expect(first).rejects.toThrow('native');
  await expect(second).resolves.toMatchObject({ raw: '{"i":0,"r":"policy_ok"}' });
});

it('도는 중에 취소하면 멈추고 JudgeAbortedError', async () => {
  const controller = new AbortController();
  completion.mockImplementation(() => {
    controller.abort();
    return Promise.resolve(result('', { interrupted: true }));
  });
  await expect(
    new LlamaEngine(spec, { modelPath: '/m' }).complete(POL_REQUEST, controller.signal),
  ).rejects.toThrow('judge aborted');
  expect(stopCompletion).toHaveBeenCalled();
});

it('미리 취소됐으면 모델을 올리지도 않는다', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    new LlamaEngine(spec, { modelPath: '/m' }).complete(POL_REQUEST, controller.signal),
  ).rejects.toThrow('judge aborted');
  expect(initLlama).not.toHaveBeenCalled();
});

it('프롬프트를 만드는 사이 취소되면 완성을 시작하지 않는다', async () => {
  const controller = new AbortController();
  getFormattedChat.mockImplementation(async () => {
    controller.abort();
    return { type: 'jinja', prompt: 'PROMPT' };
  });
  await expect(
    new LlamaEngine(spec, { modelPath: '/m' }).complete(POL_REQUEST, controller.signal),
  ).rejects.toThrow('judge aborted');
  expect(completion).not.toHaveBeenCalled();
});

it('모델을 내리면 줄 선 보안 파일 판정은 돌지 않는다', async () => {
  let finish: (v: unknown) => void = () => undefined;
  completion.mockImplementationOnce(() => new Promise((r) => (finish = r)));
  const llama = new LlamaEngine(spec, { modelPath: '/m' });
  const sched = llama.judge(request('a'));
  const pol = llama.complete(POL_REQUEST);
  await new Promise((r) => setTimeout(r, 0));
  const releasing = llama.release();
  finish(result('', { interrupted: true }));
  await expect(sched).rejects.toThrow('judge aborted');
  await expect(pol).rejects.toThrow('judge aborted');
  await releasing;
  expect(completion).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
});

it('완성이 끝나면 취소 신호를 더 듣지 않는다', async () => {
  completion.mockResolvedValue(result('{"i":0,"r":"policy_ok"}'));
  const controller = new AbortController();
  await new LlamaEngine(spec, { modelPath: '/m' }).complete(POL_REQUEST, controller.signal);
  controller.abort();
  expect(stopCompletion).not.toHaveBeenCalled();
});

describe('앞줄 — 보안 파일 판정은 아직 돌지 않은 일정 판정을 기다리지 않는다(SEND 는 1.5초만 기다린다)', () => {
  /** 손으로 끝내는 완성 — 부른 차례(일정 · 보안)와 끝낼 손잡이를 남긴다. */
  function manualCompletion() {
    const calls: { kind: 'pol' | 'sched'; finish: (r: object) => void }[] = [];
    completion.mockImplementation(
      (params: { response_format: unknown }) =>
        new Promise((resolve) => {
          const kind = params.response_format === POLICY_RESPONSE_FORMAT ? 'pol' : 'sched';
          calls.push({ kind, finish: resolve });
        }),
    );
    return { calls, kinds: () => calls.map((c) => c.kind) };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const SCHED_OK = result('{"i":0,"r":"no_travel"}');
  const POL_OK = result('{"i":0,"r":"policy_ok"}');

  it('줄 선 일정 판정보다 먼저 돈다 — 돌던 일정 판정은 끊지 않고, 밀린 일정 판정도 뒤에 돈다', async () => {
    const { calls, kinds } = manualCompletion();
    const llama = new LlamaEngine(spec, { modelPath: '/m' });
    const a = llama.judge(request('a'));
    const b = llama.judge(request('b'));
    await flush();
    const pol = llama.complete(POL_REQUEST);
    await flush();
    expect(kinds()).toEqual(['sched']);
    expect(stopCompletion).not.toHaveBeenCalled();

    calls[0]!.finish(SCHED_OK);
    await expect(a).resolves.toMatchObject({ plan: { i: 0, r: 'no_travel' } });
    await flush();
    expect(kinds()).toEqual(['sched', 'pol']);

    calls[1]!.finish(POL_OK);
    await expect(pol).resolves.toMatchObject({ raw: '{"i":0,"r":"policy_ok"}' });
    await flush();
    expect(kinds()).toEqual(['sched', 'pol', 'sched']);
    calls[2]!.finish(SCHED_OK);
    await expect(b).resolves.toMatchObject({ plan: { i: 0, r: 'no_travel' } });
  });

  it('줄에서 기다리던 보안 파일 판정을 취소하면 바로 빠진다 — 차례를 기다리지 않고, 다음 일정 판정이 돈다', async () => {
    const { calls, kinds } = manualCompletion();
    const llama = new LlamaEngine(spec, { modelPath: '/m' });
    const a = llama.judge(request('a'));
    await flush();
    const controller = new AbortController();
    const pol = llama.complete(POL_REQUEST, controller.signal);
    const b = llama.judge(request('b'));
    let polError: unknown = null;
    pol.catch((e: unknown) => {
      polError = e;
    });
    controller.abort();
    await flush();
    // 돌던 일정 판정이 끝나기 전에 이미 멈췄다 — 돌던 것은 건드리지 않는다.
    expect(polError).toBeInstanceOf(JudgeAbortedError);
    expect(stopCompletion).not.toHaveBeenCalled();

    calls[0]!.finish(SCHED_OK);
    await a;
    await flush();
    expect(kinds()).toEqual(['sched', 'sched']);
    calls[1]!.finish(SCHED_OK);
    await expect(b).resolves.toMatchObject({ plan: { i: 0, r: 'no_travel' } });
    // 빠진 판정은 프롬프트도 만들지 않았다.
    expect(getFormattedChat).toHaveBeenCalledTimes(2);
  });

  it('모델을 내리면 두 줄을 바로 비우고, 돌던 호출이 멈춰 끝난 뒤에 푼다', async () => {
    const { calls } = manualCompletion();
    const llama = new LlamaEngine(spec, { modelPath: '/m' });
    const a = llama.judge(request('a'));
    await flush();
    const b = llama.judge(request('b'));
    const pol = llama.complete(POL_REQUEST);
    const dropped: string[] = [];
    b.catch(() => dropped.push('sched'));
    pol.catch(() => dropped.push('pol'));
    const releasing = llama.release();
    await flush();
    expect(dropped.sort()).toEqual(['pol', 'sched']);
    expect(stopCompletion).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();

    calls[0]!.finish(result('', { interrupted: true }));
    await expect(a).rejects.toThrow('judge aborted');
    await releasing;
    expect(release).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    await expect(b).rejects.toThrow('judge aborted');
    await expect(pol).rejects.toThrow('judge aborted');
  });

  it('내리는 사이 새로 선 호출은 다 내린 뒤 새로 올린 모델로 돈다 — 내리는 모델을 집어 쓰지 않는다', async () => {
    const { calls } = manualCompletion();
    let released: () => void = () => undefined;
    release.mockImplementationOnce(() => new Promise<void>((r) => (released = r)));
    const llama = new LlamaEngine(spec, { modelPath: '/m' });
    const a = llama.judge(request('a'));
    await flush();
    const releasing = llama.release();
    const pol = llama.complete(POL_REQUEST);
    calls[0]!.finish(result('', { interrupted: true }));
    await expect(a).rejects.toThrow('judge aborted');
    await flush();
    // 아직 푸는 중 — 새 호출은 기다린다.
    expect(release).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    expect(initLlama).toHaveBeenCalledTimes(1);

    released();
    await releasing;
    await flush();
    expect(initLlama).toHaveBeenCalledTimes(2);
    expect(calls.map((c) => c.kind)).toEqual(['sched', 'pol']);
    calls[1]!.finish(POL_OK);
    await expect(pol).resolves.toMatchObject({ raw: '{"i":0,"r":"policy_ok"}' });
  });
});
