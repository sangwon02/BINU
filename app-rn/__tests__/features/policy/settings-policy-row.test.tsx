/**
 * 설정 메인의 "보안 파일" 줄 — 라임이 줄 다음, 올린 파일이 없으면 "BINU 기본 항목만", 있으면 이름 · 항목 수.
 */
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { createMMKV } from 'react-native-mmkv';

import { useLanguageStore } from '@/features/i18n/language-store';
import { __resetPolicyStorageForTests } from '@/features/policy/policy-storage';
import { usePolicyStore } from '@/features/policy/policy-store';
import { SettingsScreen } from '@/features/settings/settings-screen';
import { useAuthStore } from '@/store/auth-store';

// jest.mock 은 babel-jest 가 import 위로 끌어올린다 — 팩토리 안의 mock 접두 변수는 호출 시점에 읽힌다.
const mockSecureStore = new Map<string, string>();
const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

// 이 시험은 보안 파일 줄만 본다 — 서버 프로필 · 모듈 구역 · 배터리 배너는 비운다.
jest.mock('@/api/hooks/useProfile', () => ({ useMe: () => ({ data: undefined }) }));
jest.mock('@/features/settings/components/security-module-section', () => ({
  SecurityModuleSection: () => null,
}));
jest.mock('@/features/module/components/battery-low-banner', () => ({
  BatteryLowBanner: () => null,
}));
// 실제 모듈은 Firebase 네이티브 모듈을 불러와 jest 에서 뜨지 않는다.
jest.mock('@/features/notifications/push-registration', () => ({
  unregisterPushToken: jest.fn(async () => undefined),
}));

jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: () => ({ clear: jest.fn() }),
}));

beforeEach(() => {
  mockPush.mockClear();
  mockSecureStore.clear();
  createMMKV({ id: 'binu.policy' }).clearAll();
  usePolicyStore.getState().reset();
  __resetPolicyStorageForTests();
  useAuthStore.setState({ username: 'alice' });
  useLanguageStore.setState({ language: 'ko' });
});

it('파일이 없으면 기본 항목만, 누르면 /settings-policy', async () => {
  const view = await render(<SettingsScreen />);
  try {
    await waitFor(() => expect(usePolicyStore.getState().hydrated).toBe(true));
    const row = view.getByTestId('settings-open-policy');
    expect(row).toHaveTextContent(/보안 파일/);
    expect(row).toHaveTextContent(/BINU 기본 항목만/);
    await fireEvent.press(row);
    expect(mockPush).toHaveBeenCalledWith('/settings-policy');
  } finally {
    await view.unmount();
  }
});

it('올린 파일이 있으면 이름 · 항목 수', async () => {
  await usePolicyStore.getState().hydrate('alice');
  await usePolicyStore.getState().applyPreset('변호사');
  const view = await render(<SettingsScreen />);
  try {
    expect(view.getByTestId('settings-open-policy')).toHaveTextContent(/변호사 예시 · 항목 7개/);
  } finally {
    await view.unmount();
  }
});
