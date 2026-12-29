/**
 * 보내기 전 보안 확인 훅 — 입력 멈춤(500ms) · 진동 한 번 · SEND 카드 · [그대로 보내기] · [비밀방으로] ·
 * 2단계(카드 검색 + 판정) 자리. 값은 모두 지어낸 것이다.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { AccessibilityInfo, AppState, Platform, Pressable, Text, View } from 'react-native';

import { useToastStore } from '@/components/toast';
import { useChatDraftStore } from '@/features/chats/chat-draft-store';
import { useLanguageStore } from '@/features/i18n/language-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import type {
  DeepCheck,
  DeepCheckInput,
  DeepCheckResult,
} from '@/features/policy/check/deep-check';
import { usePolicySessionStore } from '@/features/policy/check/policy-session-store';
import {
  POLICY_CHECKING_DELAY_MS,
  POLICY_PAUSE_MS,
  POLICY_SEND_WAIT_MS,
  usePolicyComposerCheck,
  type PolicyComposerCheckInput,
} from '@/features/policy/check/use-policy-composer-check';
import { compilePolicy } from '@/features/policy/compile';
import { parsePolicyText } from '@/features/policy/parse';
import { usePolicyStore } from '@/features/policy/policy-store';
import { clearDraftHandoffs, takeDraftHandoff } from '@/features/policy/send/draft-handoff';
import type { PolicyHit } from '@/features/policy/types';
import { hapticWarning } from '@/lib/haptics';
import { useAuthStore } from '@/store/auth-store';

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

const haptic = hapticWarning as jest.Mock;
const mockComposerSend = jest.fn();
const mockSendAnyway = jest.fn();

const RRN_DRAFT = '내 번호 900101-1234567 이야';
const SOURCE_KEY = 'normal:bob';
const SALT = new Uint8Array(16).map((_, i) => i * 3);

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
      {/* 두 번 누름 — 두 번째가 시트가 그려지기 전에 온다(같은 렌더의 interceptSend). */}
      <Pressable
        testID="send-twice"
        onPress={() => {
          for (let k = 0; k < 2; k += 1) {
            if (!check.interceptSend(draft)) mockComposerSend(draft);
          }
        }}
      />
      {check.sheet}
    </View>
  );
}

async function pause(ms = POLICY_PAUSE_MS) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

async function flush() {
  await act(async () => {});
}

async function press(testID: string) {
  await act(async () => {
    fireEvent.press(screen.getByTestId(testID));
  });
}

/** 결과를 손으로 풀어 주는 2단계 — 부를 때마다 하나씩 쌓인다. */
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

const CARD_HIT: PolicyHit = {
  key: 'card:my-03',
  kind: 'card',
  label: '공시 전 실적',
  origin: 'my',
};

function useTestPolicy() {
  const text = [
    '# 보안 파일',
    '이름: 시험 파일',
    '',
    '## 카드: 시험 카드',
    '규칙: 시험 규칙을 알리지 않는다',
    '위반: 시험 위반 예시',
    '',
    '## 바로 경고',
    '- 용어: 블루문',
    '',
    '## AI 확인',
    '- 용어: 합병',
    '',
  ].join('\n');
  const parsed = parsePolicyText(text, 'my');
  expect(parsed.errors).toEqual([]);
  const policy = compilePolicy(parsed, {
    salt: SALT,
    source: { kind: 'file', fileName: 't.md' },
    now: 1,
  });
  usePolicyStore.setState({ account: 'alice', hydrated: true, policy, salt: SALT });
}

beforeEach(() => {
  jest.useFakeTimers();
  haptic.mockClear();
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

describe('입력 멈춤', () => {
  it('500ms 멈춘 뒤에야 알린다 — 그 전에 글이 바뀌면 다시 센다', async () => {
    const view = await render(<Harness draft="내 번호 900101" />);
    await pause(400);
    await view.rerender(<Harness draft={RRN_DRAFT} />);
    await pause(POLICY_PAUSE_MS - 1);
    expect(screen.queryByTestId('policy-alert')).toBeNull();
    await pause(1);
    expect(screen.getByTestId('policy-alert')).toBeTruthy();
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('iOS 는 진동과 함께 안내를 한 번 읽어 준다(VoiceOver 는 liveRegion 을 읽지 않는다)', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const os = jest.replaceProperty(Platform, 'OS', 'ios');
    // RN 모의는 이미 jest.fn 이라 spyOn 이 같은 것을 돌려준다 — 앞 시험의 호출을 지운다.
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockClear();
    try {
      const view = await render(<Harness draft={RRN_DRAFT} />);
      await pause();
      expect(announce).toHaveBeenCalledTimes(1);
      expect(announce).toHaveBeenCalledWith('「주민등록번호」 형식이 들어 있어요.');
      // 이어 써도(진동 없음) 다시 읽지 않는다.
      await view.rerender(<Harness draft={`${RRN_DRAFT} 비번 qwer1234`} />);
      await pause();
      expect(announce).toHaveBeenCalledTimes(1);
    } finally {
      announce.mockRestore();
      os.restore();
    }
  });

  it('안드로이드는 liveRegion 이 읽으므로 따로 말하지 않는다', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockClear();
    try {
      await render(<Harness draft={RRN_DRAFT} />);
      await pause();
      expect(haptic).toHaveBeenCalledTimes(1);
      expect(announce).not.toHaveBeenCalled();
    } finally {
      announce.mockRestore();
      os.restore();
    }
  });

  it('꺼져 있으면 검사도 진동도 없다', async () => {
    await render(<Harness draft={RRN_DRAFT} enabled={false} />);
    await pause(2000);
    expect(screen.queryByTestId('policy-alert')).toBeNull();
    expect(haptic).not.toHaveBeenCalled();
    await press('send');
    expect(mockComposerSend).toHaveBeenCalledWith(RRN_DRAFT);
  });

  it('진동은 초안당 한 번 — 이어 써도 다시 울리지 않는다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await render(<Harness draft={RRN_DRAFT} />);
    await pause();
    expect(screen.getByTestId('policy-alert')).toHaveTextContent(
      '「주민등록번호」 형식이 들어 있어요.',
    );
    await view.rerender(<Harness draft={`${RRN_DRAFT} 비번 qwer1234`} />);
    await pause();
    expect(screen.getByTestId('policy-alert')).toHaveTextContent(
      '「주민등록번호」 형식 외 1개가 들어 있어요.',
    );
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('비우면 안내가 사라지고 새 초안 — 같은 방의 같은 것은 안내만(진동 없음)', async () => {
    const view = await render(<Harness draft={RRN_DRAFT} />);
    await pause();
    expect(haptic).toHaveBeenCalledTimes(1);
    await view.rerender(<Harness draft="" />);
    expect(screen.queryByTestId('policy-alert')).toBeNull();
    await view.rerender(<Harness draft="다른 번호 850505-2345678" />);
    await pause();
    expect(screen.getByTestId('policy-alert')).toBeTruthy();
    expect(haptic).toHaveBeenCalledTimes(1);
    // 새로 걸린 종류는 새 초안이라 다시 울린다.
    await view.rerender(<Harness draft="" />);
    await view.rerender(<Harness draft="카드 4111 1111 1111 1111" />);
    await pause();
    expect(haptic).toHaveBeenCalledTimes(2);
  });

  it('바로 경고 용어는 알리고, AI 확인 용어만으로는 알리지도 울리지도 않는다', async () => {
    useTestPolicy();
    const view = await render(<Harness draft="합병 얘기 들었어?" />);
    await pause();
    expect(screen.queryByTestId('policy-alert')).toBeNull();
    expect(haptic).not.toHaveBeenCalled();
    await view.rerender(<Harness draft="블루문 건 알지?" />);
    await pause();
    expect(screen.getByTestId('policy-alert')).toHaveTextContent(/Warn now/);
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('켜지면 이 계정의 보안 파일을 읽는다', async () => {
    const hydrate = jest.spyOn(usePolicyStore.getState(), 'hydrate');
    const view = await render(<Harness draft="" enabled={false} />);
    expect(hydrate).not.toHaveBeenCalled();
    await view.rerender(<Harness draft="" />);
    expect(hydrate).toHaveBeenCalledWith('alice');
    hydrate.mockRestore();
  });
});

describe('라임이에게 넘기는 알림', () => {
  const id = () => screen.getByTestId('policy-alert-id');
  const line = () => screen.getByTestId('policy-alert-line');

  beforeEach(() => useLanguageStore.setState({ language: 'ko' }));
  afterEach(() => useLanguageStore.setState({ language: 'en' }));

  it('진동한 순간 새 번호(뛴다) — 이어 더 걸리면 같은 번호에 글만 바뀐다', async () => {
    const view = await render(<Harness draft={RRN_DRAFT} />);
    await pause();
    expect(haptic).toHaveBeenCalledTimes(1);
    expect(id()).toHaveTextContent(/^\d+:loud$/);
    const first = String(id().props.children);
    expect(line()).toHaveTextContent('주민등록번호가 들어 있어요');
    // 스크린리더 문장은 온 문장 그대로.
    expect(screen.getByTestId('policy-alert')).toHaveTextContent(
      '「주민등록번호」 형식이 들어 있어요.',
    );

    await view.rerender(<Harness draft={`${RRN_DRAFT} 비번 qwer1234`} />);
    await pause();
    expect(String(id().props.children)).toBe(first);
    expect(line()).toHaveTextContent('주민등록번호 외 1개가 들어 있어요');
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('같은 방에서 이미 알린 것은 새 초안에서 조용한 새 알림(뛰지 않는다)', async () => {
    const view = await render(<Harness draft={RRN_DRAFT} />);
    await pause();
    const first = String(id().props.children);
    await view.rerender(<Harness draft="" />);
    expect(screen.queryByTestId('policy-alert')).toBeNull();
    await view.rerender(<Harness draft="다른 번호 850505-2345678" />);
    await pause();
    expect(haptic).toHaveBeenCalledTimes(1);
    expect(id()).toHaveTextContent(/:quiet$/);
    expect(String(id().props.children)).not.toBe(first);
  });

  it('걸린 것이 없어지면 거두고, 다시 걸리면 새 번호', async () => {
    const view = await render(<Harness draft={RRN_DRAFT} />);
    await pause();
    const first = String(id().props.children);
    await view.rerender(<Harness draft="내 번호 알려 줄게" />);
    await pause();
    expect(screen.queryByTestId('policy-alert')).toBeNull();
    await view.rerender(<Harness draft={RRN_DRAFT} />);
    await pause();
    // 이 초안에서는 이미 진동했다 — 조용히 다시 말한다.
    expect(id()).toHaveTextContent(/:quiet$/);
    expect(String(id().props.children)).not.toBe(first);
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('조용히 말한 뒤 2단계가 새로 걸면 진동과 함께 새 번호(뛴다)', async () => {
    const view = await render(<Harness draft={RRN_DRAFT} />);
    await pause();
    await view.rerender(<Harness draft="" />);
    const deep = manualDeep();
    const draft = `${RRN_DRAFT} 3분기 실적`;
    await view.rerender(<Harness draft={draft} deepCheck={deep.fn} />);
    await pause();
    expect(id()).toHaveTextContent(/:quiet$/);
    const quiet = String(id().props.children);
    await act(async () => deep.calls[0]!.resolve({ hit: CARD_HIT, judged: true }));
    expect(haptic).toHaveBeenCalledTimes(2);
    expect(id()).toHaveTextContent(/:loud$/);
    expect(String(id().props.children)).not.toBe(quiet);
    expect(line()).toHaveTextContent('주민등록번호 외 1개가 들어 있어요');
  });

  it('보안 파일 항목은 "보안 파일의 「…」에 해당해요" — 비밀방 권유는 스크린리더 문장에만', async () => {
    useSecretModuleStore.setState({ moduleExpected: true, phase: 'ready' });
    const deep = manualDeep();
    await render(<Harness draft="3분기 실적 좋아" deepCheck={deep.fn} />);
    await pause();
    await act(async () => deep.calls[0]!.resolve({ hit: CARD_HIT, judged: true }));
    expect(line()).toHaveTextContent('보안 파일의 「공시 전 실적」에 해당해요');
    expect(screen.getByTestId('policy-alert')).toHaveTextContent(/비밀방/);
  });
});

describe('SEND 카드', () => {
  it('걸리면 카드를 띄우고 보내지 않는다 — 입력 중 진동을 줬으면 두 번 울리지 않는다', async () => {
    await render(<Harness draft={RRN_DRAFT} />);
    await pause();
    await press('send');
    expect(screen.getByTestId('policy-send-sheet')).toBeTruthy();
    expect(mockComposerSend).not.toHaveBeenCalled();
    expect(mockSendAnyway).not.toHaveBeenCalled();
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('멈추기 전에 바로 SEND 해도 규칙은 그 자리에서 돈다(카드 + 진동 한 번)', async () => {
    await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    expect(screen.getByTestId('policy-send-sheet')).toBeTruthy();
    expect(haptic).toHaveBeenCalledTimes(1);
    await pause();
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('[그대로 보내기] 는 그 글을 보낸다', async () => {
    await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-anyway');
    expect(mockSendAnyway).toHaveBeenCalledWith(RRN_DRAFT);
    expect(screen.queryByTestId('policy-send-sheet')).toBeNull();
  });

  it('바깥을 눌러 닫으면 아무것도 보내지 않고, 같은 글로 다시 SEND 하면 보낸다', async () => {
    await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-backdrop');
    expect(screen.queryByTestId('policy-send-sheet')).toBeNull();
    expect(mockSendAnyway).not.toHaveBeenCalled();
    await press('send');
    expect(mockComposerSend).toHaveBeenCalledWith(RRN_DRAFT);
  });

  it('걸린 게 없으면 바로 보낸다', async () => {
    await render(<Harness draft="오늘 3시에 보자" />);
    await press('send');
    expect(mockComposerSend).toHaveBeenCalledWith('오늘 3시에 보자');
    expect(screen.queryByTestId('policy-send-sheet')).toBeNull();
  });

  it('SEND 를 두 번 눌러도(카드가 그려지기 전) 보내지 않는다 — 카드가 떠 있는 동안의 SEND 도', async () => {
    await render(<Harness draft={RRN_DRAFT} />);
    await press('send-twice');
    expect(mockComposerSend).not.toHaveBeenCalled();
    expect(screen.getByTestId('policy-send-sheet')).toBeTruthy();
    await press('send');
    expect(mockComposerSend).not.toHaveBeenCalled();
    expect(mockSendAnyway).not.toHaveBeenCalled();
  });

  it('[그대로 보내기] 를 두 번 눌러도 한 번만 보낸다', async () => {
    await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await act(async () => {
      fireEvent.press(screen.getByTestId('policy-send-anyway'));
      fireEvent.press(screen.getByTestId('policy-send-anyway'));
    });
    expect(mockSendAnyway).toHaveBeenCalledTimes(1);
  });

  it('카드가 떠 있는데 글이 나가면(입력창이 비면) 카드를 거둔다 — 같은 글을 또 보내지 않는다', async () => {
    const view = await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    expect(screen.getByTestId('policy-send-sheet')).toBeTruthy();
    await view.rerender(<Harness draft="" />);
    expect(screen.queryByTestId('policy-send-sheet')).toBeNull();
    expect(mockSendAnyway).not.toHaveBeenCalled();
    // 다음 초안은 처음부터 다시 묻는다.
    await view.rerender(<Harness draft={RRN_DRAFT} />);
    await press('send');
    expect(screen.getByTestId('policy-send-sheet')).toBeTruthy();
    expect(mockComposerSend).not.toHaveBeenCalled();
  });
});

describe('[비밀방으로]', () => {
  beforeEach(() => {
    useSecretModuleStore.setState({ moduleExpected: true, phase: 'ready' });
    useChatDraftStore.getState().setDraft(SOURCE_KEY, RRN_DRAFT);
  });

  it('모듈이 연결돼 있고 열 수 있는 상대면 보인다 — 누르면 초안을 넣어 두고 방을 열어 들어간다', async () => {
    mockStart.mockResolvedValue('sd_room');
    await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-secret');
    await flush();
    expect(mockStart).toHaveBeenCalledWith('bob');
    expect(mockOpenRoom).toHaveBeenCalledWith({
      pathname: '/chat/[conversationId]',
      params: { conversationId: 'sd_room', secret: '1', peer: 'bob' },
    });
    expect(takeDraftHandoff('bob')).toMatchObject({
      text: RRN_DRAFT,
      sourceKey: SOURCE_KEY,
      sourceSnapshot: RRN_DRAFT,
    });
    // 보내지는 않는다 — 원래 방 초안은 비밀방이 받은 뒤에 지운다.
    expect(mockSendAnyway).not.toHaveBeenCalled();
    expect(useChatDraftStore.getState().drafts[SOURCE_KEY]).toBe(RRN_DRAFT);
  });

  it.each([
    ['던짐', () => mockStart.mockRejectedValue(new Error('module'))],
    ['방 없음', () => mockStart.mockResolvedValue(null)],
  ])('비밀방을 못 열면(%s) 넣어 둔 초안을 거두고 알린다 — 쓰던 글은 그대로', async (_, arrange) => {
    arrange();
    await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-secret');
    await flush();
    expect(takeDraftHandoff('bob')).toBeNull();
    expect(mockOpenRoom).not.toHaveBeenCalled();
    expect(useToastStore.getState().current).toMatch(/secret chat/);
    expect(useChatDraftStore.getState().drafts[SOURCE_KEY]).toBe(RRN_DRAFT);
    expect(mockSendAnyway).not.toHaveBeenCalled();
  });

  it('여는 사이 시트를 닫으면(바깥 = 취소) 늦게 열린 방으로 데려가지 않고 넣어 둔 글을 거둔다', async () => {
    let finish: (room: string | null) => void = () => undefined;
    mockStart.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-secret');
    expect(mockStart).toHaveBeenCalledWith('bob');
    await press('send');
    expect(mockComposerSend).not.toHaveBeenCalled();
    await press('policy-send-backdrop');
    await act(async () => finish('sd_room'));
    expect(mockOpenRoom).not.toHaveBeenCalled();
    expect(takeDraftHandoff('bob')).toBeNull();
    expect(useToastStore.getState().current).toBeNull();
  });

  it('여는 사이 방을 나가면 늦게 열린 방으로 데려가지 않는다', async () => {
    let finish: (room: string | null) => void = () => undefined;
    mockStart.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const view = await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-secret');
    await view.unmount();
    await act(async () => finish('sd_room'));
    expect(mockOpenRoom).not.toHaveBeenCalled();
    expect(takeDraftHandoff('bob')).toBeNull();
  });

  it('취소한 시도가 아직 돌아도 다음 카드는 잠기지 않는다 — 보내기도 비밀방 열기도 된다', async () => {
    // 실제 `start` 처럼 같은 상대의 진행 중 열기는 같은 약속을 돌려준다.
    let finish: (room: string | null) => void = () => undefined;
    const opening = new Promise<string | null>((resolve) => (finish = resolve));
    mockStart.mockImplementation(() => opening);
    const other = '카드 4111 1111 1111 1111 로 결제';
    const view = await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-secret');
    await press('policy-send-backdrop');
    // 다른 글로 다시 SEND — 새 카드는 돌림표 없이 눌린다.
    await view.rerender(<Harness draft={other} />);
    await press('send');
    expect(screen.getByTestId('policy-send-anyway')).toHaveProp('accessibilityState', {
      disabled: false,
    });
    expect(screen.getByTestId('policy-send-secret')).toHaveTextContent('Secret chat');
    await press('policy-send-secret');
    expect(mockStart).toHaveBeenCalledTimes(2);
    // 함께 끝나면 옛 시도는 새로 넣은 글을 두고 물러나고, 새 글만 비밀방으로 간다.
    await act(async () => finish('sd_room'));
    expect(mockOpenRoom).toHaveBeenCalledTimes(1);
    expect(takeDraftHandoff('bob')).toMatchObject({ text: other });
    expect(mockSendAnyway).not.toHaveBeenCalled();
  });

  it('취소한 시도의 [그대로 보내기] 잠금도 새 카드에 남지 않는다', async () => {
    mockStart.mockImplementation(() => new Promise(() => undefined));
    const other = '카드 4111 1111 1111 1111 로 결제';
    const view = await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-secret');
    await press('policy-send-backdrop');
    await view.rerender(<Harness draft={other} />);
    await press('send');
    await press('policy-send-anyway');
    expect(mockSendAnyway).toHaveBeenCalledWith(other);
  });

  it('방을 나갔다 들어와 다시 열면, 늦게 끝난 옛 시도가 새로 넣은 글을 거두지 않는다', async () => {
    let finishOld: (room: string | null) => void = () => undefined;
    let finishNew: (room: string | null) => void = () => undefined;
    mockStart
      .mockImplementationOnce(() => new Promise((resolve) => (finishOld = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (finishNew = resolve)));
    const first = await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-secret');
    await first.unmount();
    await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    await press('policy-send-secret');
    await act(async () => finishOld('sd_room'));
    expect(mockOpenRoom).not.toHaveBeenCalled();
    await act(async () => finishNew('sd_room'));
    expect(mockOpenRoom).toHaveBeenCalledTimes(1);
    // 비밀방이 꺼낼 글이 남아 있다.
    expect(takeDraftHandoff('bob')).toMatchObject({ text: RRN_DRAFT, sourceKey: SOURCE_KEY });
  });

  it('모듈이 떨어져 있으면 없고, 시트가 떠 있는 동안 붙으면 나타난다', async () => {
    useSecretModuleStore.setState({ moduleExpected: true, phase: 'idle' });
    await render(<Harness draft={RRN_DRAFT} />);
    await press('send');
    expect(screen.queryByTestId('policy-send-secret')).toBeNull();
    expect(screen.getByTestId('policy-send-anyway')).toBeTruthy();
    await act(async () => useSecretModuleStore.setState({ phase: 'ready' }));
    expect(screen.getByTestId('policy-send-secret')).toBeTruthy();
  });

  it('비밀방을 열 수 없는 상대면 모듈 이야기 없이 [그대로 보내기] 만', async () => {
    useLanguageStore.setState({ language: 'ko' });
    await render(<Harness draft={RRN_DRAFT} secretAllowed={false} />);
    await pause();
    expect(screen.getByTestId('policy-alert')).toHaveTextContent(
      '「주민등록번호」 형식이 들어 있어요.',
    );
    await press('send');
    expect(screen.queryByTestId('policy-send-secret')).toBeNull();
    expect(screen.getByTestId('policy-send-body')).toHaveTextContent(
      '「주민등록번호」 형식이 들어 있어요. 그대로 보낼까요?',
    );
  });
});

describe('2단계 자리(카드 검색 + 판정)', () => {
  it('입력 멈춤 뒤 1단계 결과와 직전 메시지를 넘기고, 걸린 카드를 같은 규칙으로 알린다', async () => {
    const deep = manualDeep();
    const prev = { sender: 'peer' as const, text: '실적 어때?' };
    await render(<Harness draft="3분기 실적 좋아" deepCheck={deep.fn} prev={prev} />);
    await pause();
    expect(deep.calls).toHaveLength(1);
    expect(deep.calls[0]!.input).toEqual({
      draft: '3분기 실적 좋아',
      prev,
      rules: { immediate: [], needsJudge: [] },
    });
    await act(async () => deep.calls[0]!.resolve({ hit: CARD_HIT, judged: true }));
    expect(screen.getByTestId('policy-alert')).toHaveTextContent(/공시 전 실적/);
    expect(haptic).toHaveBeenCalledTimes(1);
  });

  it('그사이 초안이 바뀌면 끊고, 늦게 온 결과는 버린다', async () => {
    const deep = manualDeep();
    const view = await render(<Harness draft="3분기 실적 좋아" deepCheck={deep.fn} />);
    await pause();
    await view.rerender(<Harness draft="3분기 실적 좋아 ㅎㅎ" deepCheck={deep.fn} />);
    expect(deep.calls[0]!.signal.aborted).toBe(true);
    await act(async () => deep.calls[0]!.resolve({ hit: CARD_HIT, judged: true }));
    expect(screen.queryByTestId('policy-alert')).toBeNull();
    expect(haptic).not.toHaveBeenCalled();
  });

  it('SEND 때 아직이면 잠깐 기다렸다가 확인 중을 띄우고, 걸리면 카드로 바꾼다', async () => {
    const deep = manualDeep();
    await render(<Harness draft="3분기 실적 좋아" deepCheck={deep.fn} />);
    await pause();
    await press('send');
    expect(mockComposerSend).not.toHaveBeenCalled();
    expect(screen.queryByTestId('policy-send-sheet')).toBeNull();
    await pause(POLICY_CHECKING_DELAY_MS);
    expect(screen.getByTestId('policy-send-checking')).toBeTruthy();
    await act(async () => deep.calls[0]!.resolve({ hit: CARD_HIT, judged: true }));
    expect(screen.queryByTestId('policy-send-checking')).toBeNull();
    expect(screen.getByTestId('policy-send-body')).toHaveTextContent(/공시 전 실적/);
    // 진동은 한 번(결과가 오며 울렸고 카드는 조용히).
    expect(haptic).toHaveBeenCalledTimes(1);
    expect(mockSendAnyway).not.toHaveBeenCalled();
  });

  it('깨끗하게 끝나면 보낸다(시트 없이)', async () => {
    const deep = manualDeep();
    await render(<Harness draft="오늘 저녁 뭐 먹지" deepCheck={deep.fn} />);
    await press('send');
    expect(deep.calls).toHaveLength(1);
    await act(async () => deep.calls[0]!.resolve({ hit: null, judged: false }));
    expect(mockSendAnyway).toHaveBeenCalledWith('오늘 저녁 뭐 먹지');
    expect(screen.queryByTestId('policy-send-sheet')).toBeNull();
  });

  it('1.5초를 넘기면 알리고, 다음 SEND 는 그대로 보낸다', async () => {
    const deep = manualDeep();
    await render(<Harness draft="3분기 실적 좋아" deepCheck={deep.fn} />);
    await pause();
    await press('send');
    await pause(POLICY_SEND_WAIT_MS);
    expect(screen.queryByTestId('policy-send-sheet')).toBeNull();
    expect(useToastStore.getState().current).toMatch(/couldn't be checked/);
    expect(mockSendAnyway).not.toHaveBeenCalled();
    await press('send');
    expect(mockComposerSend).toHaveBeenCalledWith('3분기 실적 좋아');
  });

  it('확인 중에 [그대로 보내기] 를 누르면 기다리지 않고 보낸다', async () => {
    const deep = manualDeep();
    await render(<Harness draft="3분기 실적 좋아" deepCheck={deep.fn} />);
    await pause();
    await press('send');
    await pause(POLICY_CHECKING_DELAY_MS);
    await press('policy-send-anyway');
    expect(mockSendAnyway).toHaveBeenCalledTimes(1);
    await act(async () => deep.calls[0]!.resolve({ hit: CARD_HIT, judged: true }));
    await pause(POLICY_SEND_WAIT_MS);
    expect(mockSendAnyway).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('policy-send-sheet')).toBeNull();
  });

  it('기다리는 사이 글을 고치면 옛 글을 보내지 않는다', async () => {
    const deep = manualDeep();
    const view = await render(<Harness draft="오늘 저녁 뭐 먹지" deepCheck={deep.fn} />);
    await press('send');
    await view.rerender(<Harness draft="오늘 저녁 뭐 먹지 ㅎㅎ" deepCheck={deep.fn} />);
    await act(async () => deep.calls[0]!.resolve({ hit: null, judged: true }));
    await pause(POLICY_SEND_WAIT_MS);
    expect(mockSendAnyway).not.toHaveBeenCalled();
    expect(screen.queryByTestId('policy-send-sheet')).toBeNull();
  });

  it('백그라운드에서는 입력 멈춤이 2단계를 돌리지 않는다 — 그 글은 SEND 때 확인한다', async () => {
    const real = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    const deep = manualDeep();
    try {
      Object.defineProperty(AppState, 'currentState', {
        configurable: true,
        get: () => 'background',
      });
      await render(<Harness draft="3분기 실적 좋아" deepCheck={deep.fn} />);
      await pause();
      expect(deep.calls).toHaveLength(0);
      Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => 'active' });
      await press('send');
      expect(deep.calls).toHaveLength(1);
      expect(mockComposerSend).not.toHaveBeenCalled();
    } finally {
      if (real) Object.defineProperty(AppState, 'currentState', real);
    }
  });

  it('판정이 끝난 글은 다시 기다리지 않는다', async () => {
    const deep = manualDeep();
    await render(<Harness draft="오늘 저녁 뭐 먹지" deepCheck={deep.fn} />);
    await pause();
    await act(async () => deep.calls[0]!.resolve({ hit: null, judged: true }));
    await press('send');
    expect(mockComposerSend).toHaveBeenCalledWith('오늘 저녁 뭐 먹지');
    expect(deep.calls).toHaveLength(1);
  });
});
