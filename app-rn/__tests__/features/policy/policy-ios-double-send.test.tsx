/**
 * iOS — 보안 확인을 기다리는 동안 한 번 더 누르면 같은 글이 두 번 나가지 않는다.
 *
 * iOS 입력창은 보내기 전에 조합을 확정한다(비동기). 붙잡힌 누름 뒤 아무 반응이 없어 또 누르면 그 확정은
 * 입력창에 글이 있을 때 읽힌다. 그사이 확인이 깨끗하게 끝나 자동으로 보내고 입력창을 비운 뒤 그 확정이
 * 오면, 예전에는 비운 입력창에서 옛 글로 다시 묻고 다시 보냈다. 실제 입력창 + 실제 훅. 값은 지어낸 것이다.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React, { useState } from 'react';
import { View } from 'react-native';

import { useToastStore } from '@/components/toast';
import { useChatDraftStore } from '@/features/chats/chat-draft-store';
import { ComposerBar } from '@/features/chats/components/composer-bar';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import type {
  DeepCheck,
  DeepCheckInput,
  DeepCheckResult,
} from '@/features/policy/check/deep-check';
import { usePolicySessionStore } from '@/features/policy/check/policy-session-store';
import {
  POLICY_CHECKING_DELAY_MS,
  POLICY_SEND_WAIT_MS,
  usePolicyComposerCheck,
} from '@/features/policy/check/use-policy-composer-check';
import { usePolicyStore } from '@/features/policy/policy-store';
import { useAuthStore } from '@/store/auth-store';

jest.mock('@/features/chats/send-sound', () => ({ playSendSound: jest.fn() }));
jest.mock('@/lib/haptics', () => ({
  hapticWarning: jest.fn(),
  hapticLight: jest.fn(),
  hapticSuccess: jest.fn(),
}));
jest.mock('@/features/chats/use-start-secret-conversation', () => ({
  useStartSecretConversation: () => ({ start: jest.fn(), isPending: false, isError: false }),
}));
jest.mock('@/features/chats/use-open-chat-room', () => ({ useOpenChatRoom: () => jest.fn() }));

/** iOS 조합 확정 — 손으로 푸는 약속. */
const mockCommits: ((text: string | null) => void)[] = [];
jest.mock('@/features/chats/text-composition', () => ({
  canCommitTextComposition: () => true,
  commitTextComposition: () => new Promise<string | null>((resolve) => mockCommits.push(resolve)),
}));

const TEXT = '오늘 3시에 보자';
const sent: string[] = [];

function manualDeep() {
  const calls: { input: DeepCheckInput; resolve: (r: DeepCheckResult) => void }[] = [];
  const fn: DeepCheck = (input) => new Promise((resolve) => calls.push({ input, resolve }));
  return { fn, calls };
}

/** 스레드처럼 — 보내면 입력창을 비운다. `clearLate` 면 비우기가 한 박자 늦게 그려진다. */
function Thread({ deep, clearLate = false }: { deep: DeepCheck; clearLate?: boolean }) {
  const [draft, setDraft] = useState(TEXT);
  const send = (text: string) => {
    if (text.trim() === '') return;
    sent.push(text);
    if (clearLate) setTimeout(() => setDraft(''), 0);
    else setDraft('');
  };
  const check = usePolicyComposerCheck({
    enabled: true,
    roomKey: 'normal:bob',
    peerUserId: 'bob',
    draft,
    prev: null,
    secretAllowed: true,
    sourceDraftKey: 'normal:bob',
    onSendAnyway: send,
    deepCheck: deep,
  });
  return (
    <View>
      <ComposerBar
        testIDPrefix="t"
        value={draft}
        onChangeText={setDraft}
        onSend={send}
        interceptSend={check.interceptSend}
      />
      {check.sheet}
    </View>
  );
}

async function pressSend() {
  await act(async () => {
    fireEvent.press(screen.getByTestId('t-send'));
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  sent.length = 0;
  mockCommits.length = 0;
  useChatDraftStore.getState().clearAll();
  usePolicySessionStore.getState().reset();
  usePolicyStore.getState().reset();
  usePolicyStore.setState({ account: 'alice', hydrated: true });
  useAuthStore.setState({ username: 'alice' });
  useSecretModuleStore.setState({ moduleExpected: false, phase: 'idle' });
  useToastStore.getState().dismiss();
});

afterEach(() => {
  jest.useRealTimers();
});

it.each([
  ['비운 뒤 늦은 확정이 온다', false],
  ['비우기가 그려지기 전에 늦은 확정이 온다', true],
])('%s — 한 번만 나가고 다시 묻지 않는다', async (_, clearLate) => {
  const deep = manualDeep();
  await render(<Thread deep={deep.fn} clearLate={clearLate} />);
  // 첫 누름 — 확정 → 붙잡힘(2단계 기다림).
  await pressSend();
  await act(async () => mockCommits[0]!(TEXT));
  expect(deep.calls).toHaveLength(1);
  expect(sent).toEqual([]);
  // 반응이 없어 또 누름 — 이 확정은 입력창에 글이 있을 때 읽혔다.
  await pressSend();
  expect(mockCommits).toHaveLength(2);
  // 확인이 깨끗하게 끝나 자동으로 보낸다.
  await act(async () => deep.calls[0]!.resolve({ hit: null, judged: true }));
  expect(sent).toEqual([TEXT]);
  // 두 번째 누름의 확정이 늦게 온다.
  await act(async () => mockCommits[1]!(TEXT));
  await act(async () => {
    jest.advanceTimersByTime(POLICY_CHECKING_DELAY_MS + POLICY_SEND_WAIT_MS);
  });
  expect(deep.calls).toHaveLength(1);
  expect(screen.queryByTestId('policy-send-sheet')).toBeNull();
  expect(sent).toEqual([TEXT]);
});

it('보낸 뒤 같은 글을 다시 쓰면 새 글이다 — 다시 묻고 보낸다', async () => {
  const deep = manualDeep();
  await render(<Thread deep={deep.fn} />);
  await pressSend();
  await act(async () => mockCommits[0]!(TEXT));
  await act(async () => deep.calls[0]!.resolve({ hit: null, judged: true }));
  expect(sent).toEqual([TEXT]);
  // 같은 글을 다시 친다.
  await act(async () => fireEvent.changeText(screen.getByTestId('t-input'), TEXT));
  await pressSend();
  await act(async () => mockCommits[1]!(TEXT));
  expect(deep.calls).toHaveLength(2);
  await act(async () => deep.calls[1]!.resolve({ hit: null, judged: true }));
  expect(sent).toEqual([TEXT, TEXT]);
});
