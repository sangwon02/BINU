/**
 * 안읽음 배지는 메시지 **1건에 1** 이어야 한다.
 *
 * ⚠️ 회귀 방어(2026-07-28 제보: "알림이 몇 개 왔는지 이상하다"): 증가가 두 곳에 있었다 —
 * 수신 경로에서 한 번, 알림 게시 공용 함수(`post`) 안에서 또 한 번. 그래서 일반 텍스트
 * 메시지는 **2씩** 오르고, 비밀방·본문 없는 미디어는 post 를 안 타서 1씩 올라
 * 방마다 숫자가 제각각으로 부풀었다.
 */

const mockHandlers = new Map<string, (e: unknown) => void>();
let mockIncoming: ((m: unknown) => void) | null = null;

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    connect: () => true,
    onType: (type: string, cb: (e: unknown) => void) => {
      mockHandlers.set(type, cb);
      return () => mockHandlers.delete(type);
    },
  },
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
  scheduleNotificationAsync: async () => 'id-1',
  dismissNotificationAsync: async () => {},
  addNotificationResponseReceivedListener: () => ({ remove: () => {} }),
  useLastNotificationResponse: () => null,
  AndroidImportance: { HIGH: 4 },
}));

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), dismissTo: jest.fn(), navigate: jest.fn() },
  // 맨 위 화면을 모르는 상태 — `openChatRoom` 은 목록까지 걷어낸 뒤 연다.
  useNavigationContainerRef: () => ({ isReady: () => false, getCurrentRoute: () => undefined }),
  usePathname: () => '/(app)/(tabs)/chats',
  // 방 화면이 아니므로 param 없음 — 비밀 1:1 판정(`secret=1`)은 방 경로에서만 쓰인다.
  useGlobalSearchParams: () => ({}),
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import { createElement, type ReactNode } from 'react';

import { useChatNotifications } from '@/features/notifications/chat-notifications';
import { unreadBucketKey, useUnreadStore } from '@/features/notifications/unread-store';
import { useAuthStore } from '@/store/auth-store';

function wrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
  };
}

beforeEach(() => {
  mockHandlers.clear();
  mockIncoming = null;
  useUnreadStore.setState({ counts: {} });
  useAuthStore.setState({ username: 'alice', nickname: 'Alice' });
});

describe('안읽음 배지 · 1건 = 1', () => {
  it('일반 텍스트 메시지 한 통은 딱 1만 올린다', async () => {
    await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });

    await act(async () => {
      mockIncoming?.({
        conversationId: 'bob',
        senderId: 'bob',
        bodyText: '안녕',
        isSecret: false,
      });
    });

    expect(useUnreadStore.getState().counts['bob']).toBe(1);
  });

  it('두 통이면 2 — 세는 곳이 하나라 그대로 누적된다', async () => {
    await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });

    await act(async () => {
      mockIncoming?.({ conversationId: 'bob', senderId: 'bob', bodyText: '하나', isSecret: false });
      mockIncoming?.({ conversationId: 'bob', senderId: 'bob', bodyText: '둘', isSecret: false });
    });

    expect(useUnreadStore.getState().counts['bob']).toBe(2);
  });

  it('비밀방(무알림)도 같은 규칙으로 1만 올린다 — 단 secret 버킷에', async () => {
    await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });

    await act(async () => {
      mockIncoming?.({ conversationId: 'bob', senderId: 'bob', bodyText: '', isSecret: true });
    });

    // 비밀 1:1 은 일반 1:1 과 같은 peer 식별자를 쓰므로 `secret:` 버킷으로 분리된다.
    expect(useUnreadStore.getState().counts[unreadBucketKey('bob', true)]).toBe(1);
    expect(useUnreadStore.getState().counts['bob']).toBeUndefined();
  });

  it('같은 상대의 일반·비밀 도착은 서로 다른 버킷에 쌓인다 — 배지가 섞이지 않는다', async () => {
    await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });

    await act(async () => {
      mockIncoming?.({ conversationId: 'bob', senderId: 'bob', bodyText: '안녕', isSecret: false });
      mockIncoming?.({ conversationId: 'bob', senderId: 'bob', bodyText: '', isSecret: true });
    });

    expect(useUnreadStore.getState().counts['bob']).toBe(1);
    expect(useUnreadStore.getState().counts[unreadBucketKey('bob', true)]).toBe(1);
  });

  it('내가 보낸 에코는 세지 않는다', async () => {
    await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });

    await act(async () => {
      mockIncoming?.({
        conversationId: 'bob',
        senderId: 'alice',
        bodyText: '내 메시지',
        isSecret: false,
      });
    });

    expect(useUnreadStore.getState().counts['bob']).toBeUndefined();
  });
});
