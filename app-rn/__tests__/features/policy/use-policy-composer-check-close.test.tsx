/**
 * 보내기 전 보안 확인 — 바깥 · 뒤로 = 취소는 시트가 **내려가기 시작할 때** 건다.
 *
 * 공용 시트는 내려간 뒤(200ms)에야 `onClose` 를 부른다. 그 사이 늦게 온 결과가 그대로 움직이면
 * 취소한 글이 나가거나, 카드가 떴다가 곧 치워지거나(다음 SEND 는 카드 없이 나감), 취소한 비밀방으로
 * 데려갔다. 여기서는 퇴장을 200ms 뒤로 미뤄 그 구간을 재현한다. 값은 모두 지어낸 것이다.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Pressable, View } from 'react-native';

import { useToastStore } from '@/components/toast';
import { useChatDraftStore } from '@/features/chats/chat-draft-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import type {
  DeepCheck,
  DeepCheckInput,
  DeepCheckResult,
} from '@/features/policy/check/deep-check';
import { usePolicySessionStore } from '@/features/policy/check/policy-session-store';
import {
  POLICY_CHECKING_DELAY_MS,
  usePolicyComposerCheck,
  type PolicyComposerCheckInput,
} from '@/features/policy/check/use-policy-composer-check';
import { usePolicyStore } from '@/features/policy/policy-store';
import { clearDraftHandoffs, takeDraftHandoff } from '@/features/policy/send/draft-handoff';
import type { PolicyHit } from '@/features/policy/types';
import { useAuthStore } from '@/store/auth-store';

/** 실제 퇴장처럼 200ms 뒤에 끝난다(여러 번 불려도 한 번). */
const EXIT_MS = 200;
jest.mock('@/components/use-sheet-entrance', () => {
  const { useRef } = jest.requireActual('react');
  return {
    useSheetMotion: () => {
      const motion = useRef(null);
      if (motion.current === null) {
        let closing = false;
        motion.current = {
          scrimStyle: {},
          sheetStyle: {},
          onSheetLayout: () => {},
          animateOut: (done: () => void) => {
            if (closing) return;
            closing = true;
            setTimeout(done, 200);
          },
        };
      }
      return motion.current;
    },
  };
});

jest.mock('@/lib/haptics', () => ({
  hapticWarning: jest.fn(),
  hapticLight: jest.fn(),
  hapticSuccess: jest.fn(),
}));

const mockStart = jest.fn<Promise<string | null>, [string]>();
jest.mock('@/features/chats/use-start-secret-conversation', () => ({
  useStartSecretConversation: () => ({ start: mockStart, isPending: false, isError: false }),
}));
const mockOpenRoom = jest.fn();
jest.mock('@/features/chats/use-open-chat-room', () => ({
  useOpenChatRoom: () => mockOpenRoom,
}));

const mockComposerSend = jest.fn();
const mockSendAnyway = jest.fn();

const CLEAN = '3분기 실적 좋아';
const RRN_DRAFT = '내 번호 900101-1234567 이야';
const SOURCE_KEY = 'normal:bob';
const CARD_HIT: PolicyHit = {
  key: 'card:my-03',
  kind: 'card',
  label: '공시 전 실적',
  origin: 'my',
};

type HarnessProps = { draft: string } & Partial<PolicyComposerCheckInput>;

function Harness({ draft, ...over }: HarnessProps) {
  const check = usePolicyComposerCheck({
    enabled: true,
    roomKey: 'normal:bob',
    peerUserId: 'bob',
    draft,
    prev: null,
    secretAllowed: true,
    sourceDraftKey: SOURCE_KEY,
    onSendAnyway: mockSendAnyway,
    deepCheck: null,
    ...over,
  });
  return (
    <View>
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

function manualDeep() {
  const calls: {
    input: DeepCheckInput;
    signal: AbortSignal;
    resolve: (r: DeepCheckResult) => void;
  }[] = [];
  const fn: DeepCheck = (input, signal) =>
    new Promise((resolve) => calls.push({ input, signal, resolve }));
  return { fn, calls };
}

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

async function press(testID: string) {
  await act(async () => {
    fireEvent.press(screen.getByTestId(testID));
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  mockComposerSend.mockClear();
  mockSendAnyway.mockClear();
  mockStart.mockReset();
  mockOpenRoom.mockClear();
  clearDraftHandoffs();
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

describe('확인 중에 바깥을 눌러 취소', () => {
  it('내려가는 사이 깨끗한 결과가 와도 보내지 않는다', async () => {
    const deep = manualDeep();
    await render(<Harness draft={CLEAN} deepCheck={deep.fn} />);
    await press('send');
    await advance(POLICY_CHECKING_DELAY_MS);
    expect(screen.getByTestId('policy-send-checking')).toBeTruthy();
    await press('policy-send-backdrop');
    await advance(EXIT_MS / 4);
    await act(async () => deep.calls[0]!.resolve({ hit: null, judged: true }));
    await advance(EXIT_MS);
    expect(mockSendAnyway).not.toHaveBeenCalled();
    expect(mockComposerSend).not.toHaveBeenCalled();
    expect(screen.queryByTestId('policy-send-sheet')).toBeNull();
  });

  it('내려가는 사이 걸린 결과가 와도 카드를 띄우지 않고, 다음 SEND 에 카드로 묻는다', async () => {
    const deep = manualDeep();
    await render(<Harness draft={CLEAN} deepCheck={deep.fn} />);
    await press('send');
    await advance(POLICY_CHECKING_DELAY_MS);
    await press('policy-send-backdrop');
    await advance(EXIT_MS / 4);
    await act(async () => deep.calls[0]!.resolve({ hit: CARD_HIT, judged: true }));
    await advance(EXIT_MS);
    expect(screen.queryByTestId('policy-send-sheet')).toBeNull();
    // 취소 뒤 같은 글로 다시 SEND — 이번에는 걸린 것을 카드로 묻고 보내지 않는다.
    await press('send');
    expect(mockComposerSend).not.toHaveBeenCalled();
    expect(mockSendAnyway).not.toHaveBeenCalled();
    expect(screen.getByTestId('policy-send-body')).toHaveTextContent(/공시 전 실적/);
  });

  it('내려가는 동안의 SEND 는 닫은 뒤와 같다 — 시트가 다 내려가도 새로 띄운 카드는 남는다', async () => {
    const deep = manualDeep();
    const view = await render(<Harness draft={CLEAN} deepCheck={deep.fn} />);
    await press('send');
    await advance(POLICY_CHECKING_DELAY_MS);
    await press('policy-send-backdrop');
    // 내려가는 사이 글을 바꿔(규칙에 걸리는 글) 다시 SEND.
    await view.rerender(<Harness draft={RRN_DRAFT} deepCheck={deep.fn} />);
    await press('send');
    await advance(EXIT_MS * 2);
    expect(screen.getByTestId('policy-send-body')).toHaveTextContent(/주민등록번호|resident/);
    expect(mockComposerSend).not.toHaveBeenCalled();
  });
});

describe('[비밀방으로] 뒤 바깥을 눌러 취소', () => {
  beforeEach(() => {
    useSecretModuleStore.setState({ moduleExpected: true, phase: 'ready' });
    useChatDraftStore.getState().setDraft(SOURCE_KEY, RRN_DRAFT);
  });

  it('내려가는 사이 방이 열려도 데려가지 않고 넣어 둔 글을 거둔다', async () => {
    let finish: (room: string | null) => void = () => undefined;
    mockStart.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-secret');
    await press('policy-send-backdrop');
    await advance(EXIT_MS / 4);
    await act(async () => finish('sd_room'));
    await advance(EXIT_MS);
    expect(mockOpenRoom).not.toHaveBeenCalled();
    expect(takeDraftHandoff('bob')).toBeNull();
    expect(mockSendAnyway).not.toHaveBeenCalled();
  });

  // 열기(BLE · 서버)가 끝나기 전 — 그사이 목록에서 연 같은 상대의 비밀방이 취소한 글을 꺼내 가면 안 된다.
  it('열기가 끝나기 전이라도 취소한 순간 넣어 둔 글을 뺀다', async () => {
    mockStart.mockImplementation(() => new Promise(() => undefined));
    await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-secret');
    await press('policy-send-backdrop');
    expect(takeDraftHandoff('bob')).toBeNull();
    expect(useChatDraftStore.getState().drafts[SOURCE_KEY]).toBe(RRN_DRAFT);
  });

  it('열기가 끝나기 전에 방을 나가도 넣어 둔 글을 뺀다', async () => {
    mockStart.mockImplementation(() => new Promise(() => undefined));
    const view = await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-secret');
    await view.unmount();
    expect(takeDraftHandoff('bob')).toBeNull();
  });

  it('열기가 끝나기 전에 글을 바꿔도 넣어 둔 글을 뺀다', async () => {
    mockStart.mockImplementation(() => new Promise(() => undefined));
    const view = await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-secret');
    await view.rerender(<Harness draft="다른 글" />);
    expect(takeDraftHandoff('bob')).toBeNull();
  });
});
