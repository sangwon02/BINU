import type { ConversationSummary } from '@/api/schemas/conversations';
import type { FriendSummary } from '@/api/schemas/friends';
import { rankText, TEXT_MATCH_RANK } from '@/lib/text-match';

import { listPreviewText } from './list-preview-text';

/**
 * Pure chat-search logic, ported from the legacy ChatsSearchViewModel +
 * RemoteConversationsRepository.observeSearchResults. Searches friends (name /
 * username) and conversations (title / last-message preview). Secret rooms are
 * excluded from the message search unless the module is READY — fail-closed, so
 * a locked secret body never surfaces in results (legacy `includeSecretMessages`).
 *
 * 2026-08 목업(`채팅 검색 - 일치 검색어 표시`)이 "채팅 **내용** 기반 검색" 을 요구해서,
 * 마지막 메시지 한 줄이 아니라 **로컬에 남아 있는 대화**까지 훑는다 — 그 재료를 넘겨
 * 주는 것이 `index`(방 id → 최근 메시지들)이고, 만드는 곳은 `chat-message-index.ts` 다.
 * 안 넘기면 예전처럼 제목 + 마지막 메시지 미리보기만 본다(순수 함수로 남기기 위한 선택).
 */

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

/** Friends whose nickname or username contains the query (case-insensitive). */
export function matchFriends(friends: FriendSummary[], query: string): FriendSummary[] {
  const q = normalize(query);
  if (q.length === 0) return [];
  return friends.filter(
    (f) => f.nickname.toLowerCase().includes(q) || f.username.toLowerCase().includes(q),
  );
}

export interface MessageMatch {
  conversationId: string;
  title: string;
  /** 화면에 보여줄 **일치한 글자** — 제목이 걸렸으면 제목, 아니면 그 말이 오간 메시지. */
  snippet: string;
  /** 어디서 걸렸나. 정렬(제목 우선)에 쓴다. */
  source: MatchSource;
  /** 1:1 secret room (E2EE via module ROOM_OPEN). */
  isSecret: boolean;
  /** Secret group room (`sg_` id prefix) — opens at `/chat/[id]` like all rooms
   *  (secret 1:1 too, since the Option B cutover retired the `/gate` screen);
   *  the thread screen branches on the prefix (legacy MLS-lite
   *  `/secret-group/[id]` route was deleted in P2-E). */
  isSecretGroup: boolean;
  matchedAt: string | null;
}

/**
 * 방 하나의 로컬 메시지들 — 최신이 뒤. `chat-message-index.ts` 가 만든다.
 * 여기서는 본문만 쓰므로 최소 모양만 요구한다.
 */
export type RoomMessageIndex = Readonly<Record<string, readonly { bodyText: string }[]>>;

/**
 * 제목 · 로컬 대화 · 마지막 미리보기 순으로 훑어 **일치한 글자**를 스니펫으로 돌려준다.
 *
 * 순서가 곧 우선순위다 — 방 제목이 걸렸으면 그게 사용자가 찾던 것이고, 아니면 실제로
 * 그 말이 오간 메시지를 보여줘야 한다(목업의 결과 행이 메시지 본문인 이유). 마지막
 * 미리보기는 로컬 대화가 아직 없거나(색인 전) 비밀방처럼 색인에서 빠진 방의 폴백이다.
 */
function matchIn(
  title: string,
  preview: string,
  messages: readonly { bodyText: string }[] | undefined,
  q: string,
): { snippet: string; source: MatchSource } | null {
  if (title.toLowerCase().includes(q)) return { snippet: title, source: MATCH_SOURCE.title };
  if (messages) {
    // 최신부터 본다 — 같은 말이 여러 번 오갔으면 가장 최근 것이 찾던 것이다.
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const body = listPreviewText(messages[i].bodyText);
      if (body.toLowerCase().includes(q)) return { snippet: body, source: MATCH_SOURCE.message };
    }
  }
  if (preview.toLowerCase().includes(q)) return { snippet: preview, source: MATCH_SOURCE.preview };
  return null;
}

/** 무엇이 걸렸나 — 정렬에서 제목 일치를 메시지 일치보다 위로 올리는 데 쓴다. */
export const MATCH_SOURCE = { title: 'title', message: 'message', preview: 'preview' } as const;
export type MatchSource = (typeof MATCH_SOURCE)[keyof typeof MATCH_SOURCE];

/** Conversations whose title, local messages, or last-message preview contain the query. */
export function matchConversations(
  conversations: ConversationSummary[],
  query: string,
  options: { includeSecret: boolean; index?: RoomMessageIndex },
): MessageMatch[] {
  const q = normalize(query);
  if (q.length === 0) return [];
  const results: MessageMatch[] = [];
  for (const c of conversations) {
    const type = c.type.toLowerCase();
    // 비밀 1:1 도 id 접두가 정본이다 (아래 비밀 그룹과 같은 이유).
    // ⚠️ 이걸 빼면 fail-open 이 두 가지로 난다. (1) 모듈이 꺼져 있어도 비밀
    // 1:1 이 검색에 노출된다. (2) 더 나쁘게는 검색 결과를 누를 때
    // `secret=1` 없는 경로로 열려 **일반 1:1 스레드**가 뜨고, 거기서는 방 id 가
    // 상대 id 로 취급돼 `GET /prekeys/sd_...` 404 로 전송이 죽는다 (2026-08-22).
    const isSecret = type === 'secret' || /^s[de]_/.test(c.conversation_id);
    // id 접두가 정본 — 서버는 비밀 그룹도 type='group' 으로 내려준다
    // (chats-model.ts 의 같은 판정 참조). 여기서 놓치면 모듈이 꺼진 상태에서도
    // 비밀 그룹이 검색 결과에 노출되는 fail-open 이 된다.
    const isSecretGroup = type === 'secret_group' || c.conversation_id.startsWith('sg_');
    // fail-closed: no secret body when module off (applies to both 1:1 and group).
    if ((isSecret || isSecretGroup) && !options.includeSecret) continue;
    const title = c.title ?? '';
    // 저장 원문에는 봉투(타이머 · 답장 · 미디어 · 카드)가 실려 있다 — 목록과 같은 한 줄로
    // 바꿔서 찾는다. 안 그러면 "quote" 같은 봉투 글자에 걸리고, 결과 스니펫에 원문이 샌다.
    // 보호된 작성자의 미리보기(열린 글 포함)는 찾지 않는다 — 일반 1:1 모듈 보호(2026-11-01).
    const preview = c.protected_preview === true ? '' : listPreviewText(c.last_message_preview);
    const hit = matchIn(title, preview, options.index?.[c.conversation_id], q);
    if (hit) {
      results.push({
        conversationId: c.conversation_id,
        title,
        snippet: hit.snippet,
        source: hit.source,
        isSecret,
        isSecretGroup,
        matchedAt: c.last_message_at ?? null,
      });
    }
  }
  return results;
}

export interface SearchResults {
  query: string;
  matchedFriends: FriendSummary[];
  matchedMessages: MessageMatch[];
}

export function buildSearchResults(
  query: string,
  friends: FriendSummary[],
  conversations: ConversationSummary[],
  options: { moduleReady: boolean; index?: RoomMessageIndex },
): SearchResults {
  return {
    query,
    matchedFriends: matchFriends(friends, query),
    matchedMessages: sortMessageMatches(
      matchConversations(conversations, query, {
        includeSecret: options.moduleReady,
        ...(options.index === undefined ? {} : { index: options.index }),
      }),
      query,
    ),
  };
}

/**
 * 스펙: "검색 결과 검색어와 일치도 기준으로 정렬".
 *
 * 1차는 **어디서 걸렸나**(제목 > 메시지·미리보기) — 방 이름이 걸린 방이 그 말이 한 번
 * 오간 방보다 위다. 2차는 일치 등급(정확 > 앞부분 > 중간), 3차는 일치한 글자의 길이
 * (짧을수록 검색어에 가깝다). 목업이 `ABC` 로 검색해 그린 순서가 이 규칙 그대로다:
 *   `ABCD` → `ABCDEFG` → `AB ABCD` → `QWERTYABCD`
 *
 * **항상 새 배열**을 만든다 — 인자는 위에서 만든 것이지만, 제자리 정렬은 호출부가
 * 캐시 배열을 넘기기 시작하는 순간 조용한 오염이 된다(친구 쪽 `sortByMatch` 와 같은 규율).
 */
export function sortMessageMatches(matches: MessageMatch[], query: string): MessageMatch[] {
  const needle = query.trim();
  if (!needle) return [...matches];
  const sourceRank = (source: MatchSource) => (source === MATCH_SOURCE.title ? 0 : 1);
  return [...matches].sort((a, b) => {
    const bySource = sourceRank(a.source) - sourceRank(b.source);
    if (bySource !== 0) return bySource;
    // 일치가 없을 수는 없다(걸렸으니 결과에 있다) — 방어적으로 '중간' 으로 떨어뜨린다.
    const rankA = rankText(a.snippet, needle) ?? TEXT_MATCH_RANK.contains;
    const rankB = rankText(b.snippet, needle) ?? TEXT_MATCH_RANK.contains;
    if (rankA !== rankB) return rankA - rankB;
    if (a.snippet.length !== b.snippet.length) return a.snippet.length - b.snippet.length;
    return a.title.localeCompare(b.title, 'ko');
  });
}

export function hasAnyResults(results: SearchResults): boolean {
  return results.matchedFriends.length > 0 || results.matchedMessages.length > 0;
}
