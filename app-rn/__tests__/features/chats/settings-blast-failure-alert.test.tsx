/**
 * 폭파가 실패했을 때의 안내 — 서버의 권한 거부는 "방장만 폭파할 수 있다" 로 알린다.
 *
 * 서버는 영어로 거부한다(`Only the owner can blast this room`). 예전에는 오류 문구에서
 * 한글 '방장' 을 찾아서 이 갈래에 영영 들어오지 못했고, 권한 문제도 "잠시 후 다시
 * 시도" 로만 보였다.
 */

const mockBlast = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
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

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import React, { createElement, type ReactNode } from 'react';
import { Alert, type AlertButton } from 'react-native';

import { ApiRequestError } from '@/api/client';
import { ConversationSettingsSheet } from '@/features/chats/components/conversation-settings-sheet';

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

const SECRET_GROUP_ID = 'sg_'.padEnd(67, 'b');

let alertSpy: jest.SpyInstance;
let warnSpy: jest.SpyInstance;

beforeEach(() => {
  mockBlast.mockReset();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  alertSpy.mockRestore();
  warnSpy.mockRestore();
  await cleanup();
});

it.each([
  [
    '서버의 권한 거부',
    new ApiRequestError(403, 'Only the owner can blast this room'),
    'Only the owner can destroy this chat.',
  ],
  ['그 밖의 실패', new Error('network down'), "Couldn't destroy the chat. Please try again later."],
])('%s 는 그에 맞는 안내를 띄운다', async (_label, error, message) => {
  mockBlast.mockRejectedValue(error);
  const view = await render(
    <ConversationSettingsSheet
      roomId={SECRET_GROUP_ID}
      isSecretRoom
      hasSecretKeyMeta={false}
      onClose={() => {}}
    />,
    { wrapper },
  );
  fireEvent.press(await view.findByTestId('conversation-destructive-blast'));

  const [title, , buttons] = alertSpy.mock.calls[0] as [string, string, AlertButton[]];
  expect(title).toBe('Destroy Chat');
  // 확인 버튼은 Alert 가 부르는 콜백이라 화면 밖에서 직접 누른다. 결과(두 번째 Alert)는
  // 비동기로 오므로 아래 waitFor 가 기다린다.
  buttons.find((b) => b.text === 'Destroy')?.onPress?.();

  await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(2));
  expect(alertSpy.mock.calls[1]).toEqual(['Destroy Chat', message]);
});
