import { router } from 'expo-router';

import { haveTabsBeenShown } from '@/lib/tabs-shown';

/** 친구 탭 — QR 화면들(Find · 내 QR)이 돌아갈 곳이 없을 때 도착하는 자리. */
export const FRIENDS_TAB_ROUTE = '/(app)/(tabs)/friends';

/** `navigation.getState()` 에서 쓰는 만큼만 추린 모양. */
export interface StackStateLike {
  index: number;
  routes: readonly { name: string }[];
}

/**
 * QR 화면들(Find · 내 QR)의 ‹ — 앞 화면으로, 돌아갈 곳이 없으면 친구 탭으로.
 *
 * 앱이 꺼진 상태에서 QR 링크로 바로 열리면 아래에는 (app) 레이아웃이 깔아 둔 탭만 있고, 그 첫 탭은
 * 채팅이다(`(app)/_layout.tsx` 의 initialRouteName · 2026-10-27). 그대로 `back()` 하면 채팅 탭에
 * 떨어지므로 그때만 친구 탭으로 간다 — 예전에 이 경우 가던 자리다. `dismissTo` 는 탭까지 걷어낸 뒤
 * 탭을 바꾼다(`entry-routes.ts` 주석).
 *
 * 앱을 쓰다가 채팅 탭 위로 QR 링크가 열린 경우도 스택 모양은 같다. 그때는 원래대로 채팅 탭으로
 * 돌아가야 하므로, 탭이 이번 실행에서 한 번이라도 보였는지(`haveTabsBeenShown`)로 가린다.
 */
export function backToFriends(state: StackStateLike | undefined): void {
  const below = state?.routes[state.index - 1];
  if (below?.name === '(tabs)' && !haveTabsBeenShown()) router.dismissTo(FRIENDS_TAB_ROUTE);
  else if (router.canGoBack()) router.back();
  else router.replace(FRIENDS_TAB_ROUTE);
}
