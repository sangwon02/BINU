/**
 * 원격 알림(FCM)이 오면 메시지 소켓을 바로 확인한다 (2026-11-26 · `remote-push-socket-wake.ts`).
 */
import { renderHook } from '@testing-library/react-native';

import {
  useRemotePushSocketWake,
  wakeSocketsForRemotePush,
} from '@/features/notifications/remote-push-socket-wake';

type Listener = (message: { data?: Record<string, unknown> }) => void;

const mockListeners: { message: Listener[]; opened: Listener[] } = { message: [], opened: [] };
let mockFcmAvailable = true;

jest.mock('@react-native-firebase/messaging', () => ({
  getMessaging: () => {
    if (!mockFcmAvailable) throw new Error('no native module');
    return {};
  },
  onMessage: (_m: unknown, listener: Listener) => {
    mockListeners.message.push(listener);
    return () => {
      mockListeners.message = mockListeners.message.filter((l) => l !== listener);
    };
  },
  onNotificationOpenedApp: (_m: unknown, listener: Listener) => {
    mockListeners.opened.push(listener);
    return () => {
      mockListeners.opened = mockListeners.opened.filter((l) => l !== listener);
    };
  },
}));

const mockNormalCheckAlive = jest.fn();
const mockKAuthorCheckAlive = jest.fn();
const mockChatReconnectNow = jest.fn();

jest.mock('@/api/ws/normal-message-socket', () => ({
  normalMessageSocket: { checkAlive: (...a: unknown[]) => mockNormalCheckAlive(...a) },
}));
jest.mock('@/api/ws/kauthor-relay-socket', () => ({
  kauthorRelaySocket: { checkAlive: (...a: unknown[]) => mockKAuthorCheckAlive(...a) },
}));
jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: { reconnectNow: (...a: unknown[]) => mockChatReconnectNow(...a) },
}));

let mockStatus = 'authenticated';
jest.mock('@/store/auth-store', () => ({
  useAuthStore: (selector: (s: { status: string }) => unknown) => selector({ status: mockStatus }),
}));

beforeEach(() => {
  mockListeners.message = [];
  mockListeners.opened = [];
  mockFcmAvailable = true;
  mockStatus = 'authenticated';
  jest.clearAllMocks();
});

describe('wakeSocketsForRemotePush', () => {
  it('메시지 알림이면 메시지 소켓을 "죽은 것 같다" 로 확인한다', () => {
    wakeSocketsForRemotePush({ conversationId: 'alice', sender: 'alice' });
    expect(mockNormalCheckAlive).toHaveBeenCalledWith({ suspectDead: true });
    expect(mockKAuthorCheckAlive).toHaveBeenCalledWith();
    expect(mockChatReconnectNow).toHaveBeenCalled();
  });

  it('친구 요청 · 콕 알림은 평소처럼 확인만 한다', () => {
    wakeSocketsForRemotePush({ type: 'friend_request', requestId: '1' });
    expect(mockNormalCheckAlive).toHaveBeenCalledWith({ suspectDead: false });
    wakeSocketsForRemotePush(undefined);
    expect(mockNormalCheckAlive).toHaveBeenLastCalledWith({ suspectDead: false });
  });
});

describe('useRemotePushSocketWake', () => {
  it('앱이 앞에 있을 때 온 알림 · 알림을 눌러 돌아온 순간 모두 소켓을 깨운다', async () => {
    const { unmount } = await renderHook(() => useRemotePushSocketWake());
    expect(mockListeners.message).toHaveLength(1);
    expect(mockListeners.opened).toHaveLength(1);

    mockListeners.message[0]({ data: { conversationId: 'g_abc', sender: 'bob' } });
    expect(mockNormalCheckAlive).toHaveBeenLastCalledWith({ suspectDead: true });

    mockListeners.opened[0]({ data: { conversationId: 'alice', sender: 'alice' } });
    expect(mockNormalCheckAlive).toHaveBeenCalledTimes(2);

    await unmount();
    expect(mockListeners.message).toHaveLength(0);
    expect(mockListeners.opened).toHaveLength(0);
  });

  it('로그인 전에는 듣지 않는다', async () => {
    mockStatus = 'unauthenticated';
    await renderHook(() => useRemotePushSocketWake());
    expect(mockListeners.message).toHaveLength(0);
  });

  it('FCM 네이티브 모듈이 없어도 터지지 않는다', async () => {
    mockFcmAvailable = false;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await renderHook(() => useRemotePushSocketWake());
    expect(warn).toHaveBeenCalledWith('[push-wake] FCM listeners unavailable:', expect.any(Error));
  });
});
