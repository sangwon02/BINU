import type { FriendSummary } from '@/api/schemas/friends';
import { rankText } from '@/lib/text-match';

import { displayName } from './friends-model';

/**
 * 친구 검색 결과의 **일치 판정** — 스펙 `친구 검색 - 일치 검색어 표시`.
 *
 * 두 가지를 담당한다:
 * 1. "검색어와 일치하는 텍스트 Highlight 처리" → 공용 `matchRange`(여기서 다시 내보낸다)
 * 2. "검색 결과 검색어와 일치도 기준으로 정렬" → {@link sortByMatch}
 *
 * 일치 구간·등급 계산 자체는 채팅 검색과 **같은 규칙**이라 `lib/text-match` 에 있다.
 * 여기 남은 것은 친구 고유의 축(이름이 핸들보다 앞선다)뿐이다.
 *
 * ⚠️ **거르지는 않는다.** 무엇이 결과인지는 서버가 정한다(`GET /friends?query=` 는
 * username·nickname·handle 을 대소문자 무시 부분일치로 훑는다). 여기서 한 번 더
 * 거르면 서버가 `username`(난수 아이디)으로 찾아 준 사람을 화면이 도로 지운다.
 * 그런 사람은 화면에 보이는 글자(닉네임·핸들)에는 일치가 없어 등급만 맨 뒤가 된다.
 *
 * React-free 순수 모듈이라 렌더 없이 단위 테스트한다(`chat-search-model` 과 같은 규율).
 */

// 기존 호출부(친구 행 하이라이트 · 이 모듈의 테스트)가 그대로 쓰도록 다시 내보낸다.
export { matchRange, type MatchRange } from '@/lib/text-match';

/**
 * 일치 등급 — **작을수록 위로** 간다.
 *
 * 목업이 `ABC` 로 검색했을 때 그린 순서가 그대로 이 표다:
 *   ABC(정확) → ABCD(앞부분) → ABCDE(앞부분, 더 김) → DEFGH @ABC(핸들)
 * 즉 **이름 일치가 핸들 일치보다 항상 앞선다.** 사람이 검색창에 치는 것은 보통
 * 기억하는 이름이고, 핸들은 그 이름이 안 떠오를 때 쓰는 축이라고 봤다.
 */
export const MATCH_RANK = {
  nameExact: 0,
  namePrefix: 1,
  nameContains: 2,
  handleExact: 3,
  handlePrefix: 4,
  handleContains: 5,
  /** 화면에 보이는 글자에는 일치가 없다 — 서버가 난수 `username` 으로 찾아 준 경우. */
  none: 6,
} as const;

export type MatchRank = (typeof MATCH_RANK)[keyof typeof MATCH_RANK];

export interface MatchScore {
  rank: MatchRank;
  /**
   * 같은 등급 안에서의 2차 기준 — 일치한 **대상 문자열의 길이**.
   * 짧을수록 검색어에 가깝다(`ABCD` 가 `ABCDE` 보다 위). 등급이 `none` 이면 0.
   */
  length: number;
}

/** 공용 3등급(정확/앞부분/중간)을 이름(0-2) 또는 핸들(3-5) 자리로 옮긴다. */
function rankOf(text: string, needle: string, base: 0 | 3): MatchRank | null {
  const rank = rankText(text, needle);
  if (rank === null) return null;
  return (base + rank) as MatchRank;
}

/**
 * 한 사람의 일치 점수. 이름을 먼저 보고, 이름에 일치가 없을 때만 핸들을 본다 —
 * 이름 쪽 등급이 항상 핸들 쪽보다 작으므로 이름에 일치가 있으면 그게 최선이다.
 */
export function scoreFriend(friend: FriendSummary, query: string): MatchScore {
  const needle = query.trim().toLowerCase();
  if (!needle) return { rank: MATCH_RANK.none, length: 0 };

  const name = displayName(friend);
  const nameRank = rankOf(name, needle, 0);
  if (nameRank !== null) return { rank: nameRank, length: name.length };

  const handle = (friend.handle ?? '').trim();
  if (handle) {
    const handleRank = rankOf(handle, needle, 3);
    if (handleRank !== null) return { rank: handleRank, length: handle.length };
  }

  return { rank: MATCH_RANK.none, length: 0 };
}

/**
 * 스펙: "검색 결과 검색어와 일치도 기준으로 정렬".
 *
 * **항상 새 배열**을 만든다. 인자로 받은 배열은 React Query 캐시가 들고 있는 바로 그
 * 배열이라 `.sort()` 로 제자리 정렬하면 캐시를 오염시킨다(`sortFriends` 와 같은 이유).
 *
 * 동점이면 이름순으로 떨어뜨려서 순서가 렌더마다 흔들리지 않게 한다 —
 * `Array.prototype.sort` 는 안정 정렬이지만 입력 순서 자체가 서버 응답에 좌우된다.
 */
export function sortByMatch(friends: FriendSummary[], query: string): FriendSummary[] {
  const needle = query.trim();
  if (!needle) return [...friends];

  const scored = friends.map((friend) => ({ friend, score: scoreFriend(friend, needle) }));
  scored.sort((a, b) => {
    if (a.score.rank !== b.score.rank) return a.score.rank - b.score.rank;
    if (a.score.length !== b.score.length) return a.score.length - b.score.length;
    return displayName(a.friend).localeCompare(displayName(b.friend), 'ko');
  });
  return scored.map((entry) => entry.friend);
}

/**
 * 서버 `GET /friends?query=` 와 **같은 거르기** — username · nickname · handle 중 하나에 검색어가
 * 대소문자 무시 부분일치하면 남긴다(2026-10-27).
 *
 * 서버가 거르는 것은 서로 추가한 친구뿐이라, 친구 탭에 같이 보이는 "한쪽으로 추가한 사람" 은 앱이
 * 같은 규칙으로 거른다 — 같은 검색어에 두 묶음이 다른 기준으로 걸리면 안 된다.
 */
export function matchesFriendQuery(
  person: Pick<FriendSummary, 'username' | 'nickname' | 'handle'>,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [person.username, person.nickname, person.handle ?? ''].some((value) =>
    value.toLowerCase().includes(needle),
  );
}
