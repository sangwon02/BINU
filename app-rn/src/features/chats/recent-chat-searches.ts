import { createRecentIdStore, pushRecentId, RECENT_ID_LIMIT } from '@/lib/recent-ids';

/**
 * 채팅 검색의 "최근 검색 기록" — 스펙 `채팅 검색 - 최근 검색 기록`.
 *
 * ── 무엇을 저장하나 ────────────────────────────────────────────────────────
 * 친구 검색과 같은 결정이다(`features/friends/recent-searches`): 검색어 문자열이
 * 아니라 **내가 검색해서 연 방**을 저장한다. 목업이 이 목록을 채팅 목록과 **똑같은
 * 행**(아바타 · 날짜 · 미리보기 · 안읽음 배지)으로 그려 놓았고, 그 행을 그리려면
 * 방이 특정돼야 하기 때문이다.
 *
 * ⚠️ 키는 방 id 가 아니라 **`ChatRow.rowKey`** 다. 같은 상대와의 일반 1:1 과 비밀 1:1 은
 * bare id 를 공유해서, id 로 저장하면 둘 중 어느 방을 열었는지 되살릴 수 없다
 * (목록의 고정 상태도 같은 이유로 rowKey 축을 쓴다).
 */

/** 스펙: "최근 검색 기록은 최대 20개까지 노출". */
export const RECENT_CHAT_SEARCH_LIMIT = RECENT_ID_LIMIT;

const store = createRecentIdStore({
  mmkvId: 'binu.chat-search',
  key: 'chat-search.recent',
});

/** 방금 연 방을 맨 앞으로 올린 새 목록(순수). 규칙은 `pushRecentId` 참조. */
export function pushRecentChatSearch(rowKeys: readonly string[], rowKey: string): string[] {
  return pushRecentId(rowKeys, rowKey);
}

export function loadRecentChatSearches(): string[] {
  return store.load();
}

export function saveRecentChatSearches(rowKeys: readonly string[]): void {
  store.save(rowKeys);
}

/** 스펙: "Remove All 선택 시 전체 검색 기록 삭제". */
export function clearRecentChatSearches(): void {
  store.clear();
}
