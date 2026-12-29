/**
 * 메시지 리액션 zustand 스토어 · UI 구독점 · DAO 를 감싸 · React 컴포넌트가 · 개별
 * message 별로 · subscribe. 4 스레드 (일반/비밀 · 1:1/그룹) 공용.
 *
 * 부팅 순서:
 *   1. bootstrap layer 가 · sqliteMessageReactionsDaoIfEncrypted() → DAO 획득
 *   2. useMessageReactionsStore.getState().setDao(dao)
 *   3. hydrate() · DB 전체 → in-memory Map 미러
 *
 * 이후 setReaction · setRemoteReaction 은 · Map 갱신 · DB 저장 · 리렌더.
 */

import { create } from 'zustand';

import { emptyReactionMap, type ReactionEmoji, type ReactionMap } from './reactions';
import { InMemoryMessageReactionsDao, type MessageReactionsDao } from './message-reactions-db';

interface MessageReactionsState {
  /** DAO 미주입이면 · in-memory fallback · 앱은 그대로 동작. */
  dao: MessageReactionsDao;
  /** 부트 hydrate 후 · true. UI 는 그 전엔 · 빈 맵으로 · 안전 렌더. */
  ready: boolean;
  /** messageId → ReactionMap. 없는 키는 · 빈 맵으로 취급. */
  byMessageId: Map<string, ReactionMap>;
  /** 렌더 트리거용 · byMessageId 참조 자체는 · in-place 변경 · 이 카운터가 새 값이면 · re-render. */
  version: number;
  setDao(dao: MessageReactionsDao): Promise<void>;
  hydrate(): Promise<void>;
  /** 내가 누른 · 로컬 & DB 반영 · 다른 곳에서 · setRemoteReaction 과 · 동일한 코드경로. */
  setLocalReaction(
    conversationId: string,
    messageId: string,
    reactor: string,
    emoji: ReactionEmoji | null,
  ): Promise<ReactionMap>;
  /** 상대 signal 로 도착한 · reaction · 반영. 같은 코드경로. */
  setRemoteReaction(
    conversationId: string,
    messageId: string,
    reactor: string,
    emoji: ReactionEmoji | null,
  ): Promise<ReactionMap>;
  reactionsOf(messageId: string): ReactionMap;
  clearConversation(conversationId: string): Promise<void>;
  clearMessage(messageId: string): Promise<void>;
  wipeAll(): Promise<void>;
}

export const useMessageReactionsStore = create<MessageReactionsState>((set, get) => ({
  dao: new InMemoryMessageReactionsDao(),
  ready: false,
  byMessageId: new Map(),
  version: 0,

  async setDao(dao) {
    const prev = get().dao;
    if (prev !== dao) {
      try {
        await prev.close();
      } catch {
        // best-effort
      }
    }
    set({ dao, ready: false });
    await get().hydrate();
  },

  async hydrate() {
    const dao = get().dao;
    try {
      await dao.open();
    } catch {
      // in-memory 는 open no-op · Sqlite 는 · setDao 이전에 · 이미 · open 시도.
    }
    try {
      const loaded = await dao.loadAll();
      set((s) => ({ byMessageId: loaded, ready: true, version: s.version + 1 }));
    } catch (err) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[message-reactions-store] hydrate failed', err);
      }
      set({ ready: true });
    }
  },

  async setLocalReaction(conversationId, messageId, reactor, emoji) {
    return applyAndPersist(get, set, conversationId, messageId, reactor, emoji);
  },

  async setRemoteReaction(conversationId, messageId, reactor, emoji) {
    return applyAndPersist(get, set, conversationId, messageId, reactor, emoji);
  },

  reactionsOf(messageId) {
    return get().byMessageId.get(messageId) ?? emptyReactionMap();
  },

  async clearConversation(conversationId) {
    const dao = get().dao;
    try {
      await dao.deleteConversation(conversationId);
    } catch {
      // best-effort
    }
    // DAO 는 · conv 기준 · in-memory 는 · messageId 기준 · 어떤 message 가 · 이 방인지 알 수 없어
    // hydrate 로 · 재정합.
    await get().hydrate();
  },

  async clearMessage(messageId) {
    const dao = get().dao;
    try {
      await dao.deleteMessage(messageId);
    } catch {
      // best-effort
    }
    set((s) => {
      const next = new Map(s.byMessageId);
      next.delete(messageId);
      return { byMessageId: next, version: s.version + 1 };
    });
  },

  async wipeAll() {
    const dao = get().dao;
    try {
      await dao.wipeAll();
    } catch {
      // best-effort
    }
    set((s) => ({ byMessageId: new Map(), version: s.version + 1 }));
  },
}));

async function applyAndPersist(
  get: () => MessageReactionsState,
  set: (
    partial:
      | Partial<MessageReactionsState>
      | ((s: MessageReactionsState) => Partial<MessageReactionsState>),
  ) => void,
  conversationId: string,
  messageId: string,
  reactor: string,
  emoji: ReactionEmoji | null,
): Promise<ReactionMap> {
  const dao = get().dao;
  let next: ReactionMap;
  try {
    next = await dao.setReaction(conversationId, messageId, reactor, emoji);
  } catch (err) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.warn('[message-reactions-store] setReaction failed', err);
    }
    // DAO 실패해도 · in-memory 는 그대로 갱신 · UI 는 반응 · 다음 hydrate 로 · 정합.
    const cur = get().reactionsOf(messageId);
    const { applyReaction } = await import('./reactions');
    next = applyReaction(cur, reactor, emoji);
  }
  set((s) => {
    const merged = new Map(s.byMessageId);
    if (Object.keys(next).length === 0) {
      merged.delete(messageId);
    } else {
      merged.set(messageId, next);
    }
    return { byMessageId: merged, version: s.version + 1 };
  });
  return next;
}
