/**
 * 캘린더 탭 열기 — 일정 알림 · 방 안 겹침 카드 · 옛 `/schedule` 링크가 지나가는 곳(2026-11-03 리뷰).
 *
 * 방 위에서 `router.navigate('/calendar')` 하면 탭을 바꾸지 못하고 (app) 스택에 탭 셸이 하나 더 쌓였다
 * ([탭, 방, 탭]). `openChatRoom` 과 같은 규칙: 탭이 맨 위면 navigate, 그 위 화면이면 dismissTo.
 */
import { openCalendarTab } from '@/features/schedule/open-calendar-tab';

const mockNavigate = jest.fn();
const mockDismissTo = jest.fn();
const mockNav: { ready: boolean; focused: { name: string; params?: object } | undefined } = {
  ready: true,
  focused: undefined,
};

jest.mock('expo-router', () => ({
  router: {
    navigate: (...a: unknown[]) => mockNavigate(...a),
    dismissTo: (...a: unknown[]) => mockDismissTo(...a),
    push: () => {},
  },
  useNavigationContainerRef: () => ({
    isReady: () => mockNav.ready,
    getCurrentRoute: () => mockNav.focused,
  }),
}));

const AT = /^\d+$/;

beforeEach(() => {
  mockNavigate.mockClear();
  mockDismissTo.mockClear();
  mockNav.ready = true;
  mockNav.focused = undefined;
});

it('방 위에서 열면 dismissTo — 탭 셸을 새로 쌓지 않고 원래 셸로 걷어낸다', () => {
  mockNav.focused = { name: 'chat/[conversationId]', params: { conversationId: 'g_c' } };
  openCalendarTab({ event: 'ev1' });
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(mockDismissTo).toHaveBeenCalledWith({
    pathname: '/calendar',
    params: { event: 'ev1', at: expect.stringMatching(AT) },
  });
});

it.each(['friends', 'chats', 'calendar'])('%s 탭이 맨 위면 navigate 로 탭만 바꾼다', (name) => {
  mockNav.focused = { name };
  openCalendarTab({ event: 'ev1' });
  expect(mockDismissTo).not.toHaveBeenCalled();
  expect(mockNavigate).toHaveBeenCalledWith({
    pathname: '/calendar',
    params: { event: 'ev1', at: expect.stringMatching(AT) },
  });
});

it('맨 위를 모르면(내비게이션 준비 전) dismissTo', () => {
  mockNav.ready = false;
  mockNav.focused = { name: 'chats' };
  openCalendarTab({ event: 'ev1' });
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(mockDismissTo).toHaveBeenCalledTimes(1);
});

it('일정이 없으면 고를 날 없이 캘린더 탭만', () => {
  mockNav.focused = { name: 'schedule' };
  openCalendarTab();
  expect(mockDismissTo).toHaveBeenCalledWith('/calendar');
});
