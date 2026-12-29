import { createRecentIdStore, pushRecentId, RECENT_ID_LIMIT } from '@/lib/recent-ids';

/**
 * 친구 검색의 "최근 검색 기록" — 스펙 `친구 검색 - 최근 검색 기록`.
 *
 * ── 무엇을 저장하나 ────────────────────────────────────────────────────────
 * **검색어 문자열이 아니라 `user_id` 를 저장한다.** 목업이 이 목록을 검색 결과와
 * 똑같은 사람 행(아바타 · 접속 배지 · `@핸들` · 상태메시지)으로 그려 놓았고, 그
 * 행을 그리려면 사람이 특정돼야 한다. 그래서 "검색 기록" 의 한 항목은 *내가 검색해서
 * 프로필을 연 사람* 이다(2026-08-20 결정 — 스펙 글의 "동일한 검색어" 는 항목 하나를
 * 가리키는 느슨한 표현으로 읽었다). 채팅 검색도 같은 방식이다(`recent-chat-searches`).
 *
 * 목록 규칙(20개 · 최근 순 · 중복 제거)과 저장소는 공용 {@link createRecentIdStore} 가
 * 든다 — 두 화면의 스펙 문구가 글자까지 같아서 규칙을 한 곳에 모았다.
 */

/** 스펙: "최근 검색 기록은 최대 20개까지 노출". */
export const RECENT_SEARCH_LIMIT = RECENT_ID_LIMIT;

const store = createRecentIdStore({
  mmkvId: 'binu.friend-search',
  key: 'friend-search.recent',
});

/** 방금 연 사람을 맨 앞으로 올린 새 목록(순수). 규칙은 `pushRecentId` 참조. */
export function pushRecentSearch(ids: readonly string[], userId: string): string[] {
  return pushRecentId(ids, userId);
}

export function loadRecentSearches(): string[] {
  return store.load();
}

export function saveRecentSearches(ids: readonly string[]): void {
  store.save(ids);
}

/** 스펙: "Remove All 선택 시 전체 검색 기록 삭제". */
export function clearRecentSearches(): void {
  store.clear();
}
