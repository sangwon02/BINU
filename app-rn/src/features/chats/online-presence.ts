import type { FriendSummary } from '@/api/schemas/friends';
import type { ChatRow } from '@/features/chats/chats-model';

/**
 * 대화 목록 행 아바타의 온라인 점(presence dot) 소스.
 *
 * `ChatsHomeView` 의 `onlineConversationIds` prop 은 2026-08 리디자인 때 스타일
 * (`presenceDot`)과 함께 들어왔지만 호출부가 값을 넘긴 적이 없어 죽은 기능이었다.
 * 접속 상태의 앱 정본은 친구 목록 `GET /friends` 의 `is_online` 이다 — 친구 탭의
 * 온라인 점(`friends-view.tsx`)과 친구 프로필 배지(QA#5, `friend-profile-view.tsx`)
 * 가 이미 같은 필드를 쓴다. 여기서도 같은 축을 쓴다: 새 presence 채널을 만들지
 * 않고, 친구 목록 스냅샷을 대화 목록 축(conversation id)으로 투영만 한다.
 *
 * ## 축 주의
 *
 * 반환 Set 의 원소는 **bare conversation id** 다 — 뷰가 `online.has(item.id)` 로
 * 읽는다(`chats-home-view.tsx`). 1:1 은 일반/비밀 모두 conversation id 가 상대
 * username 이라(`chats-model.ts` rowKey 주석) 사실상 username 집합과 겹치지만,
 * 그룹 id 가 우연히 username 과 충돌해 그룹 행에 점이 뜨는 일이 없도록 usernames
 * 를 그대로 돌려주지 않고 **1:1 행의 id 만** 골라 담는다.
 *
 * ## 신선도
 *
 * 친구 탭과 같은 수준이다: 쿼리 fetch 시점의 스냅샷 + 당겨서 새로고침. 실시간
 * presence WS(`presence_change` — 스키마만 있고 소비자는 아직 없다)가 배선되면
 * 그 소비자가 friends 쿼리를 invalidate 하는 것으로 이 점도 함께 실시간이 된다.
 */
export function onlineConversationIds(
  rows: readonly ChatRow[],
  friends: readonly Pick<FriendSummary, 'username' | 'is_online'>[] | undefined,
): ReadonlySet<string> {
  const ids = new Set<string>();
  if (!friends || friends.length === 0) return ids;

  const onlineUsernames = new Set<string>();
  for (const friend of friends) {
    if (friend.is_online) onlineUsernames.add(friend.username);
  }
  if (onlineUsernames.size === 0) return ids;

  for (const row of rows) {
    if (row.isGroup || row.isSecretGroup) continue;
    if (row.peerUsername !== null && onlineUsernames.has(row.peerUsername)) {
      ids.add(row.id);
    }
  }
  return ids;
}
