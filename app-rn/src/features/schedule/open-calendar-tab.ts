import { router, useNavigationContainerRef as rootNavigationRef, type Href } from 'expo-router';

import { isTabRoute } from '@/features/chats/entry-routes';

/**
 * 캘린더 탭 열기 — 일정 알림 탭 · 방 안 겹침 카드(“일정 보기”)가 지나가는 곳. `event` 를 주면 그 일정의 날을 고른다.
 *
 * 그냥 `router.navigate('/calendar')` 는 방 위에서 부르면 탭을 바꾸지 못하고 (app) 스택에 탭 셸을 **하나 더**
 * 올렸다 — [탭, 방, 탭] 이 되어 방 위에 탭 바가 또 뜨고, 거기서 방을 열면 뒤로가기가 옛 방으로 떨어졌다.
 * `openChatRoom` 과 같은 규칙으로 간다: 탭이 맨 위면 `navigate` 로 탭만 바꾸고, 그 위 화면(방 · 설정 …)이면
 * `dismissTo` 로 원래 탭 셸까지 걷어낸 뒤 캘린더로 바꾼다. 맨 위를 모르면(내비게이션 준비 전) `dismissTo`.
 *
 * `at` 은 요청 시각 — 같은 일정으로 다시 와도 그날을 다시 고른다(`(tabs)/calendar.tsx`).
 */
export function openCalendarTab(params?: { event?: string }): void {
  // expo-router 의 `useNavigationContainerRef` 는 이름만 훅이다 — 전역 store 의 ref 를 그대로 돌려준다
  // (`hooks/useNavigationContainerRef.js`). 알림 탭처럼 컴포넌트 밖에서도 불리므로 별칭으로 받는다.
  const navigationRef = rootNavigationRef();
  const focused = navigationRef.isReady() ? navigationRef.getCurrentRoute() : undefined;
  const href: Href = params?.event
    ? { pathname: '/calendar', params: { event: params.event, at: String(Date.now()) } }
    : '/calendar';
  if (isTabRoute(focused)) router.navigate(href);
  else router.dismissTo(href);
}
