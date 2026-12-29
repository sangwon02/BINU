import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';

import { ApiRequestError } from '@/api/client';
import { isRelatedQuery, useSearchUsers } from '@/api/hooks/useUserSearch';
import type { UserSearchResult } from '@/api/schemas/friends';
import { useAuthStore } from '@/store/auth-store';

import type { FriendRelation } from './friend-relation';
import { useFriendRelationLists } from './use-friend-relation-lists';
import { normalizeUserSearchQuery, resolveUserSearchRelation } from './user-search-model';

/**
 * 친구 추가 화면의 아이디 검색 상태 (2026-10-27) — 치는 동안 맞는 사람 목록을 띄운다.
 *
 * 친구 검색(`use-friend-search`)과 같은 틀이다: 입력이 250ms 멈춰야 묻고, 검색어가 비면
 * 목록을 숨긴다. 다른 점은 찾는 범위가 **친구 밖**이라는 것과, 옛 서버에는 이 API 가
 * 없다는 것이다(404 → 이 실행 동안 목록을 접고 원래의 "입력 → 확인 모달" 만 남긴다).
 */

/** `use-friend-search` 와 같은 값 — 두 검색 화면의 반응 속도가 같아야 한다. */
const DEBOUNCE_MS = 250;

/** 로딩 · 빈 결과에서 렌더마다 새 배열이 생기지 않게 고정한다(`use-friend-search` 와 같은 이유). */
const NO_RESULTS: never[] = [];

/**
 * 속도 제한(429)에 걸린 뒤 저절로 다시 묻기까지 — 서버 창 길이(`USER_SEARCH_RATE_WINDOW_SEC`
 * 10초)와 같다. 서버는 막힌 요청을 세지 않으므로 이만큼 지나면 그 창의 기록이 모두 빠져 있다.
 * 응답 헤더(Retry-After)는 앱의 요청 오류에 실리지 않아 고정값으로 기다린다.
 */
export const USER_SEARCH_RATE_LIMIT_RETRY_MS = 10_000;

/**
 * 서버가 `/users/search` 를 모른다고(404) 답했는가 — **이 실행 동안** 기억한다.
 *
 * 화면을 다시 열 때마다 물어보면 옛 서버에 404 만 쌓인다. 저장하지 않는 이유: 서버가 새로
 * 배포되면 앱을 다시 켜는 것만으로 목록이 돌아와야 한다.
 */
interface UserSearchSupportState {
  unsupported: boolean;
  markUnsupported(): void;
}

export const useUserSearchSupportStore = create<UserSearchSupportState>((set) => ({
  unsupported: false,
  markUnsupported: () => set({ unsupported: true }),
}));

/** 화면에 그리는 결과 한 줄 — 관계는 이 기기의 목록으로 다시 계산한 값이다. */
export interface UserSearchRow extends Omit<UserSearchResult, 'relation'> {
  relation: FriendRelation;
}

export interface UserSearch {
  /**
   * 정규화된 지금 검색어(`@` · 대소문자 없음). 하이라이트에 쓴다 — 사람이 친 `@kim` 그대로는
   * `@` 때문에 아무 데도 안 맞는다. 비어 있으면 아직 안 친 것이다(안내 문구).
   */
  query: string;
  results: UserSearchRow[];
  /** 옛 서버라 이 기능이 없다 — 결과 구역을 아예 그리지 않는다. */
  unsupported: boolean;
  loading: boolean;
  isError: boolean;
  /** 너무 자주 검색해 서버가 잠시 막았다(429). 창(10초)이 지나면 저절로 다시 묻는다. */
  rateLimited: boolean;
  /** 더 맞는 사람이 있는데 서버가 잘랐다 — "더 입력해 좁혀 보세요". */
  truncated: boolean;
  retry: () => void;
}

export function useUserSearch(input: string): UserSearch {
  const query = normalizeUserSearchQuery(input);
  // 실제로 서버에 물어본 검색어. `query` 가 앞서고 이쪽이 250ms 뒤에 따라온다.
  const [committed, setCommitted] = useState('');

  useEffect(() => {
    if (query === committed) return;
    const timer = setTimeout(() => setCommitted(query), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, committed]);

  const knownUnsupported = useUserSearchSupportStore((state) => state.unsupported);
  const search = useSearchUsers(committed, !knownUnsupported);
  const status = search.error instanceof ApiRequestError ? search.error.status : null;
  const notFound = status === 404;
  useEffect(() => {
    if (notFound) useUserSearchSupportStore.getState().markUnsupported();
  }, [notFound]);
  // 기억해 두는 건 위 effect 지만, 404 가 온 바로 그 렌더부터 접는다.
  const unsupported = knownUnsupported || notFound;

  // 관계 칩은 이 기기의 친구 · 요청 목록으로 계산한다(`resolveUserSearchRelation`).
  // 프로필 화면이 같은 목록을 쓰므로 대개 캐시에 이미 있다. 2026-10-27 부터 차단 목록도 본다 —
  // 서버가 차단 관계를 결과에서 빼지만, 방금 차단한 사람이 띄워 둔 결과에 남아 있을 수 있다.
  const lists = useFriendRelationLists();
  const friendList = lists.friends;
  const sentList = lists.sentRequests;
  const receivedList = lists.receivedRequests;
  const blockList = lists.blocks;
  const me = useAuthStore((state) => state.username);

  // 마지막 글자를 친 뒤 아직 그 검색어로 안 물어본 구간. 사용자 눈에는 로딩과 같다.
  const settling = query !== committed;
  // ⚠️ 검색어가 비면 **바로** 숨긴다 — 디바운스(250ms)를 기다리면 지운 뒤에도 옛 목록이
  // 남아 있고, 직전 결과를 두는 쿼리 설정(placeholderData)이 그걸 계속 쥐고 있다.
  const showing = query !== '' && committed !== '' && !unsupported;
  // 디바운스 구간에서 입력이 **관련 없는 말로** 바뀌었으면(전체 선택 후 붙여넣기 · 자동완성으로
  // `kim` → `lee`) 직전 검색어의 줄을 숨긴다 — 안 그러면 250ms 동안 `kim` 의 줄이 `lee` 의
  // 결과처럼 보이고 눌리기까지 한다. 한 글자 더 치거나 지운 것이면 그대로 둔다(깜빡임 방지).
  const current = query === committed || isRelatedQuery(committed, query);
  const data = showing && current ? search.data : undefined;

  const results = useMemo<UserSearchRow[]>(() => {
    if (data === undefined) return NO_RESULTS;
    return data.items.map((item) => ({
      ...item,
      relation: resolveUserSearchRelation(item, {
        me,
        friends: friendList,
        sentRequests: sentList,
        receivedRequests: receivedList,
        blocks: blockList,
      }),
    }));
  }, [data, me, friendList, sentList, receivedList, blockList]);

  const rateLimited = !settling && status === 429;
  const refetch = search.refetch;
  // 막힌 동안 "다시 시도" 를 눌러 봐야 창 안이라 또 429 다. 대신 창이 지나면 한 번 저절로 다시
  // 묻는다. 그게 또 막히면(그 사이 다른 검색이 자리를 썼다) 오류 시각이 바뀌어 다시 기다린다.
  useEffect(() => {
    if (!rateLimited) return;
    const timer = setTimeout(() => {
      void refetch();
    }, USER_SEARCH_RATE_LIMIT_RETRY_MS);
    return () => clearTimeout(timer);
  }, [rateLimited, refetch, search.errorUpdatedAt]);

  return {
    query,
    results,
    unsupported,
    loading: query !== '' && (settling || search.isLoading),
    // 디바운스 구간에서는 직전 검색어의 실패를 새 검색어의 실패처럼 보여주지 않는다.
    isError: !settling && search.isError && !notFound && !rateLimited,
    rateLimited,
    truncated: data?.truncated ?? false,
    retry: () => {
      void search.refetch();
    },
  };
}
