/**
 * 일반 채팅 모듈 보호(2026-11-01) — 보호된 작성자의 메시지 알림은 본문 대신 "새 메시지" 만 (키를 지운 뒤에도
 * 알림은 남으므로). 빈 문자열이면 알림이 아예 안 뜨던 문제를 피해 따로 표시를 받는다.
 */
import { AppState } from 'react-native';

let mockIncoming: ((m: unknown) => void) | null = null;
const mockSchedule = jest.fn(async (..._args: unknown[]) => 'id-1');
const mockRequest = jest.fn();

jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
}));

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
  scheduleNotificationAsync: (...args: unknown[]) => mockSchedule(...args),
  dismissNotificationAsync: async () => {},
  addNotificationResponseReceivedListener: () => ({ remove: () => {} }),
  useLastNotificationResponse: () => null,
  AndroidImportance: { HIGH: 4 },
}));

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), dismissTo: jest.fn(), navigate: jest.fn() },
  useNavigationContainerRef: () => ({ isReady: () => false, getCurrentRoute: () => undefined }),
  usePathname: () => '/chats',
  useGlobalSearchParams: () => ({}),
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import { createElement, type ReactNode } from 'react';

import { useUserAvatarStore } from '@/features/friends/user-avatar-store';
import { useChatNotifications } from '@/features/notifications/chat-notifications';
import { useInAppBannerStore } from '@/features/notifications/in-app-banner';
import { useUnreadStore } from '@/features/notifications/unread-store';
import { useAuthStore } from '@/store/auth-store';

const STRANGER = 'ustranger0001';

function wrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
  };
}

function setAppState(state: 'active' | 'background') {
  Object.defineProperty(AppState, 'currentState', { value: state, configurable: true });
}

function scheduledTitles(): string[] {
  return mockSchedule.mock.calls.map((c) => (c[0] as { content: { title: string } }).content.title);
}

beforeEach(() => {
  mockIncoming = null;
  mockSchedule.mockClear();
  mockRequest.mockReset();
  useUserAvatarStore.getState().reset();
  useUnreadStore.setState({ counts: {} });
  useAuthStore.setState({ username: 'alice', nickname: 'Alice' });
  setAppState('background');
});

afterEach(() => {
  setAppState('active');
});

function scheduledBodies(): string[] {
  return mockSchedule.mock.calls.map((c) => (c[0] as { content: { body: string } }).content.body);
}

it('보호된 메시지는 본문 대신 고정 문구로 알린다', async () => {
  mockRequest.mockResolvedValue({
    username: 'bob',
    nickname: '밥',
    handle: 'bob',
    profile_image_url: null,
  });
  await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });
  await act(async () => {
    mockIncoming?.({
      conversationId: 'bob',
      senderId: 'bob',
      bodyText: '보호된 비밀 글',
      isSecret: false,
      contentFree: true,
    });
  });
  await act(async () => new Promise((r) => setTimeout(r, 0)));
  const bodies = scheduledBodies();
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatch(/^(New message|새 메시지)$/);
  expect(useUnreadStore.getState().counts['bob']).toBe(1);
});

it('보통 메시지는 예전처럼 본문 미리보기로 알린다', async () => {
  mockRequest.mockResolvedValue({
    username: 'bob',
    nickname: '밥',
    handle: 'bob',
    profile_image_url: null,
  });
  await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });
  await act(async () => {
    mockIncoming?.({ conversationId: 'bob', senderId: 'bob', bodyText: '안녕', isSecret: false });
  });
  await act(async () => new Promise((r) => setTimeout(r, 0)));
  expect(scheduledBodies()).toEqual(['안녕']);
});
