import { useMemo, useState } from 'react';

import { useConversationList } from '@/api/hooks/useConversations';
import type { FriendSummary } from '@/api/schemas/friends';
import { toConversationRow } from '@/features/chats/chats-model';
import { useAuthStore } from '@/store/auth-store';

import { sortFriends, type FriendSortMode } from './friends-model';

/**
 * 친구 목록 정렬 — 리디자인 목업의 `A–Z · Recent` 토글 뒤에 있는 로직.
 *
 * 왜 훅으로 뺐나: 컨테이너 안에 useMemo 로 인라인하면 React Compiler 가 그 컴포넌트를
 * 최적화에서 제외(bail)하고 lint 게이트가 걸린다. 다른 화면도 같은 이유로 파생 로직을
 * 훅으로 뽑아 뒀다.
 */

/**
 * 친구 username → 그 사람과 마지막으로 주고받은 시각(epoch ms).
 *
 * ⚠️ **친구 API 에는 시간이 없다.** 서버 `serialize_friend_summary` 가 내려주는 건
 * user_id/username/handle/nickname/profile_image_url/is_favorite/is_online 뿐이라
 * 친구가 된 시각도, 마지막 대화 시각도 모른다. 그래서 최근순은 이미 클라이언트가
 * 들고 있는 **대화 목록에서 빌려온다** — 그 사람과의 1:1 방 `last_message_at`.
 *
 * 비용: `useConversationList()` 는 채팅 홈이 쓰는 것과 **같은 쿼리 키**를 공유하고
 * 내부가 메모돼 있어서, 친구 탭에서 부른다고 요청이 새로 나가지 않는다(캐시 히트).
 */
export function useFriendRecency(): ReadonlyMap<string, number> {
  const username = useAuthStore((state) => state.username);
  const { list } = useConversationList();

  return useMemo(() => {
    const byUsername = new Map<string, number>();
    for (const summary of list) {
      const row = toConversationRow(summary, username);
      // 단체방은 상대가 특정되지 않아 `peerUsername` 이 null 이다 — 건너뛴다.
      if (!row.peerUsername || !row.lastMessageAt) continue;
      const at = Date.parse(row.lastMessageAt);
      if (Number.isNaN(at)) continue;
      // 같은 상대와 방이 여러 개일 수 있다(정상 1:1 과 비밀 1:1 은 별개 방이고,
      // 비밀 1:1 은 같은 상대와도 여러 개가 생긴다). 가장 최근 것을 점수로 쓴다.
      const prev = byUsername.get(row.peerUsername);
      if (prev === undefined || at > prev) byUsername.set(row.peerUsername, at);
    }
    return byUsername;
  }, [list, username]);
}

export interface SortedFriends {
  sortMode: FriendSortMode;
  setSortMode: (mode: FriendSortMode) => void;
  sorted: FriendSummary[];
}

/**
 * 기본값이 `name` 인 이유: 서버도 이미 이름순으로 내려주므로 첫 화면이 정렬 때문에
 * 흔들리지 않는다. 반대로 `recent` 를 기본으로 두면 대화 목록이 로드되기 전 한 번,
 * 로드된 뒤 한 번 순서가 바뀌어 보인다.
 */
export function useSortedFriends(friends: FriendSummary[]): SortedFriends {
  const [sortMode, setSortMode] = useState<FriendSortMode>('name');
  const recency = useFriendRecency();
  const sorted = useMemo(
    () => sortFriends(friends, sortMode, recency),
    [friends, sortMode, recency],
  );
  return { sortMode, setSortMode, sorted };
}
