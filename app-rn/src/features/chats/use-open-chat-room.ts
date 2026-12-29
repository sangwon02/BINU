import { router, useNavigationContainerRef, type Href } from 'expo-router';
import { useCallback } from 'react';

import { openChatRoom } from './entry-routes';

/**
 * 방 열기 — 화면 · 훅에서 쓰는 `openChatRoom` (2026-10-21).
 *
 * 맨 위 화면은 **누르는 그 순간** 내비게이션 컨테이너에서 읽는다. 훅의 `usePathname` 같은
 * 값은 다음 렌더에야 바뀌어서, 화면이 막 쌓이는 동안 들어온 두 번째 탭은 옛 값을 본다.
 */
export function useOpenChatRoom(): (href: Href) => void {
  // `router` 는 `useRouter()` 와 같은 객체다(expo-router `hooks/useRouter.js`) — 전역 가드도
  // 그 객체에 씌워져 있다.
  const navigationRef = useNavigationContainerRef();
  return useCallback(
    (href: Href) => {
      const focused = navigationRef.isReady() ? navigationRef.getCurrentRoute() : undefined;
      openChatRoom(router, href, focused);
    },
    [navigationRef],
  );
}
