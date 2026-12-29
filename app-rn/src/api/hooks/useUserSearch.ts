import { useQuery } from '@tanstack/react-query';

import { apiClient } from '../client';
import { endpoints } from '../endpoints';
import { userSearchResponseSchema } from '../schemas/friends';

/**
 * `GET /users/search` — 친구 추가 화면의 아이디 검색(2026-10-27).
 *
 * 쿼리 키를 `['friends', …]` 아래에 두지 않는다. 프로필 저장이 `['friends']` 를 통째로
 * 무효화하는데(useProfile), 그 밑에 있으면 검색 결과까지 다시 받아 속도 제한(10초 20번)을
 * 괜히 갉아먹는다. 관계 칩은 친구 · 요청 목록 캐시로 다시 계산하므로 여기를 무효화할 일이 없다.
 */
export const userSearchKeys = {
  search: (query: string) => ['users', 'search', query] as const,
};

/** 한 번에 받는 사람 수 — 서버 기본값과 같다(최대 30). */
export const USER_SEARCH_LIMIT = 20;

/**
 * 같은 검색어를 이 시간 안에 다시 치면(지웠다 다시 치기 · 백스페이스) 서버에 다시 묻지 않는다.
 * 사람 목록은 초 단위로 바뀌지 않는다.
 */
const USER_SEARCH_STALE_MS = 30_000;

/**
 * 직전 결과를 새 결과가 올 때까지 그대로 둘지 — 한 글자 더 치거나 지울 때만(앞부분이 겹칠 때만)
 * 둔다. 그래야 글자마다 목록이 사라졌다 나타나지 않는다.
 *
 * 아무 직전 결과나 두지 않는 이유: 입력을 다 지웠다가 전혀 다른 말을 치면, 지우기 전 목록이
 * 새 검색어의 결과인 것처럼 잠깐 보인다. (입력이 빈 동안 목록을 숨기는 건 화면 훅 몫이다.)
 * 화면 훅도 디바운스 구간에서 같은 판정을 쓴다 — 입력을 통째로 바꾼 250ms 동안 옛 줄을 숨긴다.
 */
export function isRelatedQuery(previous: string | undefined, next: string): boolean {
  if (!previous || !next) return false;
  return next.startsWith(previous) || previous.startsWith(next);
}

/**
 * @param query 정규화된 검색어(`normalizeUserSearchQuery`). 비면 묻지 않는다.
 * @param enabled false 면 묻지 않는다 — 옛 서버(404)로 확인된 뒤에는 더 두드리지 않는다.
 */
export function useSearchUsers(query: string, enabled = true) {
  return useQuery({
    queryKey: userSearchKeys.search(query),
    queryFn: () =>
      apiClient.request(endpoints.userSearch, {
        query: { q: query, limit: USER_SEARCH_LIMIT },
        schema: userSearchResponseSchema,
      }),
    enabled: enabled && query.length > 0,
    staleTime: USER_SEARCH_STALE_MS,
    // 404(옛 서버) · 429(속도 제한)는 다시 해도 같다. 다음 입력이 곧 다음 시도다.
    retry: false,
    // ⚠️ 직전 결과가 **빈 목록**이면 두지 않는다. 한 글자는 정확히 같을 때만 찾아 대개 0개인데,
    // 그걸 두면 `k`(0개) → `ki` 를 묻는 동안 로딩 대신 "결과 없음" 이 떴다가 결과로 바뀐다.
    placeholderData: (previous, previousQuery) =>
      previous !== undefined &&
      previous.items.length > 0 &&
      isRelatedQuery(previousQuery?.queryKey[2], query)
        ? previous
        : undefined,
  });
}
