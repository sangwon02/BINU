import {
  CHATS_LIST_ROUTE,
  conversationOpenRoute,
  friendNormalChatRoute,
  openConversationFromProfile,
  type ProfileNavigator,
} from '@/features/chats/entry-routes';
import { resetNavigateGuard } from '@/lib/navigate-once';

/**
 * 친구 프로필 → [일반 대화] / [비밀 대화] 로 들어간 방에서 뒤로가기를 누르면
 * **대화 목록**이 나와야 한다. 예전엔 프로필 위에 방을 그냥 `push` 해서, 대화를
 * 하고 뒤로 가면 방금 떠난 상대의 프로필로 되돌아갔다.
 */

beforeEach(() => resetNavigateGuard());

function makeNav() {
  const calls: string[] = [];
  const nav: ProfileNavigator & { calls: string[] } = {
    calls,
    dismissTo: (href) => void calls.push(`dismissTo:${JSON.stringify(href)}`),
    push: (href) => void calls.push(`push:${JSON.stringify(href)}`),
  };
  return nav;
}

it('프로필 위에 방을 얹지 않는다 — 채팅 목록까지 걷어낸 뒤 그 위에 방만 올린다', () => {
  const nav = makeNav();
  const room = friendNormalChatRoute('c_42');

  openConversationFromProfile(nav, room);

  expect(nav.calls).toEqual([
    `dismissTo:${JSON.stringify(CHATS_LIST_ROUTE)}`,
    `push:${JSON.stringify(room)}`,
  ]);
});

it('방 바로 아래가 채팅 목록이라 뒤로가기가 프로필로 돌아가지 않는다', () => {
  const nav = makeNav();
  openConversationFromProfile(nav, friendNormalChatRoute('c_42'));

  // 방(push) 바로 아래에 깔린 화면이 뒤로가기의 도착지다.
  expect(nav.calls[nav.calls.length - 2]).toBe(`dismissTo:${JSON.stringify(CHATS_LIST_ROUTE)}`);
  expect(nav.calls.some((c) => c.includes('friend'))).toBe(false);
});

it('비밀 대화도 같은 규율을 탄다 (secret=1 파라미터는 그대로 유지)', () => {
  const nav = makeNav();
  const secretRoom = conversationOpenRoute('c_secret', true, false, 'bob');

  openConversationFromProfile(nav, secretRoom);

  expect(nav.calls[0]).toBe(`dismissTo:${JSON.stringify(CHATS_LIST_ROUTE)}`);
  expect(nav.calls[1]).toBe(`push:${JSON.stringify(secretRoom)}`);
  // 게이트 분기 근거인 secret=1 이 이동 과정에서 사라지면 평문 스레드가 뜬다.
  expect((secretRoom as { params: Record<string, string> }).params.secret).toBe('1');
});

it('도착지는 채팅 목록 탭이다 (프로필도, 친구 탭도 아니다)', () => {
  expect(CHATS_LIST_ROUTE).toBe('/chats');
});

it('같은 방으로 연달아 두 번 불려도 한 쌍만 나간다 — 두 번째 dismissTo 가 방을 걷어내면 안 된다', () => {
  const nav = makeNav();
  const room = conversationOpenRoute('sd_abc', true, false, 'bob');

  openConversationFromProfile(nav, room);
  openConversationFromProfile(nav, room); // 개설 중 재탭 · 닫히는 시트 행 연타

  expect(nav.calls).toEqual([
    `dismissTo:${JSON.stringify(CHATS_LIST_ROUTE)}`,
    `push:${JSON.stringify(room)}`,
  ]);
});
