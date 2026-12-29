import {
  clearRecentSearches,
  loadRecentSearches,
  pushRecentSearch,
  RECENT_SEARCH_LIMIT,
  saveRecentSearches,
} from '@/features/friends/recent-searches';

/**
 * 최근 검색 기록 — 스펙 네 줄이 전부 `pushRecentSearch` 한 함수에 들어 있다.
 * 순수 함수라 렌더 없이 그대로 확인한다(React 19 + RNTL 제약을 안 받는다).
 */

describe('pushRecentSearch', () => {
  it('가장 최근 것이 맨 앞에 온다 ("최근 검색 순 기준 정렬")', () => {
    expect(pushRecentSearch(['b', 'c'], 'a')).toEqual(['a', 'b', 'c']);
  });

  it('같은 사람을 다시 열면 쌓이지 않고 맨 앞으로 올라온다 ("중복 저장하지 않음")', () => {
    expect(pushRecentSearch(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b']);
    // 길이가 늘지 않는 것이 요점이다 — 앞에 붙이기만 하면 'c' 가 둘이 된다.
    expect(pushRecentSearch(['a', 'b', 'c'], 'c')).toHaveLength(3);
  });

  it(`${RECENT_SEARCH_LIMIT}개를 넘으면 가장 오래된 것부터 잘린다`, () => {
    const full = Array.from({ length: RECENT_SEARCH_LIMIT }, (_, i) => `u${i}`);
    const next = pushRecentSearch(full, 'new');

    expect(next).toHaveLength(RECENT_SEARCH_LIMIT);
    expect(next[0]).toBe('new');
    // 마지막이던 u19 가 밀려난다.
    expect(next).not.toContain(`u${RECENT_SEARCH_LIMIT - 1}`);
  });

  it('빈 목록에서도 동작한다', () => {
    expect(pushRecentSearch([], 'a')).toEqual(['a']);
  });
});

describe('recent-searches 저장소', () => {
  beforeEach(() => {
    clearRecentSearches();
  });

  it('저장한 순서를 그대로 돌려준다', () => {
    saveRecentSearches(['a', 'b']);
    expect(loadRecentSearches()).toEqual(['a', 'b']);
  });

  it('Remove All 이후에는 빈 목록이다', () => {
    saveRecentSearches(['a', 'b']);
    clearRecentSearches();
    expect(loadRecentSearches()).toEqual([]);
  });

  it('저장한 적이 없으면 빈 목록이다 (첫 실행)', () => {
    expect(loadRecentSearches()).toEqual([]);
  });

  it(`저장할 때도 ${RECENT_SEARCH_LIMIT}개로 자른다`, () => {
    saveRecentSearches(Array.from({ length: RECENT_SEARCH_LIMIT + 5 }, (_, i) => `u${i}`));
    expect(loadRecentSearches()).toHaveLength(RECENT_SEARCH_LIMIT);
  });
});
