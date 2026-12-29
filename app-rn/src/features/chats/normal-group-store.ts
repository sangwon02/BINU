/**
 * NormalGroupStore · Phase 1 M9 · B3 (zustand)
 *
 * 일반 그룹 채팅 (Sender Keys · E2EE) 로컬 메시지 · React 반응 store.
 * `NormalGroupMessageDao` 위에 · Map/array 캐시를 얹어 · 화면 컴포넌트가 · 별도
 * DAO 호출 없이 · zustand selector 로 · 구독하도록 한다.
 *
 * B2 (`normal-signal-message-store.ts`) 의 · 1:1 패턴 · deep-copy 규율 · 새 Map
 * 참조 emit · 모두 · 동일하게 · 따른다.
 */

import { create, type StoreApi, type UseBoundStore } from 'zustand';

import { isOlderThanCursor, prependOlderPage, UNSENT_STATUSES } from './message-page';
import type {
  NormalGroupMessage,
  NormalGroupMessageDao,
  NormalGroupMessageStatus,
  NormalGroupMetaInput,
  NormalGroupSummary,
} from './normal-group-message-db';

export type {
  NormalGroupMessage,
  NormalGroupMessageDao,
  NormalGroupMessageStatus,
  NormalGroupMetaInput,
  NormalGroupSummary,
} from './normal-group-message-db';

export interface NormalGroupStoreState {
  dao: NormalGroupMessageDao | null;
  messagesByGroup: Map<string, NormalGroupMessage[]>;
  groupSummaries: NormalGroupSummary[];
  /**
   * SKDM · install · 이벤트 · 카운터 · groupId · 축. `use-normal-group.ts` 의 ·
   * bootstrap effect 가 · 이 값을 · deps 로 · 구독해 · WS · SKDM 수신 · 시점에
   * · 자기 · own chain · 초기화 로직을 · 즉시 · 재실행한다. sessionStore · 참조는
   * · 변하지 않으므로 · 이 · 카운터가 · 유일한 · React 반응 · 신호.
   *
   * 값은 · 단순 · 증가 · 정수 · 정확한 · 수치 · 의미는 · 없고 · "무엇인가 · 새로
   * · 설치되었다" 만 · 의미. UI 는 · 이 값을 · 렌더에 · 쓰지 않는다.
   */
  senderKeyInstalledBumps: Map<string, number>;
  /**
   * 쪽 단위로 읽는 store(`pageSize`)에서 DB 에 아직 안 읽은 더 오래된 메시지가 남은 방.
   * 화면은 이 값이 true 인 동안 맨 위에 스켈레톤을 그리고, 위로 올리면 `loadOlderGroup` 을
   * 부른다. 쪽 단위가 아닌 store(일반 단톡)는 늘 비어 있다.
   */
  olderByGroup: Map<string, boolean>;

  bind(dao: NormalGroupMessageDao): void;

  /**
   * 방을 (다시) 읽는다. 쪽 단위 store 는 **지금 들고 있는 만큼**(처음이면 한 쪽)만 다시 읽어
   * 푼다 — K_author 도착 · 회수 · 수정 뒤 다시 그리는 호출이 모두 이 경로라, 방 전체를 매번
   * 풀지 않는다. 쪽 단위가 아니면 예전처럼 방 전체.
   */
  loadGroup(groupId: string): Promise<NormalGroupMessage[]>;
  /** 위로 올렸다 — 한 쪽 더 오래된 것을 읽어 앞에 붙인다. 붙인 수. 쪽 단위가 아니면 0. */
  loadOlderGroup(groupId: string): Promise<number>;
  /** 방 안 검색처럼 전부 있어야 하는 화면용 — 남은 쪽까지 다 읽는다. */
  loadEntireGroup(groupId: string): Promise<NormalGroupMessage[]>;
  /** 방을 나갔다 — 최근 한 쪽만 남기고 푼 평문을 메모리에서 내린다. 쪽 단위가 아니면 no-op. */
  releaseOlderGroup(groupId: string): void;
  /**
   * 아직 안 읽은 옛 쪽에 남은 내 미전송(보내는 중 · 실패) 행. 방을 열 때 최근 쪽 밖의 것까지
   * 다시 보내려고 쓴다. 쪽 단위가 아니거나 다 읽었으면 빈 배열 — 이미 들고 있다.
   */
  loadOwnUnsentGroup(groupId: string, senderId: string): Promise<NormalGroupMessage[]>;
  loadAllSummaries(): Promise<NormalGroupSummary[]>;

  appendMessage(message: NormalGroupMessage): Promise<void>;
  updateMessageStatus(
    messageId: string,
    status: NormalGroupMessageStatus,
    error?: string,
  ): Promise<void>;

  upsertGroupMeta(input: NormalGroupMetaInput): Promise<void>;
  markGroupRead(groupId: string): Promise<void>;

  /**
   * WS `processSenderKeyDist` · install · 완료 시 · 구독 층에서 · 호출. bump
   * 카운터 · +1 · Map 참조 · 새로 · 생성 · React · 반응. 로컬 · 저장 없음 (state
   * · 자체는 · sessionStore SQL 이 · 정본).
   */
  markSenderKeyInstalled(groupId: string): void;

  /**
   * 화면 메모리에서만 방의 복호화된 메시지를 제거한다. 암호화 DB 행은 유지한다.
   * 비밀 모듈 분리 또는 방 잠금 시 평문 참조를 남기지 않기 위한 동작이다.
   */
  lockGroup(groupId: string): void;

  /**
   * 메시지 1건 삭제 — 롱프레스 [삭제] · 타이머(3초펑) 공용.
   *
   * 그룹에는 이 경로가 없어서 사라지는 메시지가 무효였다 (신호만 나가고 지워지는
   * 행이 없음 · 2026-08-06 조사). DAO 와 화면 Map 을 함께 갱신해야 UI 가 즉시
   * 반응한다 — DAO 만 지우면 다음 loadGroup 까지 화면에 남는다.
   *
   * ⚠️ `groupId` 는 장식이 아니다 — DAO SQL 까지 방 범위를 함께 강제한다. 원격
   * `disappear` 시그널이 타는 경로라(작성자·방 소속 검증이 없다), 방 범위 없이
   * messageId 만으로 지우면 다른 그룹의 message_id 를 실어 보내 남의 방 말풍선을
   * 지울 수 있었다.
   */
  deleteMessage(groupId: string, messageId: string): Promise<void>;

  /**
   * 일반 단톡 메시지 수정 — 같은 방 · 같은 작성자의 글 메시지만 본문을 바꾼다(DAO 가 SQL 에서
   * 강제). 보낸 쪽 · 받은 쪽(`\x1EEDIT\x1E` 봉투) 공용. 바뀌었으면 true.
   */
  editMessageText(
    groupId: string,
    messageId: string,
    senderId: string,
    text: string,
  ): Promise<boolean>;

  /**
   * '모듈 없으면 가리기' 를 작성자가 켜거나 껐을 때(2026-11-03) 그 방 · 그 작성자의 저장된 줄을 다시 쓴다.
   * `rewrite` 가 새 본문을 주면 바꾸고 null 이면 둔다. 바꾼 줄 수를 돌려준다. 다시 쓰기를 모르는 DAO 면 0.
   */
  rewriteAuthorRows(
    groupId: string,
    authorId: string,
    rewrite: (row: NormalGroupMessage) => string | null,
  ): Promise<number>;

  /**
   * 봉인 body 교체 — 비밀 그룹 '수정'. 일반 그룹 DAO 에는 이 메서드가 없다
   * (Signal 세션 재봉인이 필요해 일반 채팅은 수정을 지원하지 않는다) — 그래서
   * DAO 가 못 하면 **조용히 넘어가지 않고** 명시적으로 throw 한다. 없는 기능을
   * no-op 으로 삼키면 사용자에겐 "저장했는데 안 바뀜" 으로만 보인다.
   */
  updateMessageBody(
    groupId: string,
    messageId: string,
    ciphertext: Uint8Array,
    nonce: Uint8Array,
  ): Promise<void>;

  deleteGroup(groupId: string): Promise<void>;
  deleteAllForLogout(): Promise<void>;
}

export interface CreateNormalGroupStoreDeps {
  now: () => number;
  /**
   * 방을 쪽 단위로 읽는다 — 최근 `pageSize` 통만 풀고, 더 오래된 것은 화면이 위로 올릴 때
   * 읽는다(`message-page`). 비밀 단톡만 쓴다. 없으면 예전처럼 방 전체를 읽는다.
   */
  pageSize?: number;
}

const defaultDeps: CreateNormalGroupStoreDeps = {
  now: () => Date.now(),
};

/** 수신 저장이 저장소가 열리기를 기다리는 최대 시간 (`awaitDao`). */
const DAO_BIND_WAIT_MS = 15_000;

/** 새 zustand store 인스턴스 팩토리. */
export function createNormalGroupStore(
  deps: Partial<CreateNormalGroupStoreDeps> = {},
): UseBoundStore<StoreApi<NormalGroupStoreState>> {
  const { now, pageSize } = { ...defaultDeps, ...deps };

  return create<NormalGroupStoreState>()((set, get, api) => {
    // 방마다 읽기를 한 줄로 세운다 — 다시 읽기(loadGroup)와 위로 올리기(loadOlderGroup)가
    // 겹치면 늦게 끝난 쪽이 먼저 끝난 쪽의 결과를 덮어, 방금 붙인 쪽이 사라진다.
    const loadLanes = new Map<string, Promise<void>>();
    function inLoadLane<T>(groupId: string, task: () => Promise<T>): Promise<T> {
      const result = (loadLanes.get(groupId) ?? Promise.resolve()).then(task, task);
      const tail = result.then(
        () => undefined,
        () => undefined,
      );
      loadLanes.set(groupId, tail);
      void tail.then(() => {
        if (loadLanes.get(groupId) === tail) loadLanes.delete(groupId);
      });
      return result;
    }

    /** 방 배열을 갈아끼운다. `hasOlder` 가 null 이면 "더 오래된 것이 남았나" 는 그대로 둔다. */
    function setGroupRows(
      groupId: string,
      rows: NormalGroupMessage[],
      hasOlder: boolean | null,
    ): void {
      const nextMap = new Map(get().messagesByGroup);
      nextMap.set(groupId, rows);
      const olderNow = get().olderByGroup.get(groupId) === true;
      if (hasOlder === null || hasOlder === olderNow) {
        set({ messagesByGroup: nextMap });
        return;
      }
      const nextOlder = new Map(get().olderByGroup);
      if (hasOlder) nextOlder.set(groupId, true);
      else nextOlder.delete(groupId);
      set({ messagesByGroup: nextMap, olderByGroup: nextOlder });
    }

    function requireDao(): NormalGroupMessageDao {
      const dao = get().dao;
      if (dao === null) {
        throw new Error('NormalGroupStore: not bound — call bind(dao) first');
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
    async function awaitDao(): Promise<NormalGroupMessageDao> {
      const ready = get().dao;
      if (ready !== null) return ready;
      return new Promise<NormalGroupMessageDao>((resolve, reject) => {
        const timer = setTimeout(() => {
          unsubscribe();
          reject(new Error('NormalGroupStore: not bound — call bind(dao) first (waited)'));
        }, DAO_BIND_WAIT_MS);
        const unsubscribe = api.subscribe((state) => {
          if (state.dao === null) return;
          clearTimeout(timer);
          unsubscribe();
          resolve(state.dao);
        });
      });
    }

    async function refreshSummaries(): Promise<NormalGroupSummary[]> {
      const dao = requireDao();
      const summaries = await dao.loadAllGroupSummaries();
      set({ groupSummaries: summaries.map((s) => ({ ...s, memberIds: [...s.memberIds] })) });
      return summaries;
    }

    return {
      dao: null,
      messagesByGroup: new Map<string, NormalGroupMessage[]>(),
      groupSummaries: [],
      senderKeyInstalledBumps: new Map<string, number>(),
      olderByGroup: new Map<string, boolean>(),

      bind(dao) {
        set({ dao });
      },

      async loadGroup(groupId) {
        const dao = requireDao();
        if (pageSize === undefined) {
          const messages = await dao.loadByGroup(groupId);
          const stored = messages.map((m) => ({ ...m }));
          const nextMap = new Map(get().messagesByGroup);
          nextMap.set(groupId, stored);
          set({ messagesByGroup: nextMap });
          return stored.map((m) => ({ ...m }));
        }
        return inLoadLane(groupId, async () => {
          const limit = Math.max(pageSize, get().messagesByGroup.get(groupId)?.length ?? 0);
          const messages = await dao.loadByGroup(groupId, limit);
          const stored = messages.map((m) => ({ ...m }));
          setGroupRows(groupId, stored, messages.length >= limit);
          return stored.map((m) => ({ ...m }));
        });
      },

      async loadOlderGroup(groupId) {
        if (pageSize === undefined) return 0;
        const dao = requireDao();
        return inLoadLane(groupId, async () => {
          const held = get().messagesByGroup.get(groupId);
          if (held === undefined || get().olderByGroup.get(groupId) !== true) return 0;
          const oldest = held[0];
          if (oldest === undefined) {
            setGroupRows(groupId, held, false);
            return 0;
          }
          const older =
            typeof dao.loadByGroupBefore === 'function'
              ? await dao.loadByGroupBefore(groupId, oldest, pageSize)
              : (await dao.loadByGroup(groupId, held.length + pageSize)).filter((m) =>
                  isOlderThanCursor(m, oldest),
                );
          const latest = get().messagesByGroup.get(groupId) ?? held;
          const merged = prependOlderPage(
            latest,
            older.map((m) => ({ ...m })),
          );
          setGroupRows(groupId, merged, older.length >= pageSize);
          return merged.length - latest.length;
        });
      },

      async loadEntireGroup(groupId) {
        if (pageSize === undefined) return get().loadGroup(groupId);
        const dao = requireDao();
        return inLoadLane(groupId, async () => {
          const messages = await dao.loadByGroup(groupId);
          const stored = messages.map((m) => ({ ...m }));
          setGroupRows(groupId, stored, false);
          return stored.map((m) => ({ ...m }));
        });
      },

      async loadOwnUnsentGroup(groupId, senderId) {
        if (pageSize === undefined || get().olderByGroup.get(groupId) !== true) return [];
        const dao = requireDao();
        const rows =
          typeof dao.loadOwnUnsentByGroup === 'function'
            ? await dao.loadOwnUnsentByGroup(groupId, senderId)
            : (await dao.loadByGroup(groupId)).filter(
                (m) => m.senderId === senderId && UNSENT_STATUSES.includes(m.status),
              );
        return rows.map((m) => ({ ...m }));
      },

      releaseOlderGroup(groupId) {
        if (pageSize === undefined) return;
        const held = get().messagesByGroup.get(groupId);
        if (held === undefined || held.length <= pageSize) return;
        setGroupRows(groupId, held.slice(held.length - pageSize), true);
      },

      async loadAllSummaries() {
        return refreshSummaries();
      },

      async appendMessage(message) {
        const dao = await awaitDao();
        await dao.insertMessage(message);
        const currentMap = get().messagesByGroup;
        const existing = currentMap.get(message.groupId);
        const oldestHeld = existing?.[0];
        const beyondWindow =
          pageSize !== undefined &&
          oldestHeld !== undefined &&
          get().olderByGroup.get(message.groupId) === true &&
          isOlderThanCursor(message, oldestHeld) &&
          !existing!.some((m) => m.messageId === message.messageId);
        // 쪽 단위 store 에서 아직 안 읽은 오래된 구간의 메시지(다시 보낸 것 · 늦게 온 것)는 DB 에만
        // 둔다 — 화면 배열에 끼우면 읽은 구간 위에 혼자 떠 있게 된다. 위로 올리면 그 쪽과 함께 읽힌다.
        if (existing !== undefined && !beyondWindow) {
          const at = existing.findIndex((m) => m.messageId === message.messageId);
          const nextArr =
            at >= 0
              ? existing.map((m, i) => (i === at ? { ...message } : m))
              : [...existing, { ...message }];
          nextArr.sort((a, b) => {
            if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
            return a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0;
          });
          const nextMap = new Map(currentMap);
          nextMap.set(message.groupId, nextArr);
          set({ messagesByGroup: nextMap });
        }
        await refreshSummaries();
      },

      async updateMessageStatus(messageId, status, error) {
        const dao = requireDao();
        await dao.updateStatus(messageId, status, error);
        const currentMap = get().messagesByGroup;
        let nextMap: Map<string, NormalGroupMessage[]> | null = null;
        for (const [groupId, arr] of currentMap.entries()) {
          const at = arr.findIndex((m) => m.messageId === messageId);
          if (at < 0) continue;
          const existing = arr[at]!;
          const next: NormalGroupMessage = { ...existing, status };
          if (error !== undefined) next.errorMessage = error;
          else delete next.errorMessage;
          const nextArr = arr.map((m, i) => (i === at ? next : m));
          nextMap ??= new Map(currentMap);
          nextMap.set(groupId, nextArr);
        }
        if (nextMap !== null) set({ messagesByGroup: nextMap });
      },

      async upsertGroupMeta(input) {
        const dao = requireDao();
        await dao.upsertGroupMeta(input);
        await refreshSummaries();
      },

      async markGroupRead(groupId) {
        const dao = requireDao();
        await dao.markGroupRead(groupId, now());
        await refreshSummaries();
      },

      markSenderKeyInstalled(groupId) {
        const current = get().senderKeyInstalledBumps;
        const next = new Map(current);
        next.set(groupId, (current.get(groupId) ?? 0) + 1);
        set({ senderKeyInstalledBumps: next });
      },

      lockGroup(groupId) {
        const current = get().messagesByGroup;
        if (!current.has(groupId)) return;
        const next = new Map(current);
        next.delete(groupId);
        set({ messagesByGroup: next });
      },

      async deleteMessage(groupId, messageId) {
        const dao = requireDao();
        // groupId 를 DAO 까지 내린다 — SQL 이 방 범위를 강제해야 원격 disappear 가
        // 다른 방의 행을 못 지운다 (인터페이스 주석 참조).
        await dao.deleteMessage(groupId, messageId);
        // ⚠️ 화면 배열도 **그 방 버킷만** 지운다. DAO 만 지우면 다음 loadGroup 까지
        // 남아 있어 "지웠는데 그대로 보인다" 가 되고, 반대로 방 키가 어긋났는데
        // 메모리 전 버킷을 훑어 지우면 화면에서만 사라지는 더 헷갈리는 상태가 된다.
        // 그룹은 발신·수신 행 id 가 outer messageId hex 로 통일돼 키가 어긋날 이유도
        // 없다.
        const currentMap = get().messagesByGroup;
        const keys = currentMap.get(groupId) !== undefined ? [groupId] : [];
        let nextMap: Map<string, NormalGroupMessage[]> | null = null;
        for (const key of keys) {
          const existing = currentMap.get(key);
          if (existing === undefined) continue;
          const nextArr = existing.filter((m) => m.messageId !== messageId);
          if (nextArr.length === existing.length) continue;
          nextMap ??= new Map(currentMap);
          nextMap.set(key, nextArr);
        }
        if (nextMap !== null) set({ messagesByGroup: nextMap });
        await refreshSummaries();
      },

      async rewriteAuthorRows(groupId, authorId, rewrite) {
        // 앱을 막 켰을 때 쌓인 신호가 저장소보다 먼저 올 수 있다 — 수신 저장처럼 기다린다.
        const dao = await awaitDao();
        if (typeof dao.rewriteBodyText !== 'function') return 0;
        const rows = await dao.loadByGroup(groupId);
        const changed = new Map<string, string>();
        for (const row of rows) {
          if (row.senderId !== authorId) continue;
          const next = rewrite(row);
          if (next === null || next === row.bodyText) continue;
          if (await dao.rewriteBodyText(groupId, row.messageId, authorId, next)) {
            changed.set(row.messageId, next);
          }
        }
        if (changed.size === 0) return 0;
        const currentMap = get().messagesByGroup;
        const arr = currentMap.get(groupId);
        if (arr !== undefined) {
          const nextMap = new Map(currentMap);
          nextMap.set(
            groupId,
            arr.map((m) => {
              const body = changed.get(m.messageId);
              return body === undefined ? m : { ...m, bodyText: body };
            }),
          );
          set({ messagesByGroup: nextMap });
        }
        await refreshSummaries();
        return changed.size;
      },

      async editMessageText(groupId, messageId, senderId, text) {
        const dao = requireDao();
        if (typeof dao.updateBodyText !== 'function') return false;
        const changed = await dao.updateBodyText(groupId, messageId, senderId, text);
        if (!changed) return false;
        const currentMap = get().messagesByGroup;
        const arr = currentMap.get(groupId);
        if (arr !== undefined) {
          const nextMap = new Map(currentMap);
          nextMap.set(
            groupId,
            arr.map((m) => (m.messageId === messageId ? { ...m, bodyText: text } : m)),
          );
          set({ messagesByGroup: nextMap });
        }
        await refreshSummaries();
        return true;
      },

      async updateMessageBody(groupId, messageId, ciphertext, nonce) {
        const dao = requireDao() as {
          updateMessageBody?: (id: string, c: Uint8Array, n: Uint8Array) => Promise<void>;
        };
        if (typeof dao.updateMessageBody !== 'function') {
          throw new Error('이 방은 메시지 수정을 지원하지 않습니다');
        }
        await dao.updateMessageBody(messageId, ciphertext, nonce);
        // 봉인 행이 바뀌었으니 다시 읽어 화면 Map 을 갱신한다 — 안 하면 다음
        // loadGroup 까지 옛 본문이 그대로 보인다.
        await get().loadGroup(groupId);
      },

      async deleteGroup(groupId) {
        const dao = requireDao();
        await dao.deleteGroup(groupId);
        const nextMap = new Map(get().messagesByGroup);
        nextMap.delete(groupId);
        const nextOlder = new Map(get().olderByGroup);
        nextOlder.delete(groupId);
        set({ messagesByGroup: nextMap, olderByGroup: nextOlder });
        await refreshSummaries();
      },

      async deleteAllForLogout() {
        const dao = requireDao();
        await dao.wipeAll();
        set({
          messagesByGroup: new Map<string, NormalGroupMessage[]>(),
          groupSummaries: [],
          // 방 id 를 키로 든 다시 그리기 신호 — 다른 계정에 이전 계정의 방 id 가 남지 않게.
          senderKeyInstalledBumps: new Map<string, number>(),
          olderByGroup: new Map<string, boolean>(),
        });
      },
    };
  });
}
