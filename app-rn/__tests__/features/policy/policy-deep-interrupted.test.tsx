/**
 * 입력 멈춤 2단계가 도는 사이 앱이 백그라운드로 가 모델을 내리면(`releaseEngine` → 판정 멈춤) — 그 초안은 확인하지
 * 못한 것이다. 돌아와 같은 글로 누른 SEND 는 다시 확인한다(깨끗한 결과로 남겨 그대로 보내지 않는다).
 *
 * 진짜 `LlamaEngine` · `LlamaPolicyJudge` · `createDeepCheck` 로 돈다. llama.rn 만 흉내 — 완성은 `stopCompletion`
 * 이 올 때까지 끝나지 않는다(기기 판정처럼 오래 걸린다).
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Pressable, View } from 'react-native';

import { LlamaEngine } from '@/features/assistant/engine/llama-engine';
import { modelSpec } from '@/features/assistant/engine/model-registry';
import { createDeepCheck } from '@/features/policy/check/deep-check';
import {
  POLICY_CHECKING_DELAY_MS,
  POLICY_PAUSE_MS,
  POLICY_SEND_WAIT_MS,
  usePolicyComposerCheck,
} from '@/features/policy/check/use-policy-composer-check';
import { baseCards } from '@/features/policy/compile';
import { FakeEmbedder } from '@/features/policy/embedding/embedder';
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

// 기기 판정처럼 오래 걸리는 완성 — stopCompletion 이 오면 interrupted 로 끝난다.
let pending: ((r: unknown) => void) | null = null;
const completion = jest.fn(
  () =>
    new Promise((resolve) => {
      pending = resolve;
    }),
);
const ctx = {
  getFormattedChat: jest.fn(async () => ({ type: 'jinja', prompt: 'P' })),
  completion,
  stopCompletion: jest.fn(() => {
    pending?.({ text: '', content: '', interrupted: true, tokens_evaluated: 0, timings: null });
    pending = null;
  }),
  release: jest.fn(async () => undefined),
};

const sent = jest.fn();
const DRAFT = '3분기 영업이익 잠정치 나왔는데 20% 올랐어';

/** assistantService 처럼 — 내리면 엔진을 버리고 다음에 새로 만든다. */
let engine: LlamaEngine | null = null;
const getEngine = () => (engine ??= new LlamaEngine(modelSpec(), { modelPath: '/m.gguf' }));

async function makeDeep() {
  const judge = new LlamaPolicyJudge(getEngine, modelSpec().id);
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

/** 앱이 백그라운드로 — `assistantService.releaseEngine` 과 같다. */
async function background() {
  const old = engine;
  engine = null;
  await act(async () => {
    await old?.release();
  });
}

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  sent.mockClear();
  completion.mockClear();
  pending = null;
  engine = null;
  mockInit.mockResolvedValue(ctx);
});

afterEach(() => {
  jest.useRealTimers();
});

it('입력 멈춤 판정이 백그라운드로 끊기면 — 돌아와 누른 SEND 가 다시 확인한다(그대로 보내지 않는다)', async () => {
  const deep = await makeDeep();
  const view = await render(<Harness draft={DRAFT} deep={deep} />);
  try {
    await advance(POLICY_PAUSE_MS);
    await act(async () => {});
    expect(completion).toHaveBeenCalledTimes(1);

    await background();

    await act(async () => {
      fireEvent.press(screen.getByTestId('send'));
    });
    await act(async () => {});
    // 새로 판정한다 — 끝날 때까지 보내지 않고 '확인 중' 을 띄운다.
    expect(completion).toHaveBeenCalledTimes(2);
    await advance(POLICY_CHECKING_DELAY_MS);
    expect(screen.getByTestId('policy-send-checking')).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
    await advance(POLICY_SEND_WAIT_MS);
    expect(sent).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it('SEND 가 기다리는 사이 백그라운드로 끊기면 — 확인하지 못한 글은 보내지 않고, 다음 SEND 가 다시 확인한다', async () => {
  const deep = await makeDeep();
  const view = await render(<Harness draft={DRAFT} deep={deep} />);
  try {
    // 멈추기 전에 바로 누른다 — SEND 가 2단계를 시작해 기다린다.
    await act(async () => {
      fireEvent.press(screen.getByTestId('send'));
    });
    await act(async () => {});
    expect(completion).toHaveBeenCalledTimes(1);
    await advance(POLICY_CHECKING_DELAY_MS);
    expect(screen.getByTestId('policy-send-checking')).toBeTruthy();

    await background();
    await act(async () => {});
    expect(sent).not.toHaveBeenCalled();
    expect(screen.queryByTestId('policy-send-checking')).toBeNull();

    await act(async () => {
      fireEvent.press(screen.getByTestId('send'));
    });
    await act(async () => {});
    expect(completion).toHaveBeenCalledTimes(2);
    expect(sent).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});
