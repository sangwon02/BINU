import { useEffect } from 'react';

import { useBlocks } from '@/api/hooks/useFriends';
import { useAuthStore } from '@/store/auth-store';

import { useBlockedUsersStore } from './blocked-users-store';
import { useSocialCapability } from './use-social-capability';

/**
 * 차단 목록을 앱이 켜져 있는 동안 받아 둔다 (2026-10-27) — 앱 셸(`(app)/_layout`)에 한 번 단다.
 *
 * `useBlocks` 가 받은 목록을 동기 사본(`useBlockedUsersStore`)에 옮기므로, 어느 화면에 있든
 * 메시지 수신 경로가 "이 사람은 차단했다" 를 물어볼 수 있다. 옛 서버면 묻지 않는다(404).
 *
 * 받기 전에는 이 계정의 저장분을 먼저 올려 둔다 — 서버 목록이 오기 전에도 방의 차단 표시가 맞고,
 * 그 뒤 차단 · 해제가 저장분에도 남는다. (메시지 구독도 소켓을 열기 전에 같은 일을 한다.)
 */
export function useBlockedUsersSync(): void {
  const capable = useSocialCapability();
  const username = useAuthStore((state) => state.username);
  useEffect(() => {
    if (username) useBlockedUsersStore.getState().hydrate(username);
  }, [username]);
  useBlocks({ enabled: capable });
}
