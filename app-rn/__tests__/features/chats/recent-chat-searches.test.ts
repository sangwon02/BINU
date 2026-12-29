import {
  clearRecentChatSearches,
  loadRecentChatSearches,
  pushRecentChatSearch,
  RECENT_CHAT_SEARCH_LIMIT,
  saveRecentChatSearches,
} from '@/features/chats/recent-chat-searches';

/**
 * 채팅 검색 기록의 스펙 네 줄 — 친구 검색과 **같은 규칙**을 쓰는지까지 여기서 본다
 * (규칙 자체는 공용 `lib/recent-ids` 에 있다).
 *
 *  - "최근 검색 기록은 최대 20개까지 노출"
 *  - "최근 검색 순 기준 정렬"
 *  - "동일한 검색어는 중복 저장하지 않음"
 *  - "Remove All 선택 시 전체 검색 기록 삭제"
 */

beforeEach(() => {
  clearRecentChatSearches();
});

describe('pushRecentChatSearch', () => {
  it('방금 연 방이 맨 앞으로 온다 (최근 검색 순)', () => {
    expect(pushRecentChatSearch(['b', 'c'], 'a')).toEqual(['a', 'b', 'c']);
  });

  it('같은 방을 다시 열면 쌓이지 않고 앞으로 올라간다', () => {
    expect(pushRecentChatSearch(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b']);
  });

  it('20개를 넘기면 오래된 뒤쪽이 잘린다', () => {
    const many = Array.from({ length: RECENT_CHAT_SEARCH_LIMIT }, (_, i) => `k${i}`);
    const next = pushRecentChatSearch(many, 'new');

    expect(next).toHaveLength(RECENT_CHAT_SEARCH_LIMIT);
    expect(next[0]).toBe('new');
    expect(next).not.toContain(`k${RECENT_CHAT_SEARCH_LIMIT - 1}`);
  });
});

describe('저장/삭제', () => {
  it('저장한 순서 그대로 되읽는다', () => {
    saveRecentChatSearches(['a', 'b']);
    expect(loadRecentChatSearches()).toEqual(['a', 'b']);
  });

  it('Remove All 은 전부 지운다', () => {
    saveRecentChatSearches(['a', 'b']);
    clearRecentChatSearches();
    expect(loadRecentChatSearches()).toEqual([]);
  });

  it('친구 검색 기록과 **다른 저장소**다 — 한쪽을 지워도 다른 쪽은 남는다', () => {
    // 두 화면이 같은 MMKV 키를 쓰면 채팅 기록을 지울 때 친구 기록까지 사라진다.
    saveRecentChatSearches(['chat']);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const friends = require('@/features/friends/recent-searches');
    friends.saveRecentSearches(['friend']);

    clearRecentChatSearches();

    expect(loadRecentChatSearches()).toEqual([]);
    expect(friends.loadRecentSearches()).toEqual(['friend']);
  });
});
