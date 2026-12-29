import { act, renderHook } from '@testing-library/react-native';

import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import {
  MODULE_CONNECT_DELAY_MS,
  markAuthFlowSeen,
  useArmModuleConnect,
} from '@/features/module/option-b/use-arm-module-connect';

beforeEach(() => {
  jest.useFakeTimers();
  useSecretModuleStore.setState({ connectArmed: false });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useArmModuleConnect', () => {
  it('arms the module connect only after the delay', async () => {
    await renderHook(() => useArmModuleConnect());
    await act(async () => {
      jest.advanceTimersByTime(MODULE_CONNECT_DELAY_MS - 1);
    });
    expect(useSecretModuleStore.getState().connectArmed).toBe(false);

    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(useSecretModuleStore.getState().connectArmed).toBe(true);
  });

  it('does not arm when the tabs unmount before the delay', async () => {
    const { unmount } = await renderHook(() => useArmModuleConnect());
    await unmount();
    jest.advanceTimersByTime(MODULE_CONNECT_DELAY_MS);
    expect(useSecretModuleStore.getState().connectArmed).toBe(false);
  });

  // 2026-11-10 사용자 지시: 온보딩 · 로그인을 막 마치고 들어오면 기다리지 않는다.
  it('온보딩 · 로그인 화면을 거쳐 들어오면 바로 허락하고, 그 뒤 실행은 다시 5초를 기다린다', async () => {
    markAuthFlowSeen();
    const first = await renderHook(() => useArmModuleConnect());
    expect(useSecretModuleStore.getState().connectArmed).toBe(true);
    await first.unmount();

    await act(async () => {
      useSecretModuleStore.getState().setConnectArmed(false);
    });
    const second = await renderHook(() => useArmModuleConnect());
    expect(useSecretModuleStore.getState().connectArmed).toBe(false);
    await act(async () => {
      jest.advanceTimersByTime(MODULE_CONNECT_DELAY_MS);
    });
    expect(useSecretModuleStore.getState().connectArmed).toBe(true);
    await second.unmount();
  });
});
