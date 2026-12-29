import { useCallback } from 'react';

import { useFriends } from '@/api/hooks/useFriends';
import { findFriendByName } from '@/features/friends/friends-model';

/**
 * username → 접속 중인가.
 *
 * 채팅방 말풍선 아바타의 **모서리 배지** 색이 이 값으로 갈린다 — 접속 중이면 라임,
 * 아니면 회색(`PixelAvatar` 의 `onlineColor`/`badgeOffline`). 배지 자체는 두 경우 모두
 * 그린다: 자리가 비면 "오프라인" 인지 "아직 모름" 인지 구분이 안 되기 때문이다.
 *
 * ## 왜 새 채널을 안 만드나
 *
 * 접속 상태의 앱 정본은 친구 목록 `GET /friends` 의 `is_online` 이다. 친구 탭의 점 ·
 * 친구 프로필 배지 · 대화 목록 행 점(`features/chats/online-presence.ts`)이 이미 전부
 * 그 축을 쓴다. 채팅방만 다른 소스를 보면 같은 사람이 목록에서는 접속 중인데 방
 * 안에서는 아닌 화면이 나온다. 그래서 {@link useAvatarResolver} 와 **같은 캐시 ·
 * 같은 조회 규칙**(`findFriendByName`)을 쓴다.
 *
 * ## 한계 (알고 쓰는 것)
 *
 * - **친구가 아닌 사람은 늘 회색이다.** 단톡방에는 친구가 아닌 멤버가 있을 수 있고,
 *   그 사람의 접속 상태는 `GET /friends` 에 없다. 아바타 사진이 같은 이유로 폴백되는
 *   것과 정확히 같은 한계다 — 사진은 나오는데 배지만 틀리는 일은 생기지 않는다.
 * - **스냅샷이다.** 친구 탭과 같은 수준으로, 쿼리 fetch 시점의 값 + 당겨서 새로고침이다.
 *   실시간 presence WS(`presence_change` — 스키마만 있고 소비자가 없다)가 배선되면
 *   그 소비자가 friends 쿼리를 무효화하는 것만으로 이 배지도 같이 실시간이 된다.
 */
export function useOnlineResolver(): (usernameOrNickname: string) => boolean {
  const friends = useFriends();
  const list = friends.data;
  return useCallback(
    (usernameOrNickname: string) => findFriendByName(list, usernameOrNickname)?.is_online ?? false,
    [list],
  );
}
