/**
 * NormalSignalMessageStore · Phase 1 M9 · B2 (zustand)
 *
 * 일반 채팅(1:1 · Signal Protocol · E2EE) 로컬 메시지 · React 반응 store.
 * `NormalMessageDao` 위에 · **Map/array 캐시** 를 얹어 · 화면 컴포넌트가 · 별도
 * DAO 호출 없이 · zustand selector 로 · 구독하도록 한다.
 *
 * ⚠️ Naming: 이 파일이 · `normal-message-store.ts` 가 아닌 이유
 *   기존 `normal-message-store.ts` 는 · 서버 REST 응답 (`MessageResponse`) 캐시로
 *   · pre-E2EE 파이프라인(G3 소유) 에서 · 이미 사용 중. 이 store 는 · Signal 파이프
 *   라인의 · 새 로컬 저장소로 · 완전히 · 다른 도메인. 두 파일이 · 공존한다.
 *
 * ⚠️ Deep-copy 규율
 *   `messagesByConversation` · `conversationSummaries` 은 · 컴포넌트에 넘겨진
 *   객체가 · 변형돼도 · 스토어 상태가 · 오염되지 않게 · 각 mutation 마다 · 새
 *   Map/array 참조를 만든다 (zustand shallow eq · reactivity 도 함께 · 보장).
 */

import { create, type StoreApi, type UseBoundStore } from 'zustand';

import { isOlderThanCursor, prependOlderPage, UNSENT_STATUSES } from './message-page';
import type {
  NormalConversationSummary,
  NormalMessage,
  NormalMessageDao,
  NormalMessageStatus,
} from './normal-message-db';

export type {
  NormalConversationSummary,
  NormalMessage,
  NormalMessageDao,
  NormalMessageStatus,
} from './normal-message-db';

/**
 * Store state · zustand selector · React 컴포넌트가 · 이 상태를 구독한다.
 * `dao` 는 · 초기화(bind)까지 · null · 그 이후 · 항상 · non-null.
 */
export interface NormalSignalMessageStoreState {
  dao: NormalMessageDao | null;
  messagesByConversation: Map<string, NormalMessage[]>;
  conversationSummaries: NormalConversationSummary[];
  /**
   * 쪽 단위로 읽는 store(`pageSize`)에서 DB 에 아직 안 읽은 더 오래된 메시지가 남은 방.
   * 화면은 이 값이 true 인 동안 맨 위에 스켈레톤을 그리고, 위로 올리면
   * `loadOlderConversation` 을 부른다. 쪽 단위가 아닌 store(일반 1:1)는 늘 비어 있다.
   */
  olderByConversation: Map<string, boolean>;

  /** DAO 주입 · 앱 부트스트랩 시점 · 1회 (열려있는 DAO 를 · 그대로 · 소유하지 않음). */
  bind(dao: NormalMessageDao): void;

  /**
   * DB → in-memory Map. 방 재진입 · 첫 렌더 hydrate. 쪽 단위 store 는 **지금 들고 있는
   * 만큼**(처음이면 한 쪽)만 다시 읽어 푼다 — K_author 도착 · 회수 · 수정 뒤 다시 그리는
   * 호출이 모두 이 경로라 방 전체를 매번 풀지 않는다.
   */
  loadConversation(conversationId: string): Promise<NormalMessage[]>;
  /** 위로 올렸다 — 한 쪽 더 오래된 것을 읽어 앞에 붙인다. 붙인 수. 쪽 단위가 아니면 0. */
  loadOlderConversation(conversationId: string): Promise<number>;
  /** 방 안 검색처럼 전부 있어야 하는 화면용 — 남은 쪽까지 다 읽는다. */
  loadEntireConversation(conversationId: string): Promise<NormalMessage[]>;
  /** 방을 나갔다 — 최근 한 쪽만 남기고 푼 평문을 메모리에서 내린다. 쪽 단위가 아니면 no-op. */
  releaseOlderConversation(conversationId: string): void;
  /**
   * 아직 안 읽은 옛 쪽에 남은 내 미전송(보내는 중 · 실패) 행. 방을 열 때 최근 쪽 밖의 것까지
   * 다시 보내려고 쓴다. 쪽 단위가 아니거나 다 읽었으면 빈 배열 — 이미 들고 있다.
   */
  loadOwnUnsentConversation(conversationId: string, senderId: string): Promise<NormalMessage[]>;

  /** DB → summaries array. 홈 리스트 hydrate. */
  loadAllSummaries(): Promise<NormalConversationSummary[]>;

  /** DB insert + Map append + summary refresh (증분 · 전체 loadAllSummaries 호출). */
  appendMessage(message: NormalMessage): Promise<void>;

  /** DB UPDATE + Map 안의 · 해당 message row · 교체. */
  updateMessageStatus(
    messageId: string,
    status: NormalMessageStatus,
    error?: string,
  ): Promise<void>;

  /** DB last_read_at 갱신 + summaries 재계산 (unread_count 반영). */
  markConversationRead(conversationId: string): Promise<void>;
  /** 내 PC 에서 읽은 곳까지 읽음으로(되돌리지 않음) + summaries 재계산. 그 방의 남은 안 읽음 수, 못 하면 null. */
  advanceConversationRead(conversationId: string, upTo: number): Promise<number | null>;

  /** DB DELETE + Map · summaries 제거. */
  deleteConversation(conversationId: string): Promise<void>;

  /**
   * 단일 메시지 삭제 · 나에게만 삭제 (delete-self) · 상대 peer 의 · `delete` 시그널
   * 수신 · 두 경로 · 공용. DB DELETE + Map 안의 · 해당 방 배열에서 · row 제거 +
   * summaries 재계산. 존재하지 않는 messageId 는 · idempotent · no-op.
   */
  deleteMessage(conversationId: string, messageId: string): Promise<void>;

  /**
   * 일반 1:1 메시지 수정 — 작성자가 같은 글 메시지만 본문을 바꾼다(DAO 가 SQL 에서 강제).
   * 보낸 쪽(내 수정)과 받은 쪽(상대의 `\x1EEDIT\x1E` 봉투) 공용. 바뀌었으면 true —
   * 없는 id · 남의 메시지 · 미디어 · 수정을 모르는 DAO(비밀 1:1)는 false.
   */
  editMessageText(messageId: string, senderId: string, text: string): Promise<boolean>;

  /**
   * '모듈 없으면 가리기' 를 작성자가 켜거나 껐을 때(2026-11-03) 그 방 · 그 작성자의 저장된 줄을 다시 쓴다.
   * `rewrite` 가 새 본문을 주면 바꾸고 null 이면 둔다. 바꾼 줄 수를 돌려준다. 다시 쓰기를 모르는 DAO 면 0.
   */
  rewriteAuthorRows(
    conversationId: string,
    authorId: string,
    rewrite: (row: NormalMessage) => string | null,
  ): Promise<number>;

  /**
   * K_author 로 · 재봉인된 · 새 ciphertext + nonce 로 · 기존 row 교체 · secret DAO
   * (`SecretSignalMessageDao`) 전용. 정상 채팅 DAO (`NormalMessageDao`) 는 이
   * 메서드가 · 없으므로 · 조용히 · skip · 안전 fallback. 성공 시 · 방을 · reload
   * 해서 · 새 ciphertext 를 · UI · rerender.
   */
  updateMessageBody(
    conversationId: string,
    messageId: string,
    newCiphertext: Uint8Array,
    newNonce: Uint8Array,
  ): Promise<void>;

  /** 로그아웃 wipe — DB 전체 · Map · summaries 클리어. */
  deleteAllForLogout(): Promise<void>;
}

/** 시각 소스 · 테스트 결정성 · `bind` 시 · override 가능. */
export interface CreateNormalSignalMessageStoreDeps {
  now: () => number;
  /**
   * 방을 쪽 단위로 읽는다 — 최근 `pageSize` 통만 풀고, 더 오래된 것은 화면이 위로 올릴 때
   * 읽는다(`message-page`). 비밀 1:1 만 쓴다. 없으면 예전처럼 방 전체를 읽는다.
   */
  pageSize?: number;
}

const defaultDeps: CreateNormalSignalMessageStoreDeps = {
  now: () => Date.now(),
};

/** 수신 저장이 저장소가 열리기를 기다리는 최대 시간 (`awaitDao`). */
const DAO_BIND_WAIT_MS = 15_000;

/**
 * 새 zustand store 인스턴스 팩토리. 앱 전역 singleton 은 · `normal-signal-message-
 * store-instance.ts` 가 · 이 함수를 · 1회 · 호출해서 · 노출한다. 테스트는 · 새
 * 인스턴스를 · 매번 · 만들어서 · 격리한다.
 */
export function createNormalSignalMessageStore(
  deps: Partial<CreateNormalSignalMessageStoreDeps> = {},
): UseBoundStore<StoreApi<NormalSignalMessageStoreState>> {
  const { now, pageSize } = { ...defaultDeps, ...deps };

  return create<NormalSignalMessageStoreState>()((set, get, api) => {
    // 방마다 읽기를 한 줄로 세운다 — 다시 읽기와 위로 올리기가 겹치면 늦게 끝난 쪽이 먼저
    // 끝난 쪽의 결과를 덮어, 방금 붙인 쪽이 사라진다.
    const loadLanes = new Map<string, Promise<void>>();
    function inLoadLane<T>(conversationId: string, task: () => Promise<T>): Promise<T> {
      const result = (loadLanes.get(conversationId) ?? Promise.resolve()).then(task, task);
      const tail = result.then(
        () => undefined,
        () => undefined,
      );
      loadLanes.set(conversationId, tail);
      void tail.then(() => {
        if (loadLanes.get(conversationId) === tail) loadLanes.delete(conversationId);
      });
      return result;
    }

    /** 방 배열을 갈아끼운다. `hasOlder` 가 null 이면 "더 오래된 것이 남았나" 는 그대로 둔다. */
    function setConversationRows(
      conversationId: string,
      rows: NormalMessage[],
      hasOlder: boolean | null,
    ): void {
      const nextMap = new Map(get().messagesByConversation);
      nextMap.set(conversationId, rows);
      const olderNow = get().olderByConversation.get(conversationId) === true;
      if (hasOlder === null || hasOlder === olderNow) {
        set({ messagesByConversation: nextMap });
        return;
      }
      const nextOlder = new Map(get().olderByConversation);
      if (hasOlder) nextOlder.set(conversationId, true);
      else nextOlder.delete(conversationId);
      set({ messagesByConversation: nextMap, olderByConversation: nextOlder });
    }

    function requireDao(): NormalMessageDao {
      const dao = get().dao;
      if (dao === null) {
        throw new Error('NormalSignalMessageStore: not bound — call bind(dao) first');
      }
      return dao;
    }

    /**
     * 수신 저장 전용 — 저장소가 아직 안 열렸으면 잠깐 기다린다 (2026-10-20).
     *
     * 앱을 켜는 순간 서버가 꺼져 있던 동안 쌓인 메시지를 한꺼번에 보낸다. 그때 저장소
     * (SQLCipher)가 아직 여는 중이면 예전엔 바로 실패했고, 그 메시지는 서버가 다시 보내도
     * 못 여는 상태가 되기 쉬웠다 — "앱을 꺼 둔 사이 온 메시지가 사라진다". 수신 경로는
     * 저장이 끝나야 ACK 하므로 여기서 기다리는 것이 맞다.
     */
    async function awaitDao(): Promise<NormalMessageDao> {
      const ready = get().dao;
      if (ready !== null) return ready;
      return new Promise<NormalMessageDao>((resolve, reject) => {
        const timer = setTimeout(() => {
          unsubscribe();
          reject(new Error('NormalSignalMessageStore: not bound — call bind(dao) first (waited)'));
        }, DAO_BIND_WAIT_MS);
        const unsubscribe = api.subscribe((state) => {
          if (state.dao === null) return;
          clearTimeout(timer);
          unsubscribe();
          resolve(state.dao);
        });
      });
    }

    /**
     * summaries 를 · DB 로부터 · 완전 재계산 · 상태로 세팅. mutate 성 · public API
     * (appendMessage · markConversationRead · deleteConversation) 이 · 매번 호출.
     * 방 개수가 · O(수백) 규모라 · 매번 재계산이 · 실전 성능에 · 문제 없다 (SQLite
     * · in-memory 셋 · 100μs 급). 증분 계산은 · 성능 프로파일 상 · 필요 시 · 도입.
     */
    async function refreshSummaries(): Promise<NormalConversationSummary[]> {
      const dao = requireDao();
      const summaries = await dao.loadAllConversationSummaries();
      set({ conversationSummaries: summaries.map((s) => ({ ...s })) });
      return summaries;
    }

    return {
      dao: null,
      messagesByConversation: new Map<string, NormalMessage[]>(),
      conversationSummaries: [],
      olderByConversation: new Map<string, boolean>(),

      bind(dao) {
        set({ dao });
      },

      async loadConversation(conversationId) {
        const dao = requireDao();
        let stored: NormalMessage[];
        if (pageSize === undefined) {
          const messages = await dao.loadByConversation(conversationId);
          // deep-copy · store 소유본과 · 반환본을 · 분리.
          stored = messages.map((m) => ({ ...m }));
          const nextMap = new Map(get().messagesByConversation);
          nextMap.set(conversationId, stored);
          set({ messagesByConversation: nextMap });
        } else {
          stored = await inLoadLane(conversationId, async () => {
            const limit = Math.max(
              pageSize,
              get().messagesByConversation.get(conversationId)?.length ?? 0,
            );
            const messages = await dao.loadByConversation(conversationId, limit);
            const rows = messages.map((m) => ({ ...m }));
            setConversationRows(conversationId, rows, messages.length >= limit);
            return rows;
          });
        }
        // ⚠️ conversationSummaries 도 · 갱신. K_author 복구 후 · flushPending →
        // loadConversation 경로 (normal-message-subscription.ts) 에서 · rows 는
        // 채워지지만 · 채팅홈 (useLocalNormalConversations / useLocalSecretConversations)
        // 이 · summaries 를 · subscribe 하므로 · 이 refresh 없이는 · 새 방이 · 홈에
        // 자동 표시되지 않는다 (2026-08-03 재현 · B 첫 응답 · A 홈에 방 미노출).
        await refreshSummaries();
        return stored.map((m) => ({ ...m }));
      },

      async loadOlderConversation(conversationId) {
        if (pageSize === undefined) return 0;
        const dao = requireDao();
        return inLoadLane(conversationId, async () => {
          const held = get().messagesByConversation.get(conversationId);
          if (held === undefined || get().olderByConversation.get(conversationId) !== true) {
            return 0;
          }
          const oldest = held[0];
          if (oldest === undefined) {
            setConversationRows(conversationId, held, false);
            return 0;
          }
          const older =
            typeof dao.loadByConversationBefore === 'function'
              ? await dao.loadByConversationBefore(conversationId, oldest, pageSize)
              : (await dao.loadByConversation(conversationId, held.length + pageSize)).filter((m) =>
                  isOlderThanCursor(m, oldest),
                );
          const latest = get().messagesByConversation.get(conversationId) ?? held;
          const merged = prependOlderPage(
            latest,
            older.map((m) => ({ ...m })),
          );
          setConversationRows(conversationId, merged, older.length >= pageSize);
          return merged.length - latest.length;
        });
      },

      async loadEntireConversation(conversationId) {
        if (pageSize === undefined) return get().loadConversation(conversationId);
        const dao = requireDao();
        return inLoadLane(conversationId, async () => {
          const messages = await dao.loadByConversation(conversationId);
          const rows = messages.map((m) => ({ ...m }));
          setConversationRows(conversationId, rows, false);
          return rows.map((m) => ({ ...m }));
        });
      },

      async loadOwnUnsentConversation(conversationId, senderId) {
        if (pageSize === undefined || get().olderByConversation.get(conversationId) !== true) {
          return [];
        }
        const dao = requireDao();
        const rows =
          typeof dao.loadOwnUnsentByConversation === 'function'
            ? await dao.loadOwnUnsentByConversation(conversationId, senderId)
            : (await dao.loadByConversation(conversationId)).filter(
                (m) => m.senderId === senderId && UNSENT_STATUSES.includes(m.status),
              );
        return rows.map((m) => ({ ...m }));
      },

      releaseOlderConversation(conversationId) {
        if (pageSize === undefined) return;
        const held = get().messagesByConversation.get(conversationId);
        if (held === undefined || held.length <= pageSize) return;
        setConversationRows(conversationId, held.slice(held.length - pageSize), true);
      },

      async loadAllSummaries() {
        return refreshSummaries();
      },

      async appendMessage(message) {
        const dao = await awaitDao();
        await dao.insertMessage(message);
        // Map: 해당 방이 · 이미 hydrated 상태였다면 · 즉시 · append (재로드 없이).
        //      아니라면 · 아무것도 안 함 (다음 loadConversation 에서 · DB 로부터 hydrate).
        const currentMap = get().messagesByConversation;
        const existing = currentMap.get(message.conversationId);
        const oldestHeld = existing?.[0];
        const beyondWindow =
          pageSize !== undefined &&
          oldestHeld !== undefined &&
          get().olderByConversation.get(message.conversationId) === true &&
          isOlderThanCursor(message, oldestHeld) &&
          !existing!.some((m) => m.messageId === message.messageId);
        // 쪽 단위 store 에서 아직 안 읽은 오래된 구간의 메시지(다시 보낸 것 · 늦게 온 것)는 DB 에만
        // 둔다 — 화면 배열에 끼우면 읽은 구간 위에 혼자 떠 있게 된다. 위로 올리면 그 쪽과 함께 읽힌다.
        if (existing !== undefined && !beyondWindow) {
          // 같은 messageId 가 이미 있으면 · 교체 (echo/re-send 케이스), 아니면 · append.
          const at = existing.findIndex((m) => m.messageId === message.messageId);
          const nextArr =
            at >= 0
              ? existing.map((m, i) => (i === at ? { ...message } : m))
              : [...existing, { ...message }];
          // timestamp 정렬 유지 · echo 가 · 뒤늦게 와도 · 화면상 순서 안 깨지게.
          nextArr.sort((a, b) => {
            if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
            return a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0;
          });
          const nextMap = new Map(currentMap);
          nextMap.set(message.conversationId, nextArr);
          set({ messagesByConversation: nextMap });
        }
        await refreshSummaries();
      },

      async updateMessageStatus(messageId, status, error) {
        const dao = requireDao();
        await dao.updateStatus(messageId, status, error);
        // Map 안의 · 해당 방 배열에서 · 대상 row 를 · 새 참조로 · 교체.
        const currentMap = get().messagesByConversation;
        let nextMap: Map<string, NormalMessage[]> | null = null;
        for (const [conversationId, arr] of currentMap.entries()) {
          const at = arr.findIndex((m) => m.messageId === messageId);
          if (at < 0) continue;
          const next: NormalMessage = { ...arr[at], status };
          if (error !== undefined) next.errorMessage = error;
          else delete next.errorMessage;
          const nextArr = arr.map((m, i) => (i === at ? next : m));
          nextMap ??= new Map(currentMap);
          nextMap.set(conversationId, nextArr);
        }
        if (nextMap !== null) set({ messagesByConversation: nextMap });
      },

      async markConversationRead(conversationId) {
        const dao = requireDao();
        await dao.markConversationRead(conversationId, now());
        await refreshSummaries();
      },

      async advanceConversationRead(conversationId, upTo) {
        const dao = requireDao();
        if (dao.advanceConversationRead === undefined) return null;
        await dao.advanceConversationRead(conversationId, upTo);
        const summaries = await refreshSummaries();
        return summaries.find((s) => s.conversationId === conversationId)?.unreadCount ?? 0;
      },

      async deleteConversation(conversationId) {
        const dao = requireDao();
        await dao.deleteConversation(conversationId);
        const nextMap = new Map(get().messagesByConversation);
        nextMap.delete(conversationId);
        const nextOlder = new Map(get().olderByConversation);
        nextOlder.delete(conversationId);
        set({ messagesByConversation: nextMap, olderByConversation: nextOlder });
        await refreshSummaries();
      },

      async deleteMessage(conversationId, messageId) {
        const dao = requireDao();
        await dao.deleteMessage(messageId);
        // Map: 해당 방이 · hydrated 상태였다면 · 즉시 · 배열에서 · row 제거. 아니라면 ·
        // 다음 loadConversation 이 · DB 로부터 · 자동으로 · 반영.
        //
        // ⚠️ 넘어온 conversationId 를 **그대로 믿지 않는다**. 이 store 의 키는 일반
        // 1:1 에서 상대 user_id 인데(use-normal-conversation 의 storageKey), 호출부는
        // 방 id(`r_...`)를 들고 있는 경우가 많다 — 사라지는 메시지가 정확히 그랬다:
        // DB row 는 지워지는데 화면 배열은 다른 키에 있어 그대로 남아, 방을 나갔다
        // 들어와야 사라졌다(2026-07-28 에뮬 실측). 주어진 키를 먼저 보고, 없으면 전체
        // 버킷에서 그 messageId 를 찾아 지운다.
        const currentMap = get().messagesByConversation;
        const keys =
          currentMap.get(conversationId) !== undefined
            ? [conversationId]
            : [...currentMap.keys()].filter((key) =>
                (currentMap.get(key) ?? []).some((m) => m.messageId === messageId),
              );
        let nextMap: typeof currentMap | null = null;
        for (const key of keys) {
          const existing = currentMap.get(key);
          if (existing === undefined) continue;
          const nextArr = existing.filter((m) => m.messageId !== messageId);
          if (nextArr.length === existing.length) continue;
          nextMap ??= new Map(currentMap);
          nextMap.set(key, nextArr);
        }
        if (nextMap !== null) set({ messagesByConversation: nextMap });
        await refreshSummaries();
      },

      async rewriteAuthorRows(conversationId, authorId, rewrite) {
        // 앱을 막 켰을 때 쌓인 신호가 저장소보다 먼저 올 수 있다 — 수신 저장처럼 기다린다.
        const dao = await awaitDao();
        if (typeof dao.rewriteBodyText !== 'function') return 0;
        const rows = await dao.loadByConversation(conversationId);
        const changed = new Map<string, string>();
        for (const row of rows) {
          if (row.senderId !== authorId) continue;
          const next = rewrite(row);
          if (next === null || next === row.bodyText) continue;
          if (await dao.rewriteBodyText(row.messageId, authorId, next))
            changed.set(row.messageId, next);
        }
        if (changed.size === 0) return 0;
        const currentMap = get().messagesByConversation;
        const arr = currentMap.get(conversationId);
        if (arr !== undefined) {
          const nextMap = new Map(currentMap);
          nextMap.set(
            conversationId,
            arr.map((m) => {
              const body = changed.get(m.messageId);
              return body === undefined ? m : { ...m, bodyText: body };
            }),
          );
          set({ messagesByConversation: nextMap });
        }
        await refreshSummaries();
        return changed.size;
      },

      async editMessageText(messageId, senderId, text) {
        const dao = requireDao();
        if (typeof dao.updateBodyText !== 'function') return false;
        const changed = await dao.updateBodyText(messageId, senderId, text);
        if (!changed) return false;
        // 화면 Map — 방 키를 모르므로(1:1 은 상대 user_id 축) 전체 버킷에서 그 id 를 찾는다.
        const currentMap = get().messagesByConversation;
        let nextMap: Map<string, NormalMessage[]> | null = null;
        for (const [key, arr] of currentMap.entries()) {
          const at = arr.findIndex((m) => m.messageId === messageId);
          if (at < 0) continue;
          nextMap ??= new Map(currentMap);
          nextMap.set(
            key,
            arr.map((m, i) => (i === at ? { ...m, bodyText: text } : m)),
          );
        }
        if (nextMap !== null) set({ messagesByConversation: nextMap });
        await refreshSummaries();
        return true;
      },

      async updateMessageBody(conversationId, messageId, newCiphertext, newNonce) {
        const dao = requireDao();
        // secret DAO 만 · 이 · 메서드 지원 (K_author 재봉인 컨텍스트). 정상 DAO 는
        // · 조용히 · skip · 안전 · fallback (예: 실수로 · normal store 에 · edit 시그
        // 널이 · 도달해도 · crash 없이 · no-op).
        const anyDao = dao as Partial<{
          updateMessageBody: (id: string, ct: Uint8Array, n: Uint8Array) => Promise<void>;
        }>;
        if (typeof anyDao.updateMessageBody !== 'function') return;
        await anyDao.updateMessageBody(messageId, newCiphertext, newNonce);
        // 재봉인된 body 는 · lookup K_author 로 · load 시점에만 · 복호 · 여기서
        // · loadConversation 을 · 명시 호출 · Map · 재-hydrate · UI · rerender.
        // 성능: 방 단위 · load 는 · SQLite 인덱스 hit 로 · O(수백μs).
        if (pageSize !== undefined) {
          // 쪽 단위 — 들고 있는 만큼만 다시 푼다(요약 갱신도 그 안에서 한다).
          await get().loadConversation(conversationId);
          return;
        }
        const dao2 = requireDao();
        const messages = await dao2.loadByConversation(conversationId);
        const stored = messages.map((m) => ({ ...m }));
        const nextMap = new Map(get().messagesByConversation);
        nextMap.set(conversationId, stored);
        set({ messagesByConversation: nextMap });
        await refreshSummaries();
      },

      async deleteAllForLogout() {
        const dao = requireDao();
        await dao.wipeAll();
        set({
          messagesByConversation: new Map<string, NormalMessage[]>(),
          conversationSummaries: [],
          olderByConversation: new Map<string, boolean>(),
        });
      },
    };
  });
}
