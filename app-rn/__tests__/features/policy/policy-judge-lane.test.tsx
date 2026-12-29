/**
 * 방 분석기의 일정 판정이 줄 서 있어도 SEND 의 보안 파일 판정은 그 뒤에서 기다리지 않는다 — 진짜 `LlamaEngine` 하나를
 * 일정 판정(`judge`)과 `LlamaPolicyJudge` · `createDeepCheck` · 입력창 훅이 같이 쓴다. llama.rn 만 흉내 — 완성은
 * 손으로 끝낸다(기기 판정처럼 오래 걸린다).
 *
 * 초안 하나에 판정은 하나만 줄에 선다(훅이 같은 글이면 다시 세우지 않고, 글이 바뀌면 옛 것을 끊는다) — 그래서 앞줄이
 * 일정 판정을 굶기지 않는다.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Pressable, View } from 'react-native';

import type { JudgeRequest } from '@/features/assistant/engine/agent-engine';
import { LlamaEngine } from '@/features/assistant/engine/llama-engine';
import { modelSpec } from '@/features/assistant/engine/model-registry';
import { createDeepCheck } from '@/features/policy/check/deep-check';
import {
  POLICY_PAUSE_MS,
  usePolicyComposerCheck,
} from '@/features/policy/check/use-policy-composer-check';
import { baseCards } from '@/features/policy/compile';
import { FakeEmbedder } from '@/features/policy/embedding/embedder';
import { POLICY_RESPONSE_FORMAT } from '@/features/policy/judge/judge-prompt';
import { LlamaPolicyJudge } from '@/features/policy/judge/policy-judge';
import { getPolicySnapshot } from '@/features/policy/policy-store';
import { computeCardVectors } from '@/features/policy/retrieval/card-vectors';
import { POLICY_TAU } from '@/features/policy/retrieval/retrieve';

const mockInit = jest.fn();
jest.mock('llama.rn', () => ({ initLlama: (...a: unknown[]) => mockInit(...a) }));
jest.mock('@/lib/haptics', () => ({
  hapticWarning: jest.fn(),
  hapticLight: jest.fn(),
  hapticSuccess: jest.fn(),
}));
jest.mock('@/features/chats/use-start-secret-conversation', () => ({
  useStartSecretConversation: () => ({ start: jest.fn(), isPending: false, isError: false }),
}));
jest.mock('@/features/chats/use-open-chat-room', () => ({ useOpenChatRoom: () => jest.fn() }));

/** 부른 완성 — 일정 · 보안, 프롬프트(입력 글 그대로), 끝낼 손잡이. */
const calls: { kind: 'pol' | 'sched'; prompt: string; finish: (r: object) => void }[] = [];
const kinds = () => calls.map((c) => c.kind);
const completion = jest.fn(
  (params: { prompt: string; response_format: unknown }) =>
    new Promise((resolve) => {
      const kind = params.response_format === POLICY_RESPONSE_FORMAT ? 'pol' : 'sched';
      calls.push({ kind, prompt: params.prompt, finish: resolve });
    }),
);
const ctx = {
  getFormattedChat: jest.fn(async (messages: { content: string }[]) => ({
    type: 'jinja',
    prompt: messages[0]!.content,
  })),
  completion,
  stopCompletion: jest.fn(),
  release: jest.fn(async () => undefined),
};

const done = (text: string) => ({
  text,
  content: text,
  interrupted: false,
  tokens_evaluated: 0,
  timings: null,
});
const SCHED_OK = done('{"i":0,"r":"no_travel"}');
const POL_OK = done('{"i":0,"r":"policy_ok"}');

const sent = jest.fn();
const DRAFT = '3분기 영업이익 잠정치 나왔는데 20% 올랐어';
const DRAFT_EDITED = '3분기 영업이익 잠정치 나왔는데 25% 올랐어';

let engine: LlamaEngine;

/** 방 분석기가 넣는 에피소드 일정 판정 — 기본 모델(pol1)의 형식이다. */
function schedule(text: string): Promise<unknown> {
  const request: JudgeRequest = {
    input: `[task] judge-ep\n[room] -\n[ep]\n1 상대: ${text}\n[target] 1`,
    route: 'ep.open',
    target: { id: 1, sender: 'peer', text, ts: 0 },
    recent: [],
    tags: [],
    plan: null,
    format: 'ep',
  };
  return engine.judge(request);
}

async function makeDeep() {
  const judge = new LlamaPolicyJudge(() => engine, modelSpec().id);
  // 모든 글이 같은 벡터 — 점수 1(τ 위)이라 늘 판정까지 간다.
  const embedder = new FakeEmbedder(() => [1, 0]);
  const base = await computeCardVectors(baseCards(), embedder);
  return createDeepCheck({
    snapshot: getPolicySnapshot,
    embedder: async () => embedder,
    judge: () => judge,
    tau: POLICY_TAU,
    ensureVectors: async () => ({ user: null, base }),
  });
}

function Harness({ draft, deep }: { draft: string; deep: Awaited<ReturnType<typeof makeDeep>> }) {
  const check = usePolicyComposerCheck({
    enabled: true,
    roomKey: 'normal:bob',
    peerUserId: 'bob',
    draft,
    prev: null,
    secretAllowed: true,
    sourceDraftKey: 'normal:bob',
    onSendAnyway: sent,
    deepCheck: deep,
  });
  return (
    <View>
      <Pressable
        testID="send"
        onPress={() => {
          if (!check.interceptSend(draft)) sent(draft);
        }}
      />
      {check.sheet}
    </View>
  );
}

/** 엔진 · 검색 · 훅의 이어진 비동기를 다 흘려보낸다. */
async function settle() {
  for (let k = 0; k < 5; k += 1) await act(async () => {});
}

async function finish(index: number, r: object) {
  await act(async () => {
    calls[index]!.finish(r);
  });
  await settle();
}

beforeEach(() => {
  jest.useFakeTimers();
  sent.mockClear();
  completion.mockClear();
  ctx.stopCompletion.mockClear();
  calls.length = 0;
  mockInit.mockReset().mockResolvedValue(ctx);
  engine = new LlamaEngine(modelSpec(), { modelPath: '/m.gguf' });
});

afterEach(() => {
  jest.useRealTimers();
});

it('일정 판정이 줄 서 있어도 SEND 의 판정은 돌던 것 바로 다음에 돌고 끝나면 보낸다 — 밀린 일정 판정은 그 뒤에', async () => {
  const deep = await makeDeep();
  const view = await render(<Harness draft={DRAFT} deep={deep} />);
  try {
    const a = schedule('a');
    const b = schedule('b');
    await settle();
    expect(kinds()).toEqual(['sched']);

    await act(async () => {
      fireEvent.press(screen.getByTestId('send'));
    });
    await settle();
    // 돌던 일정 판정은 끊지 않는다.
    expect(kinds()).toEqual(['sched']);
    expect(ctx.stopCompletion).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();

    await finish(0, SCHED_OK);
    await expect(a).resolves.toBeTruthy();
    expect(kinds()).toEqual(['sched', 'pol']);

    await finish(1, POL_OK);
    expect(sent).toHaveBeenCalledWith(DRAFT);
    expect(kinds()).toEqual(['sched', 'pol', 'sched']);
    await finish(2, SCHED_OK);
    await expect(b).resolves.toBeTruthy();
  } finally {
    await view.unmount();
  }
});

it('초안 하나에 판정 하나 — SEND 는 입력 멈춤에 세운 판정을 기다리고, 글을 고치면 옛 판정은 줄에서 바로 빠진다', async () => {
  const deep = await makeDeep();
  const complete = jest.spyOn(engine, 'complete');
  const view = await render(<Harness draft={DRAFT} deep={deep} />);
  try {
    const a = schedule('a');
    const b = schedule('b');
    await settle();

    // 입력 멈춤 → 앞줄에 하나. 같은 글의 SEND 는 새로 세우지 않는다.
    await act(async () => {
      jest.advanceTimersByTime(POLICY_PAUSE_MS);
    });
    await settle();
    await act(async () => {
      fireEvent.press(screen.getByTestId('send'));
    });
    await settle();
    expect(complete).toHaveBeenCalledTimes(1);
    // 기다리던 SEND 를 거두고(글이 바뀜) 옛 판정을 끊는다 — 고친 글의 입력 멈춤이 새로 하나 세운다.
    await view.rerender(<Harness draft={DRAFT_EDITED} deep={deep} />);
    await act(async () => {
      jest.advanceTimersByTime(POLICY_PAUSE_MS);
    });
    await settle();
    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete.mock.calls[0]![1]!.aborted).toBe(true);
    expect(kinds()).toEqual(['sched']);

    await finish(0, SCHED_OK);
    await expect(a).resolves.toBeTruthy();
    expect(kinds()).toEqual(['sched', 'pol']);
    expect(calls[1]!.prompt).toContain(`[draft] ${DRAFT_EDITED}`);

    await finish(1, POL_OK);
    expect(kinds()).toEqual(['sched', 'pol', 'sched']);
    await finish(2, SCHED_OK);
    await expect(b).resolves.toBeTruthy();
    // 끊긴 옛 판정은 완성까지 가지 않았다 · 고친 글은 아직 보내지 않았다(SEND 를 다시 누르지 않음).
    expect(kinds().filter((k) => k === 'pol')).toHaveLength(1);
    expect(sent).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});
