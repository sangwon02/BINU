/**
 * 비밀 1:1 폭파 때 상대가 접속해 있지 않으면 — 내 쪽 폭파는 끝내고, 상대 폰에서는 둘 다
 * 접속해 있을 때 지워진다고 알린다.
 *
 * 말없이 방을 나가면 방장은 상대 폰에 방이 남은 것을 보고 폭파가 실패한 줄로 읽는다
 * (2026-10-14 "방장이 폭파해도 가끔 안 된다").
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import React, { createElement, type ReactNode } from 'react';
import { Alert, type AlertButton } from 'react-native';

import { ConversationSettingsSheet } from '@/features/chats/components/conversation-settings-sheet';

// jest.mock 은 babel-jest 가 import 위로 끌어올린다 — 팩토리 안의 mock 접두 변수는 호출 시점에 읽힌다.
const mockBlast = jest.fn();
const mockBack = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: mockBack, replace: jest.fn() }),
}));

jest.mock('@/features/chats/secret-pin-lock', () => ({
  hasPin: async () => false,
}));

jest.mock('@/api/hooks/useSecretRoom', () => ({
  useConversationPolicy: () => ({ data: null, dataUpdatedAt: 0 }),
  useUpdateConversationPolicy: () => ({ mutate: jest.fn(), isPending: false, isError: false }),
}));

jest.mock('@/features/chats/secret-blast', () => ({
  canBlastConversation: async () => true,
  blastSecretConversation: (...args: unknown[]) => mockBlast(...args),
}));

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

const SECRET_DIRECT_ID = `sd_${'c'.repeat(64)}`;

let alertSpy: jest.SpyInstance;

beforeEach(() => {
  mockBlast.mockReset();
  mockBack.mockReset();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(async () => {
  alertSpy.mockRestore();
  await cleanup();
});

async function confirmBlast(): Promise<void> {
  const view = await render(
    <ConversationSettingsSheet
      roomId={SECRET_DIRECT_ID}
      isSecretRoom
      hasSecretKeyMeta={false}
      peerUserId="bob"
      onClose={() => {}}
    />,
    { wrapper },
  );
  fireEvent.press(await view.findByTestId('conversation-destructive-blast'));
  const [, , buttons] = alertSpy.mock.calls[0] as [string, string, AlertButton[]];
  buttons.find((b) => b.text === 'Destroy')?.onPress?.();
}

it.each([
  [
    '상대 오프라인 · 다시 보냄',
    { peerNoRelation: false, willRetry: true },
    "Destroyed on your phone. It will be removed from the other person's phone the next time you're both online.",
  ],
  [
    '관계 없음(403) · 다시 보냄',
    { peerNoRelation: true, willRetry: true },
    "Destroyed on your phone. It couldn't be removed from the other person's phone because you're no longer connected. BINU will try again when you're both online.",
  ],
  [
    '보관 못 함 — 나중에 지워진다고 약속하지 않는다',
    { peerNoRelation: false, willRetry: false },
    "Destroyed on your phone. It couldn't be removed from the other person's phone.",
  ],
])('상대에게 아직 전달되지 않았으면 방을 나간 뒤 알린다 · %s', async (_label, extra, message) => {
  mockBlast.mockResolvedValue({ peerNotified: false, ...extra });

  await confirmBlast();

  await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(2));
  expect(mockBack).toHaveBeenCalled();
  expect(alertSpy.mock.calls[1]).toEqual(['Destroy Chat', message]);
});

it('상대에게 전달됐으면 추가 안내 없이 나간다', async () => {
  mockBlast.mockResolvedValue({ peerNotified: true, peerNoRelation: false, willRetry: false });

  await confirmBlast();

  await waitFor(() => expect(mockBack).toHaveBeenCalled());
  expect(alertSpy).toHaveBeenCalledTimes(1);
});
