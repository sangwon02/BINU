import { router } from 'expo-router';

import { FriendSearchView } from '@/features/friends/components/friend-search-view';
import { useFriendSearch } from '@/features/friends/use-friend-search';

/**
 * `/friend-search` — 스펙 Section A "search Icon 선택 시 친구 검색 화면으로 이동".
 *
 * 탭 밖의 `(app)` 스택 화면이다(`add-friend`·`settings` 와 같은 층). 그래서 검색 중에는
 * 탭바가 덮이지 않고, 뒤로가면 친구 탭이 검색 이전 상태 그대로 남는다 — 예전 인라인
 * 토글은 검색을 켜면 친구 탭 자체가 결과 화면으로 바뀌어서 그럴 자리가 없었다.
 */
export default function FriendSearchRoute() {
  const search = useFriendSearch();

  return (
    <FriendSearchView
      query={search.query}
      results={search.results}
      recent={search.recent}
      loading={search.loading}
      isError={search.isError}
      mutualUsernames={search.mutualUsernames}
      onQueryChange={search.setQuery}
      onBack={() => router.back()}
      // 사람을 여는 것이 곧 "검색을 완료한 것" 이다 — 그 순간 기록 맨 앞으로 올린다.
      // 기록 행에서 눌러도 같은 경로라, 다시 연 사람이 자연히 다시 맨 위로 간다.
      // 친구 탭 목록과 **같은 곳**으로 간다 — 검색은 목록을 좁히는 것이지 다른
      // 종류의 사람을 보여주는 게 아니다.
      onOpenFriend={(id) => {
        search.recordOpen(id);
        router.push(`/friend/${id}`);
      }}
      onClearRecent={search.clearRecent}
      onRetry={search.retry}
    />
  );
}
