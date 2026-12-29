/**
 * 설정 · 보안 모듈 구역 — "모듈 연결 해제" 는 모듈이 연결됐을 때만 보인다 (2026-11-15).
 * 등록된 모듈이 없거나 찾는 중인데 버튼이 있으면 카드 문구와 어긋난다.
 */

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useFocusEffect: jest.fn(),
}));
jest.mock('@/features/module/module-session-provider', () => ({
  getBleModuleSession: jest.fn(),
  isMockModuleEnabled: () => false,
}));
jest.mock('@/features/module/option-b/module-identity-pub-store', () => ({
  getStoredTrustedIdentityPub: jest.fn(async () => null),
}));
jest.mock('@/features/module/option-b/secret-module-provider', () => ({
  resetSecretModuleClient: jest.fn(),
}));
jest.mock('@/features/module/components/module-connection-log-list', () => ({
  ModuleConnectionLogList: () => null,
}));
jest.mock('@/features/module/components/battery-low-banner', () => ({
  BatteryLowBadge: () => null,
}));

import { act, render } from '@testing-library/react-native';
import React from 'react';

import { MODULE_STATUS } from '@/features/module/types';
import { SecurityModuleSection } from '@/features/settings/components/security-module-section';
import { useModuleStore } from '@/store/module-store';

describe('설정 · 모듈 연결 해제 버튼', () => {
  it('연결됐을 때만 보인다 — 꺼짐 · 찾는 중에는 없다', async () => {
    await act(async () => useModuleStore.getState().setStatus(MODULE_STATUS.off));
    const view = await render(<SecurityModuleSection />);
    expect(view.queryByTestId('settings-module-disconnect')).toBeNull();

    // 찾는 동안에는 `connecting` 이 이어진다 — 아직 끊을 연결이 없다.
    await act(async () => useModuleStore.getState().setStatus(MODULE_STATUS.connecting));
    expect(view.queryByTestId('settings-module-disconnect')).toBeNull();

    await act(async () => useModuleStore.getState().setStatus(MODULE_STATUS.ready));
    expect(view.queryByTestId('settings-module-disconnect')).not.toBeNull();

    await act(async () => useModuleStore.getState().setStatus(MODULE_STATUS.off));
    expect(view.queryByTestId('settings-module-disconnect')).toBeNull();
  });
});
