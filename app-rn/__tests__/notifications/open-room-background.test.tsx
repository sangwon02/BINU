/**
 * 방을 열어 둔 채 홈으로 나가면 그 방 메시지도 알림이 와야 한다 (2026-10-20).
 *
 * 경로는 그 방 그대로라 예전엔 "보고 있는 방" 으로 판정돼 알림 없이 쌓였다 — 사용자는
 * 화면을 보고 있지 않은데도.
 */
import { AppState } from 'react-native';

let mockIncoming: ((m: unknown) => void) | null = null;
const mockSchedule = jest.fn(async () => 'id-1');

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: { connect: () => true, onType: () => () => {} },
}));

jest.mock('@/features/notifications/incoming-message-bus', () => ({
  onIncomingNormalMessage: (cb: (m: unknown) => void) => {
    mockIncoming = cb;
    return () => {
      mockIncoming = null;
    };
  },
}));

jest.mock('expo-notifications', () => ({
  setNotificationHandler: () => {},
  setNotificationChannelAsync: async () => {},
  getNotificationChannelAsync: async () => null,
  deleteNotificationChannelAsync: async () => {},
  getPermissionsAsync: async () => ({ granted: true }),
  requestPermissionsAsync: async () => ({ granted: true }),
  scheduleNotificationAsync: (...args: unknown[]) => mockSchedule(...(args as [])),
  dismissNotificationAsync: async () => {},
  addNotificationResponseReceivedListener: () => ({ remove: () => {} }),
  useLastNotificationResponse: () => null,
  AndroidImportance: { HIGH: 4 },
}));

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), dismissTo: jest.fn(), navigate: jest.fn() },
  // 맨 위 화면을 모르는 상태 — `openChatRoom` 은 목록까지 걷어낸 뒤 연다.
  useNavigationContainerRef: () => ({ isReady: () => false, getCurrentRoute: () => undefined }),
  // bob 과의 방이 열려 있다.
  usePathname: () => '/chat/bob',
  useGlobalSearchParams: () => ({}),
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import { createElement, type ReactNode } from 'react';

import { useChatNotifications } from '@/features/notifications/chat-notifications';
import { useInAppBannerStore } from '@/features/notifications/in-app-banner';
import { useUnreadStore } from '@/features/notifications/unread-store';
import { useAuthStore } from '@/store/auth-store';

function wrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
  };
}

function setAppState(state: 'active' | 'background' | 'inactive') {
  Object.defineProperty(AppState, 'currentState', { value: state, configurable: true });
}

beforeEach(() => {
  mockIncoming = null;
  mockSchedule.mockClear();
  useUnreadStore.setState({ counts: {} });
  useAuthStore.setState({ username: 'alice', nickname: 'Alice' });
});

afterEach(() => {
  setAppState('active');
});

describe('열어 둔 방 · 앱이 뒤에 있을 때', () => {
  it('앱이 앞에 있으면 그 방 메시지는 알리지 않는다 (지금처럼)', async () => {
    setAppState('active');
    const show = jest.spyOn(useInAppBannerStore.getState(), 'show');
    await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });
    await act(async () => {
      mockIncoming?.({ conversationId: 'bob', senderId: 'bob', bodyText: '안녕', isSecret: false });
    });
    expect(mockSchedule).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    expect(useUnreadStore.getState().counts['bob']).toBeUndefined();
  });

  it('앱이 뒤에 있으면 그 방 메시지도 OS 알림을 띄운다 · 배지는 그대로', async () => {
    setAppState('background');
    await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });
    await act(async () => {
      mockIncoming?.({ conversationId: 'bob', senderId: 'bob', bodyText: '안녕', isSecret: false });
    });
    expect(mockSchedule).toHaveBeenCalledTimes(1);
    expect(useUnreadStore.getState().counts['bob']).toBeUndefined();
  });

  it('시스템 창이 방 위에 떠 있는 동안(inactive)은 보고 있는 것으로 친다', async () => {
    setAppState('inactive');
    await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });
    await act(async () => {
      mockIncoming?.({ conversationId: 'bob', senderId: 'bob', bodyText: '안녕', isSecret: false });
    });
    expect(mockSchedule).not.toHaveBeenCalled();
    expect(useUnreadStore.getState().counts['bob']).toBeUndefined();
  });

  it('비밀방은 앱이 뒤에 있어도 무알림이다', async () => {
    setAppState('background');
    await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });
    await act(async () => {
      mockIncoming?.({ conversationId: 'carol', senderId: 'carol', bodyText: 'x', isSecret: true });
    });
    expect(mockSchedule).not.toHaveBeenCalled();
  });
});
