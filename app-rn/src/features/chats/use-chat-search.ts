import { useCallback, useEffect, useMemo, useState } from 'react';

import { useConversationList } from '@/api/hooks/useConversations';
import { useFriends } from '@/api/hooks/useFriends';
import type { FriendSummary } from '@/api/schemas/friends';
import { buildChatMessageIndex } from '@/features/chats/chat-message-index';
import { buildSearchResults, type RoomMessageIndex } from '@/features/chats/chat-search-model';
import { sortByMatch } from '@/features/friends/friend-search-model';
import { toConversationRow, type ChatRow } from '@/features/chats/chats-model';
import { CHATS_FILTER, filterChatRows, rowUnreadCount } from '@/features/chats/chats-selectors';
import { onlineConversationIds } from '@/features/chats/online-presence';
import {
  clearRecentChatSearches,
  loadRecentChatSearches,
  pushRecentChatSearch,
  saveRecentChatSearches,
} from '@/features/chats/recent-chat-searches';
import { useAvatarResolver } from '@/features/friends/use-avatar-resolver';
import { useUserDisplayName } from '@/features/friends/use-display-name';
import { MODULE_STATUS } from '@/features/module/types';
import { useUnreadStore } from '@/features/notifications/unread-store';
import { useAuthStore } from '@/store/auth-store';
import { useModuleStore } from '@/store/module-store';

/**
 * 채팅 검색 화면의 상태 — 스펙 `채팅 검색 - 최근 검색 기록`.
 *
 * 왜 훅으로 뺐나: 화면 컴포넌트 안에 useMemo 로 인라인하면 React Compiler 가 그
 * 컴포넌트를 최적화에서 제외(bail)하고 lint 게이트가 걸린다. 친구 검색도 같은 이유로
 * `use-friend-search` 로 뽑아 뒀다.
 *
 * ⚠️ 검색은 **로컬에서** 한다(`buildSearchResults`). 친구 검색이 서버에 묻는 것과
 * 다른 점인데, 대화 검색의 재료가 전부 기기 안에 있기 때문이다: 목록(제목·마지막
 * 메시지)과 로컬 대화 기록. 그래서 스펙의 "검색어 입력 시 **실시간** 검색" 이
 * 디바운스 없이 그대로 된다 — 서버 왕복이 없으니 글자마다 훑어도 싸다.
 *
 * 로컬 대화 색인({@link buildChatMessageIndex})은 화면에 들어올 때 **한 번** 만든다.
 * 글자마다 방마다 DB 를 읽으면 입력이 끊긴다.
 */

/** 렌더마다 새 배열이 생기지 않도록 고정한다(메모 무효화 방지). */
const NONE: never[] = [];

/** 목록·검색이 같이 쓰는 행 한 줄 분량의 재료. 화면은 이걸 그대로 `ChatListRow` 에 넘긴다. */
export interface ChatSearchRow {
  row: ChatRow;
  unread: number;
  online: boolean;
  avatarUri: string | null;
  /** 검색 결과 행만 — 마지막 메시지 대신 **찾은 대목**을 보여준다. */
  preview?: string;
}

export interface ChatSearch {
  query: string;
  setQuery: (query: string) => void;
  /** 이름/아이디가 걸린 친구. 누르면 프로필로 간다. */
  friendResults: FriendSummary[];
  /** 제목/마지막 메시지가 걸린 방. */
  messageResults: ChatSearchRow[];
  /** 검색어가 없을 때 그 자리에 그리는 최근 검색 기록. 최근 것이 0번. */
  recent: ChatSearchRow[];
  loading: boolean;
  isError: boolean;
  retry: () => void;
  /** 결과(또는 기록)에서 방을 열었다 — 그 방을 기록 맨 앞으로 올린다. */
  recordOpen: (rowKey: string) => void;
  clearRecent: () => void;
}

export function useChatSearch(): ChatSearch {
  const [query, setQuery] = useState('');
  const trimmed = query.trim();

  const username = useAuthStore((s) => s.username);
  const conversations = useConversationList();
  const friends = useFriends();
  const moduleReady = useModuleStore((s) => s.status === MODULE_STATUS.ready);
  const resolveAvatarUri = useAvatarResolver();
  const resolveName = useUserDisplayName();
  const localUnread = useUnreadStore((s) => s.counts);

  const [recentKeys, setRecentKeys] = useState<string[]>(loadRecentChatSearches);
  const [index, setIndex] = useState<RoomMessageIndex>({});

  const recordOpen = useCallback((rowKey: string) => {
    setRecentKeys((keys) => {
      const next = pushRecentChatSearch(keys, rowKey);
      saveRecentChatSearches(next);
      return next;
    });
  }, []);

  const clearRecent = useCallback(() => {
    setRecentKeys([]);
    clearRecentChatSearches();
  }, []);

  // 목록 화면과 **같은 매핑**이다 — 같은 방이 두 화면에서 다른 제목·표식으로 보이면 안 된다.
  // 방장 닉네임(ownerLabel)도 chats.tsx 와 같은 규칙으로 채운다. 안 채우면 방장 표시에
  // 서버 난수 username 이 찍혀서, 같은 방이 목록에서는 닉네임 · 검색에서는 난수로 보였다.
  // 친구가 아닌 방장도 이름이 나오게 같은 리졸버를 쓴다(`useUserDisplayName` · 2026-10-27).
  const rows = useMemo(
    () =>
      conversations.list.map((summary) => {
        const row = toConversationRow(summary, username);
        const owner = row.ownerUsername;
        if (owner === null || row.isOwnedByMe) return row;
        const label = resolveName(owner);
        return { ...row, ownerLabel: label !== owner ? label : null };
      }),
    [conversations.list, username, resolveName],
  );
  const onlineIds = useMemo(() => onlineConversationIds(rows, friends.data), [rows, friends.data]);

  // 방 구성이 바뀔 때만 다시 읽는다 — 목록 refetch 로 배열 참조만 새로 생기는 흔한
  // 경우에는 색인을 다시 만들지 않는다(방 id 목록이 같으면 내용도 같다고 본다).
  const roomKey = useMemo(() => rows.map((row) => row.id).join('|'), [rows]);
  useEffect(() => {
    let cancelled = false;
    void buildChatMessageIndex(rows).then((next) => {
      if (!cancelled) setIndex(next);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rows 대신 그 id 목록으로 건다(위 주석).
  }, [roomKey]);

  const decorate = useCallback(
    (row: ChatRow, preview?: string): ChatSearchRow => ({
      row,
      unread: rowUnreadCount(row, localUnread),
      online: onlineIds.has(row.id),
      // peerUsername 우선, 없으면 표시 제목(1:1 은 상대 닉네임)으로 폴백 — 목록 행과 같다.
      avatarUri:
        row.isGroup || row.isSecretGroup ? null : resolveAvatarUri(row.peerUsername ?? row.title),
      ...(preview === undefined ? {} : { preview }),
    }),
    [localUnread, onlineIds, resolveAvatarUri],
  );

  const results = useMemo(
    () =>
      trimmed === ''
        ? null
        : buildSearchResults(trimmed, friends.data ?? NONE, conversations.list, {
            moduleReady,
            index,
          }),
    [trimmed, friends.data, conversations.list, moduleReady, index],
  );

  // 스펙: "검색 결과 검색어와 일치도 기준으로 정렬". 방 쪽 정렬은 `buildSearchResults`
  // 안에서 이미 끝났고, 친구 쪽은 친구 검색 화면과 **같은 규칙**을 그대로 쓴다.
  const friendResults = useMemo(
    () =>
      results === null ? (NONE as FriendSummary[]) : sortByMatch(results.matchedFriends, trimmed),
    [results, trimmed],
  );

  const messageResults = useMemo(() => {
    if (results === null) return NONE as ChatSearchRow[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    // 방을 못 찾으면 조용히 버린다 — 목록에서 사라진 방은 열 수도 없다.
    return results.matchedMessages.flatMap((match) => {
      const row = byId.get(match.conversationId);
      return row ? [decorate(row, match.snippet)] : [];
    });
  }, [results, rows, decorate]);

  const recent = useMemo(() => {
    // 채팅 목록과 같은 노출 규칙: 모듈이 안 붙어 있으면 비밀방(1:1 · 그룹)은 기록에서도 숨긴다.
    // 키는 지우지 않는다 — 모듈이 다시 붙으면 기록이 되돌아온다.
    const visible = filterChatRows(rows, CHATS_FILTER.all, { moduleReady });
    const byKey = new Map(visible.map((row) => [row.rowKey, row]));
    // 저장된 순서(최근 순)를 그대로 들고 간다. 못 찾은 키는 나간 방이라 조용히 빠진다.
    return recentKeys.flatMap((key) => {
      const row = byKey.get(key);
      return row ? [decorate(row)] : [];
    });
  }, [rows, recentKeys, decorate, moduleReady]);

  return {
    query,
    setQuery,
    friendResults,
    messageResults,
    recent,
    loading: conversations.loading,
    isError: conversations.isError,
    retry: () => {
      void conversations.refetch();
    },
    recordOpen,
    clearRecent,
  };
}
