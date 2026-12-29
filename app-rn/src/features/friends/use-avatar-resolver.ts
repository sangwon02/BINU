import { useCallback } from 'react';

import { useFriends } from '@/api/hooks/useFriends';
import { findFriendByName } from '@/features/friends/friends-model';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';

import { useUserAvatarStore } from './user-avatar-store';

/**
 * username → 프로필 사진 절대 URL 리졸버.
 *
 * 친구면 친구 목록 캐시(useFriends)에서 바로 찾는다. 친구가 **아니면** 앱 공용 사진
 * 저장소(`useUserAvatarStore`)에서 찾고, 없으면 서버에 물어 둔다 — 답이 오면 이 훅을 쓰는
 * 화면이 다시 그려져 사진이 뜬다. 그 전까지(또는 사진이 없는 사람)는 null(이니셜 폴백).
 * 예전엔 친구 목록만 봐서 친구가 아닌 단톡 멤버 · 대화 상대는 늘 이니셜이었다.
 */
export function useAvatarResolver(): (usernameOrNickname: string) => string | null {
  const friends = useFriends();
  const list = friends.data;
  const known = useUserAvatarStore((state) => state.known);
  const request = useUserAvatarStore((state) => state.request);
  return useCallback(
    (usernameOrNickname: string) => {
      // username 우선, nickname 폴백 — 규칙은 `findFriendByName` 한 곳에만 있다.
      const friend = findFriendByName(list, usernameOrNickname);
      if (friend !== null) return resolveProfileImageUri(friend.profile_image_url ?? null);
      // 친구 목록이 아직 안 왔으면 묻지 않는다 — 대부분은 곧 친구 목록에서 찾힌다.
      if (list !== undefined) request(usernameOrNickname);
      return resolveProfileImageUri(known[usernameOrNickname]?.url ?? null);
    },
    [list, known, request],
  );
}
