import { useCallback, useEffect, useMemo, useState } from 'react';

import { useFriends } from '@/api/hooks/useFriends';
import type { FriendSummary } from '@/api/schemas/friends';

import { useAddedPeople } from './use-added-people';

import { matchesFriendQuery, sortByMatch } from './friend-search-model';
import {
  clearRecentSearches,
  loadRecentSearches,
  pushRecentSearch,
  saveRecentSearches,
} from './recent-searches';

/**
 * 친구 검색 화면의 상태 — 스펙 Section A 의 "친구 검색 화면" + "최근 검색 기록".
 *
 * 왜 훅으로 뺐나: 라우트 컴포넌트 안에 useEffect/useMemo 로 인라인하면 React Compiler
 * 가 그 컴포넌트를 최적화에서 제외(bail)하고 lint 게이트가 걸린다. 이 저장소의 다른
 * 화면들도 같은 이유로 파생 로직을 훅으로 뽑아 뒀다(`use-sorted-friends` 참고).
 */

/**
 * 입력이 멈춘 뒤 이만큼 지나야 서버에 묻는다.
 *
 * ⚠️ 없으면 **글자 하나마다 요청이 나간다.** `useFriends(query)` 의 쿼리 키가
 * `['friends','list',query]` 라서 검색어가 바뀔 때마다 새 키 = 캐시 미스 = 새 요청이고,
 * 그때마다 `isLoading` 이 잠깐 true 로 튀어 목록 위에 로딩 히어로가 깜빡인다.
 * 250ms 는 사람이 한 글자 더 칠지 말지 정하는 시간보다 짧아서 느리게 느껴지지 않는다.
 */
const DEBOUNCE_MS = 250;

/**
 * 로딩 중 `friends.data` 는 undefined 다. 거기서 `?? []` 로 **리터럴**을 쓰면 렌더마다
 * 새 배열이 만들어져 하위 컴포넌트의 메모가 매번 무효화된다. 상수 하나로 고정한다.
 */
const NO_RESULTS: never[] = [];

export interface FriendSearch {
  /** 입력칸에 그대로 보이는 값 — 디바운스 이전이라 타이핑이 끊기지 않는다. */
  query: string;
  setQuery: (query: string) => void;
  results: FriendSummary[];
  /** 검색어가 없을 때 그 자리에 그리는 최근 검색 기록. 최근 것이 0번. */
  recent: FriendSummary[];
  loading: boolean;
  isError: boolean;
  retry: () => void;
  /** 검색 결과(또는 기록)에서 사람을 열었다 — 그 사람을 기록 맨 앞으로 올린다. */
  recordOpen: (userId: string) => void;
  clearRecent: () => void;
  /**
   * 서로 추가한 친구의 username(소문자) — 접속 배지는 이 사람들만 그린다(2026-10-27). 한쪽으로
   * 추가한 사람의 접속 상태는 서버가 안 알려 준다(회색 배지는 "오프라인" 으로 읽힌다).
   */
  mutualUsernames: ReadonlySet<string>;
}

export function useFriendSearch(): FriendSearch {
  const [query, setQuery] = useState('');
  // 실제로 서버에 물어본 검색어. `query` 가 앞서고 이쪽이 250ms 뒤에 따라온다.
  const [committed, setCommitted] = useState('');
  const trimmed = query.trim();

  useEffect(() => {
    if (trimmed === committed) return;
    const timer = setTimeout(() => setCommitted(trimmed), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [trimmed, committed]);

  // 검색어가 비면 `undefined` 로 부른다 — 친구 탭 목록과 **같은 쿼리 키**(`…,null`)라
  // 캐시 히트가 되고, 화면을 열자마자 요청이 새로 나가지 않는다.
  const friends = useFriends(committed || undefined);
  // 기록을 사람으로 되살리는 데 쓰는 **전체** 목록 — 친구 탭과 같은 "내가 추가한 사람 전부"
  // (서로 추가 + 한쪽 추가, 2026-10-27). 검색 중에는 위 쿼리가 걸러진 목록이라 여기에 못 쓴다.
  // 검색어가 없을 때는 친구 쿼리가 같은 키라 하나로 합쳐진다.
  const added = useAddedPeople();
  // 마지막 글자를 친 뒤 아직 그 검색어로 안 물어본 구간. 사용자 눈에는 로딩과 같다.
  const settling = trimmed !== committed;

  const [recentIds, setRecentIds] = useState<string[]>(loadRecentSearches);

  const recordOpen = useCallback((userId: string) => {
    setRecentIds((ids) => {
      const next = pushRecentSearch(ids, userId);
      saveRecentSearches(next);
      return next;
    });
  }, []);

  const clearRecent = useCallback(() => {
    setRecentIds([]);
    clearRecentSearches();
  }, []);

  // 스펙: "검색 결과 검색어와 일치도 기준으로 정렬". 서버는 이름순으로 내려주므로
  // `ABC` 를 찾아도 정확히 일치하는 `ABC` 가 `ABCD` 아래에 있을 수 있다.
  // ⚠️ useMemo 가 필수다 — sortByMatch 는 매번 **새 배열**을 만들어서, 메모 없이는
  // 렌더마다 참조가 바뀌어 아래 목록 전체가 다시 그려진다.
  //
  // 서로 추가한 친구는 서버가 거르고, 한쪽으로 추가한 사람은 서버와 같은 규칙으로 여기서 거른다
  // (`matchesFriendQuery`). 옛 서버면 한쪽 추가가 없어 예전 결과 그대로다.
  const people = added.people;
  const mutualUsernames = added.mutualUsernames;
  const results = useMemo(() => {
    if (!committed) return NO_RESULTS;
    const oneWay = people.filter(
      (p) => !mutualUsernames.has(p.username.toLowerCase()) && matchesFriendQuery(p, committed),
    );
    return sortByMatch([...(friends.data ?? NO_RESULTS), ...oneWay], committed);
  }, [committed, friends.data, people, mutualUsernames]);

  const recent = useMemo(() => {
    const byId = new Map(people.map((f) => [f.user_id, f]));
    // 못 찾은 id 는 조용히 버린다 — 친구를 끊었거나 목록이 아직 안 왔다는 뜻이다.
    // 저장된 순서(최근 순)를 그대로 들고 간다.
    return recentIds.flatMap((id) => {
      const found = byId.get(id);
      return found ? [found] : [];
    });
  }, [people, recentIds]);

  return {
    query,
    setQuery,
    // 검색어가 비었을 때 서버가 돌려주는 건 **전체 친구 목록**이다. 그걸 결과로
    // 흘리면 화면을 열자마자 검색하지도 않은 목록이 떠서, 이 화면이 친구 탭의
    // 복사본처럼 보인다. 안 물어본 상태는 결과 0으로 둔다(위 useMemo).
    results,
    recent,
    loading: settling || friends.isLoading,
    // 디바운스 구간에서는 직전 검색어의 실패를 새 검색어의 실패처럼 보여주지 않는다.
    isError: !settling && friends.isError,
    retry: () => {
      void friends.refetch();
    },
    recordOpen,
    clearRecent,
    mutualUsernames,
  };
}
