/**
 * 친구 검색 — 친구 탭과 같은 집합(서로 추가 + 한쪽 추가)을 찾는다 (2026-10-27).
 *
 * 서로 추가한 친구는 지금처럼 서버(`GET /friends?query=`)가 거르고, 한쪽으로 추가한 사람은 서버와
 * 같은 규칙으로 앱이 거른다. 최근 검색 기록도 같은 집합에서 되살린다. 옛 서버면 한쪽 추가가 없어
 * 결과가 예전과 같다.
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';

import type { FriendRequest, FriendSummary } from '@/api/schemas/friends';
import { useFriendSearch } from '@/features/friends/use-friend-search';

const BOB: FriendSummary = {
  user_id: 'bob',
  username: 'bob',
  handle: 'bobby',
  nickname: 'Bob Kim',
  is_favorite: false,
  is_online: true,
};

let mockSent: FriendRequest[] = [];
const mockFriendsQuery = jest.fn();
jest.mock('@/api/hooks/useFriends', () => ({
  // 서버 검색 흉내 — 검색어가 있으면 서로 추가한 친구 중 맞는 사람만.
  useFriends: (query?: string) => {
    mockFriendsQuery(query);
    const all = [BOB];
    return {
      data: query ? all.filter((f) => f.nickname.toLowerCase().includes(query)) : all,
      isLoading: false,
      isError: false,
      refetch: jest.fn(),
    };
  },
  useSentFriendRequests: () => ({ data: mockSent, refetch: jest.fn() }),
}));
jest.mock('@/features/friends/recent-searches', () => ({
  loadRecentSearches: () => ['kim_follow', 'bob', 'gone'],
  saveRecentSearches: jest.fn(),
  clearRecentSearches: jest.fn(),
  pushRecentSearch: (ids: string[], id: string) => [id, ...ids.filter((x) => x !== id)],
}));

function sent(username: string, nickname: string, state: 'pending' | 'following'): FriendRequest {
  return {
    request_id: `follow-me-${username}`,
    username,
    handle: null,
    nickname,
    status: 'pending',
    follow_state: state,
  };
}

beforeEach(() => {
  mockSent = [];
  mockFriendsQuery.mockClear();
});

describe('useFriendSearch', () => {
  it('서로 추가(서버 결과) + 한쪽 추가(앱이 거름)를 같이 찾는다 — 승인 대기는 아니다', async () => {
    mockSent = [
      sent('kim_follow', 'Kim Follow', 'following'),
      sent('kim_pend', 'Kim Pend', 'pending'),
    ];
    const { result } = await renderHook(() => useFriendSearch());

    await act(async () => result.current.setQuery('kim'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.results.map((f) => f.username).sort()).toEqual(['bob', 'kim_follow']);
    expect(mockFriendsQuery).toHaveBeenCalledWith('kim');
    // 접속 배지는 서로 추가한 친구만 — 화면이 이 집합으로 한쪽 추가 줄의 배지를 가린다.
    expect([...result.current.mutualUsernames]).toEqual(['bob']);
  });

  it('최근 검색 기록도 같은 집합에서 되살린다 — 사라진 사람은 빠진다', async () => {
    mockSent = [sent('kim_follow', 'Kim Follow', 'following')];
    const { result } = await renderHook(() => useFriendSearch());
    expect(result.current.recent.map((f) => f.username)).toEqual(['kim_follow', 'bob']);
  });

  it('옛 서버(보낸 줄이 전부 요청)면 예전 결과 그대로', async () => {
    mockSent = [sent('kim_old', 'Kim Old', 'pending')];
    const { result } = await renderHook(() => useFriendSearch());

    await act(async () => result.current.setQuery('kim'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.results.map((f) => f.username)).toEqual(['bob']);
  });
});
