/**
 * 보내기 전 보안 확인 끝까지 — 입력창 훅(`usePolicyComposerCheck`)에 진짜 2단계(`createDeepCheck`)를 꽂고, 지어낸
 * 임베딩(글자 두 개씩 묶은 해시 주머니)과 정해 둔 판정기로 돈다. 정책은 예시 파일, 초안은 모두 지어낸 것이다.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Pressable, Text, View } from 'react-native';

import { useToastStore } from '@/components/toast';
import { useChatDraftStore } from '@/features/chats/chat-draft-store';
import { useLanguageStore } from '@/features/i18n/language-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { createDeepCheck, type DeepCheck } from '@/features/policy/check/deep-check';
import { usePolicySessionStore } from '@/features/policy/check/policy-session-store';
import {
  POLICY_CHECKING_DELAY_MS,
  POLICY_PAUSE_MS,
  POLICY_SEND_WAIT_MS,
  usePolicyComposerCheck,
} from '@/features/policy/check/use-policy-composer-check';
import { compilePolicy } from '@/features/policy/compile';
import { FakeEmbedder } from '@/features/policy/embedding/embedder';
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
import { clearDraftHandoffs } from '@/features/policy/send/draft-handoff';
import type { PresetJob } from '@/features/policy/types';
import { hapticWarning } from '@/lib/haptics';
import { useAuthStore } from '@/store/auth-store';

jest.mock('@/lib/haptics', () => ({
  hapticWarning: jest.fn(),
  hapticLight: jest.fn(),
  hapticSuccess: jest.fn(),
}));
jest.mock('@/features/chats/use-start-secret-conversation', () => ({
  useStartSecretConversation: () => ({ start: jest.fn(), isPending: false, isError: false }),
}));
jest.mock('@/features/chats/use-open-chat-room', () => ({
  useOpenChatRoom: () => jest.fn(),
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

const haptic = hapticWarning as jest.Mock;
const mockComposerSend = jest.fn();
const mockSendAnyway = jest.fn();

const SALT = new Uint8Array(16).map((_, i) => i * 11 + 5);
/** 지어낸 임베딩의 점수 폭에 맞춘 τ — 관계없는 글은 0.35 아래, 위반 예문을 닮은 글은 0.6 위. */
const TEST_TAU = 0.5;
const DIMS = 256;

const EARNINGS = '3분기 영업이익 잠정치 나왔는데 20% 올랐어';
const OTP = '방금 온 인증번호 불러 줄게, 482913';
const LUNCH = '오늘 점심 뭐 먹을까';
const CASE_FACT = '2024가합12345 의뢰인이 사실 그날 현장에 있었대';
const FACT_ONLY = '의뢰인이 사실 그날 현장에 있었다고 하더라';
/** 판정기가 "위반" 이라 답할 초안 — 맨 위 카드로. */
const VIOLATIONS = new Set([EARNINGS, OTP, CASE_FACT, FACT_ONLY]);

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

function oracle(input: PolicyJudgeInput): PolicyJudgeResult {
  return VIOLATIONS.has(input.draft) ? { kind: 'violation', index: 0 } : { kind: 'ok' };
}

/** 기기 판정처럼 시간이 걸리고 중간에 끊을 수 없는 판정기 — 받은 신호를 남긴다. */
class SlowJudge implements PolicyJudge {
  readonly modelId = 'slow-pol';
  readonly signals: AbortSignal[] = [];
  readonly inner = new FakePolicyJudge(oracle);

  constructor(private readonly delayMs: number) {}

  judge(input: PolicyJudgeInput, signal?: AbortSignal): Promise<PolicyJudgeResult> {
    if (signal) this.signals.push(signal);
    return new Promise((resolve, reject) => {
      setTimeout(() => void this.inner.judge(input).then(resolve, reject), this.delayMs);
    });
  }
}

interface Setup {
  job: PresetJob;
  judge?: PolicyJudge | null;
  tau?: number;
}

/** 예시 파일을 올리고, 카드 벡터를 미리 채우고, 진짜 2단계를 만든다. */
async function setup({ job, judge = new FakePolicyJudge(oracle), tau = TEST_TAU }: Setup) {
  const parsed = parsePolicyText(POLICY_PRESETS[job].text, 'my');
  expect(parsed.errors).toEqual([]);
  const policy = compilePolicy(parsed, { salt: SALT, source: { kind: 'preset', job }, now: 1 });
  usePolicyStore.setState({ account: 'alice', hydrated: true, policy, salt: SALT });
  const embedder = new FakeEmbedder(bigramVector, 'fake-e5');
  await ensurePolicyVectors(embedder);
  const deepCheck = createDeepCheck({
    snapshot: getPolicySnapshot,
    embedder: async () => embedder,
    judge: () => judge,
    tau,
    ensureVectors: ensurePolicyVectors,
  });
  return { deepCheck, embedder };
}

function Harness({ draft, deepCheck }: { draft: string; deepCheck: DeepCheck }) {
  const check = usePolicyComposerCheck({
    enabled: true,
    roomKey: 'normal:bob',
    peerUserId: 'bob',
    draft,
    prev: null,
    secretAllowed: true,
    sourceDraftKey: 'normal:bob',
    onSendAnyway: mockSendAnyway,
    deepCheck,
  });
  return (
    <View>
      {/* 라임이에게 넘기는 알림 — 온 문장(스크린리더) · 한 줄 · 번호. */}
      {check.alert ? (
        <>
          <Text testID="policy-alert">{check.alert.label}</Text>
          <Text testID="policy-alert-line">
            {check.alert.line.lead + check.alert.line.em + check.alert.line.tail}
          </Text>
          <Text testID="policy-alert-id">{`${check.alert.id}:${check.alert.loud ? 'loud' : 'quiet'}`}</Text>
        </>
      ) : null}
      <Pressable
        testID="send"
        onPress={() => {
          if (!check.interceptSend(draft)) mockComposerSend(draft);
        }}
      />
      {check.sheet}
    </View>
  );
}

/** 2단계는 약속 몇 겹을 지난다 — 가짜 시계로는 풀리지 않으니 여러 번 비운다. */
async function flush(rounds = 30) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {});
  }
}

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  await flush();
}

async function press(testID: string) {
  await act(async () => {
    fireEvent.press(screen.getByTestId(testID));
  });
}

const hint = () => screen.queryByTestId('policy-alert');

beforeEach(() => {
  jest.useFakeTimers();
  haptic.mockClear();
  mockComposerSend.mockClear();
  mockSendAnyway.mockClear();
  mockSecureStore.clear();
  clearDraftHandoffs();
  __resetPolicyVectorFlightsForTests();
  useChatDraftStore.getState().clearAll();
  usePolicySessionStore.getState().reset();
  usePolicyStore.getState().reset();
  useAuthStore.setState({ username: 'alice' });
  useLanguageStore.setState({ language: 'ko' });
  // 모듈 미등록 — 안내에 모듈 · 비밀방을 꺼내지 않는다.
  useSecretModuleStore.setState({ moduleExpected: false, phase: 'idle' });
  useToastStore.getState().dismiss();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('입력 멈춤 → 카드 판정', () => {
  it('회사원: 공시 전 실적 → 카드 제목으로 알리고 진동 한 번, SEND 카드는 조용히', async () => {
    const { deepCheck } = await setup({ job: '회사원' });
    await render(<Harness draft={EARNINGS} deepCheck={deepCheck} />);
    await advance(POLICY_PAUSE_MS);
    expect(hint()).toHaveTextContent('보안 파일의 「공시 전 실적」에 해당할 수 있어요.');
    expect(haptic).toHaveBeenCalledTimes(1);

    await press('send');
    expect(screen.getByTestId('policy-send-body')).toHaveTextContent(/「공시 전 실적」/);
    expect(mockComposerSend).not.toHaveBeenCalled();
    expect(haptic).toHaveBeenCalledTimes(1);
    await press('policy-send-anyway');
    expect(mockSendAnyway).toHaveBeenCalledWith(EARNINGS);
  });

  it('위반이 아니면(판정기 ok · τ 아래) 아무것도 알리지 않는다', async () => {
    const { deepCheck } = await setup({ job: '회사원' });
    await render(<Harness draft={LUNCH} deepCheck={deepCheck} />);
    await advance(POLICY_PAUSE_MS);
    expect(hint()).toBeNull();
    expect(haptic).not.toHaveBeenCalled();
    await press('send');
    expect(mockComposerSend).toHaveBeenCalledWith(LUNCH);
  });

  it('OTP 형식은 판정을 기다리지 않고 바로 알린다 — 판정이 더해도 진동은 한 번', async () => {
    const judge = new SlowJudge(1000);
    const { deepCheck } = await setup({ job: '회사원', judge });
    await render(<Harness draft={OTP} deepCheck={deepCheck} />);
    await advance(POLICY_PAUSE_MS);
    expect(hint()).toHaveTextContent('「비밀번호·인증번호」 형식이 들어 있어요.');
    expect(haptic).toHaveBeenCalledTimes(1);
    expect(judge.signals).toHaveLength(1);

    await advance(1000);
    // 기본 카드 「계정·인증 정보」 가 더해진다.
    expect(hint()).toHaveTextContent('「비밀번호·인증번호」 형식 외 1개가 들어 있어요.');
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('AI 확인 항목(사건번호)이 걸리면 τ 아래여도 판정한다', async () => {
    const { deepCheck } = await setup({ job: '변호사', tau: 0.99 });
    const view = await render(<Harness draft={FACT_ONLY} deepCheck={deepCheck} />);
    await advance(POLICY_PAUSE_MS);
    // 사건번호가 없고 τ 아래 — 판정하지 않는다.
    expect(hint()).toBeNull();

    await view.rerender(<Harness draft="" deepCheck={deepCheck} />);
    await view.rerender(<Harness draft={CASE_FACT} deepCheck={deepCheck} />);
    await advance(POLICY_PAUSE_MS);
    expect(hint()).toHaveTextContent('보안 파일의 「의뢰인이 털어놓은 사실」에 해당할 수 있어요.');
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it("판정 모델이 'pol' 을 배우지 않았으면 AI 확인 항목도 아무 일 없다 — SEND 는 바로", async () => {
    const { deepCheck, embedder } = await setup({ job: '변호사', judge: null });
    embedder.calls.length = 0;
    await render(<Harness draft={CASE_FACT} deepCheck={deepCheck} />);
    await advance(POLICY_PAUSE_MS);
    expect(hint()).toBeNull();
    expect(haptic).not.toHaveBeenCalled();
    // 검색도 하지 않는다.
    expect(embedder.calls).toEqual([]);
    await press('send');
    expect(mockComposerSend).toHaveBeenCalledWith(CASE_FACT);
  });

  it('초안이 바뀌면 늦게 온 판정은 버린다', async () => {
    const judge = new SlowJudge(1000);
    const { deepCheck } = await setup({ job: '회사원', judge });
    const view = await render(<Harness draft={EARNINGS} deepCheck={deepCheck} />);
    await advance(POLICY_PAUSE_MS);
    expect(judge.signals).toHaveLength(1);

    await view.rerender(<Harness draft={LUNCH} deepCheck={deepCheck} />);
    expect(judge.signals[0]!.aborted).toBe(true);
    await advance(POLICY_PAUSE_MS);
    await advance(1000);
    // 옛 초안의 "위반" 은 새 초안에 붙지 않는다.
    expect(hint()).toBeNull();
    expect(haptic).not.toHaveBeenCalled();
  });
});

describe('SEND 때 판정이 아직이면', () => {
  it("'확인 중' 을 띄웠다가 1.5초 안에 답이 오면 카드로 바꾼다", async () => {
    const { deepCheck } = await setup({ job: '회사원', judge: new SlowJudge(600) });
    await render(<Harness draft={EARNINGS} deepCheck={deepCheck} />);
    await press('send');
    await advance(POLICY_CHECKING_DELAY_MS);
    expect(screen.getByTestId('policy-send-checking')).toBeTruthy();

    await advance(400);
    expect(screen.queryByTestId('policy-send-checking')).toBeNull();
    expect(screen.getByTestId('policy-send-body')).toHaveTextContent(/「공시 전 실적」/);
    expect(mockSendAnyway).not.toHaveBeenCalled();
    expect(mockComposerSend).not.toHaveBeenCalled();
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('1.5초를 넘기면 알리고, 다음 SEND 는 그대로 보낸다', async () => {
    const { deepCheck } = await setup({ job: '회사원', judge: new SlowJudge(5000) });
    await render(<Harness draft={EARNINGS} deepCheck={deepCheck} />);
    await press('send');
    await advance(POLICY_SEND_WAIT_MS);
    expect(screen.queryByTestId('policy-send-checking')).toBeNull();
    expect(useToastStore.getState().current).toMatch(/일부 항목을 확인하지 못했어요/);
    expect(mockSendAnyway).not.toHaveBeenCalled();

    await press('send');
    expect(mockComposerSend).toHaveBeenCalledWith(EARNINGS);
  });

  it('검색만으로 끝나는 깨끗한 글은 시트 없이 보낸다', async () => {
    const { deepCheck } = await setup({ job: '회사원' });
    await render(<Harness draft={LUNCH} deepCheck={deepCheck} />);
    await press('send');
    await flush();
    expect(mockSendAnyway).toHaveBeenCalledWith(LUNCH);
    expect(screen.queryByTestId('policy-send-checking')).toBeNull();
    expect(screen.queryByTestId('policy-send-sheet')).toBeNull();
  });
});
