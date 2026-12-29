/**
 * 알림 배너 · 위젯의 보낸 사람 이름 — 친구가 아닌 단톡 멤버도 닉네임으로 (2026-10-27).
 *
 * 친구 · 방 명부 캐시에 없는 사람은 배너에 내부 아이디("u" + 12자)가 떴다. 이제 앱 공용 저장소를 보고,
 * 앱이 앞에 있으면 프로필을 잠깐 기다렸다가 띄운다. 뒤에 있으면 기다리지 않는다 — 안드로이드는 뒤에서
 * JS 타이머를 멈춰 알림이 앱을 열 때까지 늦을 수 있다. 대신 조회를 걸어 다음 알림부터 이름이 나온다.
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

it('앱이 앞에 있으면 프로필을 기다렸다가 인앱 배너를 닉네임으로 띄운다 · 배지는 바로 센다', async () => {
  setAppState('active');
  const show = jest.spyOn(useInAppBannerStore.getState(), 'show');
  mockRequest.mockResolvedValue({
    username: STRANGER,
    nickname: '낯선멤버',
    handle: 'stranger',
    profile_image_url: null,
  });
  await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });
  await act(async () => {
    mockIncoming?.({
      conversationId: 'g_1',
      senderId: STRANGER,
      bodyText: '안녕',
      isSecret: false,
    });
  });
  expect(useUnreadStore.getState().counts['g_1']).toBe(1);
  await act(async () => new Promise((r) => setTimeout(r, 0)));
  expect(show.mock.calls.map((c) => (c[0] as { title: string }).title)).toEqual(['낯선멤버']);
  show.mockRestore();
});

it('앱이 뒤에 있으면 기다리지 않고 바로 띄우고, 조회해 둔 이름은 다음 알림부터 쓴다', async () => {
  mockRequest.mockResolvedValue({
    username: STRANGER,
    nickname: '낯선멤버',
    handle: 'stranger',
    profile_image_url: null,
  });
  await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });
  await act(async () => {
    mockIncoming?.({
      conversationId: 'g_1',
      senderId: STRANGER,
      bodyText: '하나',
      isSecret: false,
    });
  });
  expect(scheduledTitles()).toEqual([STRANGER]);
  expect(mockRequest).toHaveBeenCalledWith(`/friends/${STRANGER}`, expect.anything());
  await act(async () => new Promise((r) => setTimeout(r, 0)));
  await act(async () => {
    mockIncoming?.({ conversationId: 'g_1', senderId: STRANGER, bodyText: '둘', isSecret: false });
  });
  expect(scheduledTitles()).toEqual([STRANGER, '낯선멤버']);
});

it('앱 공용 저장소가 아는 이름이면 기다리지 않고 그 이름으로 띄운다', async () => {
  useUserAvatarStore.getState().remember([{ username: STRANGER, nickname: '나간멤버' }]);
  await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });
  await act(async () => {
    mockIncoming?.({
      conversationId: 'g_1',
      senderId: STRANGER,
      bodyText: '안녕',
      isSecret: false,
    });
  });
  expect(scheduledTitles()).toEqual(['나간멤버']);
  expect(mockRequest).not.toHaveBeenCalled();
});

it('이름을 기다린 옛 메시지의 인앱 배너가 그 사이 뜬 새 메시지 배너를 덮지 않는다', async () => {
  setAppState('active');
  const show = jest.spyOn(useInAppBannerStore.getState(), 'show');
  let answer: (v: unknown) => void = () => {};
  mockRequest.mockReturnValue(
    new Promise((r) => {
      answer = r;
    }),
  );
  useUserAvatarStore.getState().remember([{ username: 'ufriend000001', nickname: '친구' }]);
  await renderHook(() => useChatNotifications(), { wrapper: wrapper(new QueryClient()) });
  await act(async () => {
    mockIncoming?.({ conversationId: 'g_1', senderId: STRANGER, bodyText: '옛', isSecret: false });
    mockIncoming?.({
      conversationId: 'g_1',
      senderId: 'ufriend000001',
      bodyText: '새',
      isSecret: false,
    });
  });
  expect(show.mock.calls.map((c) => (c[0] as { body: string }).body)).toEqual(['새']);
  await act(async () => {
    answer({ username: STRANGER, nickname: '낯선멤버', handle: 's', profile_image_url: null });
  });
  await act(async () => new Promise((r) => setTimeout(r, 0)));
  expect(show.mock.calls.map((c) => (c[0] as { body: string }).body)).toEqual(['새']);
  show.mockRestore();
});
