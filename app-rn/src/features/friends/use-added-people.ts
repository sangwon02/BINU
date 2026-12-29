import { useMemo } from 'react';

import { useFriends, useSentFriendRequests } from '@/api/hooks/useFriends';
import type { FriendSummary } from '@/api/schemas/friends';

import { mergeAddedPeople } from './follow-model';

/**
 * 내가 추가한 사람 전부 — 서로 추가한 친구 + 한쪽으로 추가한 사람 (2026-10-27).
 *
 * 친구 탭 목록 · 친구 검색 · 대화 상대 고르기(일반)가 같은 집합을 써야 한다. 친구 탭에 보이는
 * 사람이 검색이나 고르기에서 안 나오면 "어디 갔지" 가 된다. 승인 대기(비공개 계정에 보낸 요청)는
 * 아직 추가가 아니라 빠진다.
 *
 * 옛 서버는 보낸 줄에 `follow_state` 가 없어 전부 요청으로 읽힌다 — 그때 이 목록은 친구 목록과
 * 같다(예전 그대로).
 *
 * `useFriends()` 자체는 서로 추가한 친구만 그대로 둔다 — 비밀 대화 · 비밀 단톡 초대 · 모듈 상태처럼
 * 서로 추가가 조건인 곳이 그 목록을 믿는다. 일반 단톡 초대는 서버가 `group_invite_public` 을 알리면
 * 이 집합 전체를 쓰고, 모르는 서버면 서로 추가한 친구만 쓴다(2026-11-05).
 */
export interface AddedPeople {
  /** 친구 먼저, 그 뒤에 한쪽으로 추가한 사람. 친구 목록을 아직 못 받았으면 빈 배열. */
  people: FriendSummary[];
  /** 서로 추가한 친구의 username(소문자) — 접속 배지 · 서로 추가가 조건인 단톡이 이걸 본다. */
  mutualUsernames: ReadonlySet<string>;
  /** 친구 목록 기준 — 보낸 줄은 늦게 와도 목록을 막지 않는다(친구가 먼저 보인다). */
  isLoading: boolean;
  /** 보낸 줄까지 받았다. 한쪽으로 추가한 사람이 목록에 있는지는 이 뒤에야 안다. */
  sentLoaded: boolean;
  isError: boolean;
  refetch: () => Promise<unknown>;
}

const NO_PEOPLE: FriendSummary[] = [];

export function useAddedPeople(): AddedPeople {
  const friends = useFriends();
  const sentRequests = useSentFriendRequests();
  const friendList = friends.data;
  const sentList = sentRequests.data;
  const people = useMemo(
    () => (friendList === undefined ? NO_PEOPLE : mergeAddedPeople(friendList, sentList)),
    [friendList, sentList],
  );
  const mutualUsernames = useMemo(
    () => new Set((friendList ?? NO_PEOPLE).map((f) => f.username.toLowerCase())),
    [friendList],
  );
  const refetchFriends = friends.refetch;
  const refetchSent = sentRequests.refetch;
  return {
    people,
    mutualUsernames,
    isLoading: friends.isLoading,
    sentLoaded: sentList !== undefined,
    isError: friends.isError,
    refetch: () => Promise.all([refetchFriends(), refetchSent()]),
  };
}
