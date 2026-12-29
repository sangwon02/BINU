/**
 * 검색어 일치 판정의 **공용 규칙** — 친구 검색과 채팅 검색이 같이 쓴다.
 *
 * 두 화면의 스펙 문구가 같다: "검색어와 일치하는 텍스트 Highlight 처리" +
 * "검색 결과 검색어와 일치도 기준으로 정렬". 규칙을 한 곳에 두지 않으면 한쪽만
 * 대소문자 무시를 잃거나, 한쪽만 '앞부분 일치' 를 우대하는 식으로 조용히 갈린다.
 *
 * React-free 순수 모듈이라 렌더 없이 단위 테스트한다.
 */

/** 하이라이트할 구간. 끝은 배타적이라 `text.slice(start, end)` 가 곧 일치 문자열이다. */
export interface MatchRange {
  start: number;
  end: number;
}

/**
 * 대소문자를 무시한 **첫** 일치 구간. 없으면 null.
 *
 * 첫 구간만 쓰는 이유: 목업이 한 줄에 한 군데만 라임으로 칠한다. 여러 구간을 칠하려면
 * 조각이 늘어나는데, 행의 글자는 어차피 한 줄이라 두 번째 일치는 대개 말줄임 뒤로 넘어간다.
 */
export function matchRange(text: string, query: string): MatchRange | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  const start = text.toLowerCase().indexOf(needle);
  if (start < 0) return null;
  return { start, end: start + needle.length };
}

/**
 * 한 문자열의 일치 등급 — **작을수록 검색어에 가깝다**. 일치가 없으면 null.
 *
 * 목업이 `ABC` 로 검색했을 때 그린 순서가 그대로 이 표다:
 *   `ABCD`(앞부분·짧음) → `ABCDEFG`(앞부분·김) → `AB ABCD`(중간) → `QWERTYABCD`(중간·김)
 * 즉 1차 기준이 등급, 2차 기준이 **대상 문자열의 길이**다(짧을수록 위).
 */
export const TEXT_MATCH_RANK = { exact: 0, prefix: 1, contains: 2 } as const;
export type TextMatchRank = (typeof TEXT_MATCH_RANK)[keyof typeof TEXT_MATCH_RANK];

export function rankText(text: string, needle: string): TextMatchRank | null {
  const lower = text.toLowerCase();
  const q = needle.trim().toLowerCase();
  if (!q) return null;
  if (lower === q) return TEXT_MATCH_RANK.exact;
  if (lower.startsWith(q)) return TEXT_MATCH_RANK.prefix;
  if (lower.includes(q)) return TEXT_MATCH_RANK.contains;
  return null;
}
