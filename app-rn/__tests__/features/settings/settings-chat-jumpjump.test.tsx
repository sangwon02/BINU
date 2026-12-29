/**
 * 설정 › 채팅 — 점프점프 켜고 끄기 (2026-11-12). 끄면 기기에 남고, 점프점프 시계가 아예 돌지 않는다.
 */
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render } from '@testing-library/react-native';
import React, { createElement, type ReactNode } from 'react';

import { useJumpJumpSettings } from '@/features/jumpjump/jumpjump-settings';
import { SettingsChatScreen } from '@/features/settings/settings-chat-screen';

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

afterEach(() => {
  cleanup();
  useJumpJumpSettings.getState().setEnabled(true);
});

it('기본은 켜짐이고, 끄면 꺼진 채로 남는다', async () => {
  const view = await render(<SettingsChatScreen />, { wrapper });
  const toggle = view.getByTestId('settings-jumpjump-toggle');
  expect(toggle.props.accessibilityState?.checked).toBe(true);
  await act(async () => {
    fireEvent.press(toggle);
  });
  expect(useJumpJumpSettings.getState().enabled).toBe(false);
  expect(view.getByTestId('settings-jumpjump-toggle').props.accessibilityState?.checked).toBe(
    false,
  );
});
