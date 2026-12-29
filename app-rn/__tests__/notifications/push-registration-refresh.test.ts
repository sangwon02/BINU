/**
 * 푸시 토큰 재등록 (2026-10-20) — 로그인 때 한 번만 등록하던 것을, 앱이 앞으로 나올 때와
 * FCM 이 토큰을 바꿀 때도 다시 올린다. 한 번 실패하거나 토큰이 바뀌면 다음에 앱을 새로 켤
 * 때까지 앱이 꺼져 있는 동안 알림이 하나도 안 왔다.
 */
import { AppState } from 'react-native';

const mockRequest = jest.fn(async (..._args: unknown[]) => ({}));
let mockTokenRefresh: (() => void) | null = null;
let mockToken = 'fcm-1';
const mockEnsurePermission = jest.fn(async () => true);
const mockGetPermissions = jest.fn(async () => ({ granted: true }));

jest.mock('@react-native-firebase/messaging', () => ({
  getMessaging: () => ({}),
  getToken: async () => mockToken,
  isDeviceRegisteredForRemoteMessages: () => true,
  registerDeviceForRemoteMessages: async () => {},
  onTokenRefresh: (_m: unknown, listener: () => void) => {
    mockTokenRefresh = listener;
    return () => {
      mockTokenRefresh = null;
    };
  },
}));
jest.mock('expo-notifications', () => ({
  getPermissionsAsync: () => mockGetPermissions(),
}));
const mockPrune = jest.fn(async (_sound: string) => {});
jest.mock('@/features/notifications/chat-notifications', () => ({
  ensureNotificationPermission: () => mockEnsurePermission(),
  pruneMessageChannels: (sound: string) => mockPrune(sound),
}));
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));
jest.mock('@/features/module/ble/module-binding', () => ({
  getOrCreateDeviceId: async () => 'device-1',
}));

import { act, renderHook } from '@testing-library/react-native';

import { useLanguageStore } from '@/features/i18n/language-store';
import { useAppSoundStore } from '@/features/notifications/app-sound-store';
import { usePushTokenRegistration } from '@/features/notifications/push-registration';
import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

let appStateListener: ((s: string) => void) | null = null;

beforeEach(() => {
  mockRequest.mockClear();
  mockEnsurePermission.mockClear();
  mockGetPermissions.mockClear();
  mockPrune.mockClear();
  useAppSoundStore.setState({ notify: '1', send: '1', receive: '1' });
  mockToken = 'fcm-1';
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
  jest.restoreAllMocks();
});

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));

function registeredTokens(): string[] {
  return mockRequest.mock.calls.map(
    (c) => ((c[1] as { body: { token: string } }).body ?? {}).token,
  );
}

describe('usePushTokenRegistration', () => {
  it('로그인 때 등록하고, 곧바로 앞으로 나온 것으로는 다시 등록하지 않는다', async () => {
    await renderHook(() => usePushTokenRegistration());
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockEnsurePermission).toHaveBeenCalledTimes(1);

    appStateListener?.('active');
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('로그인 때 실패했으면 앱이 앞으로 나올 때 다시 등록한다 — 권한 창은 띄우지 않는다', async () => {
    mockRequest.mockRejectedValueOnce(new Error('network down'));
    await renderHook(() => usePushTokenRegistration());
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(1);

    appStateListener?.('active');
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(mockEnsurePermission).toHaveBeenCalledTimes(1); // 로그인 때 한 번뿐
    expect(mockGetPermissions).toHaveBeenCalledTimes(1);
  });

  it('FCM 이 토큰을 바꾸면 간격과 상관없이 새 토큰을 바로 올린다', async () => {
    await renderHook(() => usePushTokenRegistration());
    await flush();
    mockToken = 'fcm-2';
    mockTokenRefresh?.();
    await flush();
    expect(registeredTokens()).toEqual(['fcm-1', 'fcm-2']);
  });
});

/**
 * 알림 문구 언어 (2026-10-24) — 서버가 "새 메시지" · "친구 요청" 을 등록 때 받은 언어로 보낸다.
 * 설정에서 언어를 바꾸면 바로 다시 올려야 다음 알림부터 그 언어로 온다.
 */
describe('usePushTokenRegistration · language', () => {
  function registeredLanguages(): (string | undefined)[] {
    return mockRequest.mock.calls.map(
      (c) => ((c[1] as { body: { language?: string } }).body ?? {}).language,
    );
  }

  it('등록할 때 지금 앱 언어를 함께 보낸다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    await renderHook(() => usePushTokenRegistration());
    await flush();
    expect(registeredLanguages()).toEqual(['ko']);
  });

  it('언어를 바꾸면 간격과 상관없이 바로 다시 올린다 — 권한 창은 띄우지 않는다', async () => {
    await renderHook(() => usePushTokenRegistration());
    await flush();
    expect(registeredLanguages()).toEqual(['en']);

    await act(async () => useLanguageStore.getState().setLanguage('ko'));
    await flush();
    expect(registeredLanguages()).toEqual(['en', 'ko']);
    expect(mockEnsurePermission).toHaveBeenCalledTimes(1); // 로그인 때 한 번뿐
    expect(mockGetPermissions).toHaveBeenCalledTimes(1);
  });

  it('같은 언어를 다시 골라도 · 다른 상태가 바뀌어도 다시 올리지 않는다', async () => {
    await renderHook(() => usePushTokenRegistration());
    await flush();
    await act(async () => useLanguageStore.setState({ language: 'en' }));
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('등록 중에 언어가 바뀌면 끝난 뒤 새 언어로 한 번만 다시 올린다', async () => {
    let release: () => void = () => {};
    mockRequest.mockImplementationOnce(
      () => new Promise<Record<string, never>>((resolve) => (release = () => resolve({}))),
    );
    await renderHook(() => usePushTokenRegistration());
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(1); // 로그인 등록이 아직 안 끝났다

    await act(async () => useLanguageStore.getState().setLanguage('ko'));
    await act(async () => useLanguageStore.getState().setLanguage('en'));
    await act(async () => useLanguageStore.getState().setLanguage('ko'));
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(1);

    await act(async () => release());
    await flush();
    expect(registeredLanguages()).toEqual(['en', 'ko']);

    // 이제 새 언어 등록이 성공했으니, 곧바로 앞으로 나온 것으로는 다시 올리지 않는다.
    appStateListener?.('active');
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(2);
  });

  it('언어를 바꾼 뒤 등록이 실패하면 앱이 앞으로 나올 때 다시 올린다', async () => {
    await renderHook(() => usePushTokenRegistration());
    await flush();
    mockRequest.mockRejectedValueOnce(new Error('network down'));
    await act(async () => useLanguageStore.getState().setLanguage('ko'));
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(2);

    appStateListener?.('active');
    await flush();
    expect(registeredLanguages()).toEqual(['en', 'ko', 'ko']);
  });

  it('로그인하지 않았거나 화면이 내려간 뒤에는 언어를 바꿔도 올리지 않는다', async () => {
    const hook = await renderHook(() => usePushTokenRegistration());
    await flush();
    await act(async () => hook.unmount());
    await act(async () => useLanguageStore.getState().setLanguage('ko'));
    await flush();
    expect(mockRequest).toHaveBeenCalledTimes(1);

    mockRequest.mockClear();
    useAuthStore.setState({ status: AUTH_STATUS.unauthenticated });
    await renderHook(() => usePushTokenRegistration());
    await act(async () => useLanguageStore.getState().setLanguage('en'));
    await flush();
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

/**
 * 지난 알림음 채널 정리 (2026-10-31) — 서버가 새 알림음을 안 뒤(등록 성공)에만 다른 번호의 안드로이드
 * 채널을 지운다. 실패했거나 등록하는 사이 또 바꿨으면 지우지 않는다(서버가 아직 지난 채널로 보낼 수 있다).
 */
describe('usePushTokenRegistration · 지난 알림음 채널 정리', () => {
  function registeredSounds(): (string | undefined)[] {
    return mockRequest.mock.calls.map(
      (c) => ((c[1] as { body: { notify_sound?: string } }).body ?? {}).notify_sound,
    );
  }

  it('등록이 성공하면 보낸 알림음으로 정리한다', async () => {
    useAppSoundStore.setState({ notify: '4' });
    await renderHook(() => usePushTokenRegistration());
    await flush();
    expect(registeredSounds()).toEqual(['4']);
    expect(mockPrune.mock.calls).toEqual([['4']]);
  });

  it('등록이 실패하면 정리하지 않는다', async () => {
    mockRequest.mockRejectedValueOnce(new Error('network down'));
    await renderHook(() => usePushTokenRegistration());
    await flush();
    expect(mockPrune).not.toHaveBeenCalled();
  });

  it('등록하는 사이 알림음을 바꿨으면 그 등록으로는 정리하지 않고, 새 알림음 등록이 끝나면 정리한다', async () => {
    let release: () => void = () => {};
    mockRequest.mockImplementationOnce(
      () => new Promise<Record<string, never>>((resolve) => (release = () => resolve({}))),
    );
    await renderHook(() => usePushTokenRegistration());
    await flush();
    await act(async () => useAppSoundStore.getState().setSound('notify', '6'));
    await act(async () => release());
    await flush();
    expect(registeredSounds()).toEqual(['1', '6']);
    expect(mockPrune.mock.calls).toEqual([['6']]);
  });
});
