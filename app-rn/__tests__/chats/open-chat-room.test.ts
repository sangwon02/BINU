import {
  CHATS_LIST_ROUTE,
  chatRoomKeyOf,
  conversationOpenRoute,
  isTabRoute,
  openChatRoom,
  type ChatRoomNavigator,
} from '@/features/chats/entry-routes';
import { resetNavigateGuard } from '@/lib/navigate-once';

/**
 * 방 열기 — 모든 입구(목록 · 검색 · 알림 · 배너 · 비밀대화 카드 · 그룹 정보 · 초대)가
 * 지나가는 곳 (2026-10-21).
 *
 * 제보: "같은 창이 두 번 열린다", "뒤로가기하면 웬만하면 채팅방 목록으로". 그 방을 보다가
 * 홈으로 나가 그 방 알림을 누르면 같은 방이 한 겹 더 쌓였고(뒤로가기 → 같은 방 · 비밀방은
 * 비밀번호를 또 물음), 검색 · 다른 방의 카드에서 들어가면 뒤로가기가 목록이 아니었다.
 */

beforeEach(() => resetNavigateGuard());

function makeNav() {
  const calls: string[] = [];
  const nav: ChatRoomNavigator & { calls: string[] } = {
    calls,
    dismissTo: (href) => void calls.push(`dismissTo:${JSON.stringify(href)}`),
    navigate: (href) => void calls.push(`navigate:${JSON.stringify(href)}`),
    push: (href) => void calls.push(`push:${JSON.stringify(href)}`),
  };
  return nav;
}

const CHATS = { name: 'chats', params: {} };
const room = (conversationId: string, extra: Record<string, string> = {}) => ({
  name: 'chat/[conversationId]',
  params: { conversationId, ...extra },
});

describe('openChatRoom', () => {
  it('목록에서 누르면 그대로 방만 올린다 — 이미 [목록, 방] 모양이다', () => {
    const nav = makeNav();
    const href = conversationOpenRoute('bob', false);
    expect(openChatRoom(nav, href, CHATS)).toBe('opened');
    expect(nav.calls).toEqual([`push:${JSON.stringify(href)}`]);
  });

  it('다른 화면(검색 · 그룹 정보 · 다른 방)에서 열면 목록까지 걷어낸 뒤 방만 올린다', () => {
    const nav = makeNav();
    const href = conversationOpenRoute('sd_abc', true, false, 'bob');
    expect(openChatRoom(nav, href, room('bob'))).toBe('opened');
    expect(nav.calls).toEqual([
      `dismissTo:${JSON.stringify(CHATS_LIST_ROUTE)}`,
      `push:${JSON.stringify(href)}`,
    ]);
  });

  it('친구 탭에서 열면(알림 · 배너) 탭부터 대화 목록으로 바꾼다 — 뒤로가기가 친구 탭으로 안 떨어진다', () => {
    const nav = makeNav();
    const href = conversationOpenRoute('g_1', false);
    expect(openChatRoom(nav, href, { name: 'friends', params: {} })).toBe('opened');
    expect(nav.calls).toEqual([
      `navigate:${JSON.stringify(CHATS_LIST_ROUTE)}`,
      `push:${JSON.stringify(href)}`,
    ]);
  });

  it('캘린더 탭에서 열어도(일정 카드 · 알림 · 배너) 탭부터 대화 목록으로 바꾼다', () => {
    const nav = makeNav();
    const href = conversationOpenRoute('g_capdigo', false);
    expect(openChatRoom(nav, href, { name: 'calendar', params: {} })).toBe('opened');
    expect(nav.calls).toEqual([
      `navigate:${JSON.stringify(CHATS_LIST_ROUTE)}`,
      `push:${JSON.stringify(href)}`,
    ]);
  });

  it('그 방이 이미 맨 위면 아무것도 안 한다 — 알림 · 배너가 같은 방을 또 쌓지 않는다', () => {
    const nav = makeNav();
    // 알림은 `peer` 를 안 싣고, 열려 있는 방은 실었다 — 같은 방이다.
    const href = conversationOpenRoute('sd_abc', true);
    expect(openChatRoom(nav, href, room('sd_abc', { secret: '1', peer: 'bob' }))).toBe(
      'already-open',
    );
    expect(nav.calls).toEqual([]);
  });

  it('같은 상대의 일반 방과 비밀 방은 다른 방이다', () => {
    const nav = makeNav();
    const secretLegacy = conversationOpenRoute('bob', true);
    expect(openChatRoom(nav, secretLegacy, room('bob'))).toBe('opened');
  });

  it('맨 위를 모를 때(내비게이션 준비 전)도 [목록, 방] 으로 연다', () => {
    const nav = makeNav();
    expect(openChatRoom(nav, conversationOpenRoute('g_1', false), undefined)).toBe('opened');
    expect(nav.calls[0]).toBe(`dismissTo:${JSON.stringify(CHATS_LIST_ROUTE)}`);
  });

  it('연타는 한 번만 — 두 번째 dismissTo 가 방금 연 방을 걷어내지 않는다', () => {
    const nav = makeNav();
    const href = conversationOpenRoute('g_1', false);
    expect(openChatRoom(nav, href, { name: 'search' })).toBe('opened');
    expect(openChatRoom(nav, href, { name: 'search' })).toBe('dropped');
    expect(nav.calls).toHaveLength(2);
  });
});

describe('isTabRoute', () => {
  it('친구 · 채팅 · 캘린더 탭만 탭이다 — 방 · 검색 · 준비 전(undefined)은 아니다', () => {
    expect(isTabRoute({ name: 'friends' })).toBe(true);
    expect(isTabRoute(CHATS)).toBe(true);
    expect(isTabRoute({ name: 'calendar' })).toBe(true);
    expect(isTabRoute(room('bob'))).toBe(false);
    expect(isTabRoute({ name: 'search' })).toBe(false);
    expect(isTabRoute({})).toBe(false);
    expect(isTabRoute(undefined)).toBe(false);
  });
});

describe('chatRoomKeyOf', () => {
  it('peer 같은 부가 칸은 빼고 일반/비밀을 가른다', () => {
    expect(chatRoomKeyOf(conversationOpenRoute('sd_x', true, false, 'bob'))).toBe(
      chatRoomKeyOf(conversationOpenRoute('sd_x', false)),
    );
    expect(chatRoomKeyOf(conversationOpenRoute('bob', false))).not.toBe(
      chatRoomKeyOf(conversationOpenRoute('bob', true)),
    );
  });

  it('문자열 경로도 읽고, 방이 아니면 null', () => {
    expect(chatRoomKeyOf('/chat/bob?secret=1')).toBe(
      chatRoomKeyOf(conversationOpenRoute('bob', true)),
    );
    expect(chatRoomKeyOf('/settings')).toBeNull();
  });
});
