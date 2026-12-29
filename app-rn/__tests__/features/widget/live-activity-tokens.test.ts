/**
 * 아이폰 편지 Live Activity 치우기 (2026-11-09) — 메시지 알림은 앱 안 배너와 OS 알림뿐이다. 앱은 토큰을
 * 올리지 않고, 남아 있는 편지는 앱이 앞에 올 때 내린다.
 */
import { AppState, Platform } from 'react-native';

import type { LiveActivityToken } from '@/features/widget/home-widget';

const mockRequest = jest.fn(async (..._args: unknown[]) => ({}));
const mockEnd = jest.fn(async () => {});
let mockTokens: LiveActivityToken[] = [];
let mockEmit: ((t: LiveActivityToken) => void) | null = null;

jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));
jest.mock('@/features/module/ble/module-binding', () => ({
  getOrCreateDeviceId: async () => 'device-1',
}));
jest.mock('@/features/widget/home-widget', () => ({
  isHomeWidgetAvailable: () => true,
  currentLiveActivityTokens: () => mockTokens,
  endLetterActivities: () => mockEnd(),
  onLiveActivityToken: (listener: (t: LiveActivityToken) => void) => {
    mockEmit = listener;
    return () => {
      mockEmit = null;
    };
  },
}));

import { act, renderHook } from '@testing-library/react-native';

import { endpoints } from '@/api/endpoints';
import { useClearLetterActivities } from '@/features/widget/use-live-activity-tokens';
import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

let appStateListener: ((s: string) => void) | null = null;
const unmounts: (() => void)[] = [];

async function mount() {
  const { unmount } = await renderHook(() => useClearLetterActivities());
  unmounts.push(unmount);
}
const originalOS = Platform.OS;

beforeEach(() => {
  mockRequest.mockClear();
  mockEnd.mockClear();
  mockTokens = [];
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'ios' });
  Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => 'background' });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListener = listener as (s: string) => void;
    return { remove: () => (appStateListener = null) } as ReturnType<
      typeof AppState.addEventListener
    >;
  });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  useAuthStore.setState({ status: AUTH_STATUS.authenticated });
});

afterEach(() => {
  unmounts.splice(0).forEach((u) => u());
  jest.restoreAllMocks();
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalOS });
});

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));

function calls(path: string): Record<string, unknown>[] {
  return mockRequest.mock.calls
    .filter((c) => c[0] === path)
    .map((c) => (c[1] as { body: Record<string, unknown> }).body);
}

describe('useClearLetterActivities', () => {
  it('토큰을 서버에 올리지 않는다', async () => {
    mockTokens = [{ activityId: null, token: 'start-hex' }];
    await mount();
    await act(async () => mockEmit?.({ activityId: null, token: 'start-hex-2' }));
    await flush();

    expect(calls(endpoints.pushLiveActivity)).toEqual([]);
  });

  it('앱이 앞으로 나오면 편지 Live Activity 를 내리고 서버에 알린다', async () => {
    await mount();
    await flush();

    await act(async () => appStateListener?.('active'));
    await flush();

    expect(mockEnd).toHaveBeenCalledTimes(1);
    expect(calls(endpoints.pushLiveActivitySync)).toEqual([
      { device_id: 'device-1', active_ids: [] },
    ]);
  });

  it('앱이 앞에 있는 동안 새로 뜬 편지 Live Activity 는 바로 내린다', async () => {
    Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => 'active' });
    await mount();
    await flush();
    mockEnd.mockClear();

    await act(async () => mockEmit?.({ activityId: 'bob', token: 'update-hex' }));
    await flush();

    expect(mockEnd).toHaveBeenCalledTimes(1);
  });

  it('뒤에 있을 때는 내리지 않는다', async () => {
    await mount();
    await flush();

    await act(async () => mockEmit?.({ activityId: 'bob', token: 'update-hex' }));
    await flush();

    expect(mockEnd).not.toHaveBeenCalled();
  });

  it('로그인 전에는 아무것도 하지 않는다', async () => {
    useAuthStore.setState({ status: AUTH_STATUS.unauthenticated });
    Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => 'active' });
    await mount();
    await flush();

    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockEnd).not.toHaveBeenCalled();
  });
});
