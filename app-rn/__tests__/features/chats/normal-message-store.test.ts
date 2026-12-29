/**
 * NormalSignalMessageStore · Phase 1 M9 · B2 · zustand store tests
 *
 * DAO 는 · InMemoryNormalMessageDao 로 · 직접 주입 · SQLCipher 층은 · 이 스위트
 * 밖 (`normal-message-db.test.ts`) 에서 · 검증. 여기 관심사는 · store 가
 *   • DAO 의 · 결과를 · 반응적 Map 으로 · 반영하는가
 *   • deep-copy 규율을 · 지키는가 (외부 mutate 이 · 상태를 오염하지 않음)
 *   • summary 재계산이 · 각 mutation 후 · 올바르게 일어나는가
 * 를 · 검증한다.
 */

// expo-sqlite 는 · InMemory DAO 만 사용해도 · normal-message-db.ts 가 · module top-level
// 에서 · 로드하므로 · 최소 mock 이 필요 (openDatabaseAsync 는 호출 안 됨).
jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(),
  deleteDatabaseAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

import {
  InMemoryNormalMessageDao,
  type NormalMessage,
  type NormalMessageDao,
} from '@/features/chats/normal-message-db';
import {
  createNormalSignalMessageStore,
  type NormalSignalMessageStoreState,
} from '@/features/chats/normal-signal-message-store';
import type { StoreApi, UseBoundStore } from 'zustand';

type Store = UseBoundStore<StoreApi<NormalSignalMessageStoreState>>;

async function boundStore(
  nowFn: () => number = () => 999,
): Promise<{ store: Store; dao: NormalMessageDao }> {
  const dao = new InMemoryNormalMessageDao();
  await dao.open();
  const store = createNormalSignalMessageStore({ now: nowFn });
  store.getState().bind(dao);
  return { store, dao };
}

function makeMessage(overrides: Partial<NormalMessage> = {}): NormalMessage {
  return {
    messageId: 'msg-1',
    conversationId: 'peer-a',
    senderId: 'peer-a',
    recipientId: 'self',
    bodyText: 'hello',
    timestamp: 1_700_000_000_000,
    status: 'sent',
    ...overrides,
  };
}

describe('createNormalSignalMessageStore (unbound)', () => {
  it('throws when API is called before bind()', async () => {
    const store = createNormalSignalMessageStore();
    await expect(store.getState().loadConversation('x')).rejects.toThrow(/not bound/i);
  });
});

describe('appendMessage · reactive Map + summary refresh', () => {
  it('DB insert · Map append when hydrated · summaries reflect last + unread', async () => {
    const { store, dao } = await boundStore();
    // hydrated (loadConversation 을 · 먼저 부른) 방만 · Map append 대상.
    await store.getState().loadConversation('peer-a');
    // 상대 발 · 1건.
    await store.getState().appendMessage(
      makeMessage({
        messageId: 'a-1',
        senderId: 'peer-a',
        bodyText: 'hi',
        timestamp: 100,
      }),
    );
    // in-memory Map 에 · 즉시 반영.
    const map = store.getState().messagesByConversation;
    expect(map.get('peer-a')?.map((m) => m.messageId)).toEqual(['a-1']);
    // DB 실제 · 왕복 확인.
    expect((await dao.loadByConversation('peer-a')).map((m) => m.messageId)).toEqual(['a-1']);
    // summary : peer-a · lastMessagePreview=hi · unread=1 (아직 · read 안 함).
    const summaries = store.getState().conversationSummaries;
    expect(summaries).toHaveLength(1);
    expect(summaries[0].conversationId).toBe('peer-a');
    expect(summaries[0].lastMessagePreview).toBe('hi');
    expect(summaries[0].unreadCount).toBe(1);
  });

  it('does NOT populate Map when conversation is not yet hydrated (defers to loadConversation)', async () => {
    const { store, dao } = await boundStore();
    await store
      .getState()
      .appendMessage(
        makeMessage({ messageId: 'a-1', senderId: 'peer-a', bodyText: 'hi', timestamp: 100 }),
      );
    expect(store.getState().messagesByConversation.get('peer-a')).toBeUndefined();
    // DB 는 있음.
    expect((await dao.loadByConversation('peer-a')).map((m) => m.messageId)).toEqual(['a-1']);
    // summary 는 · 항상 · 최신화.
    expect(store.getState().conversationSummaries[0].lastMessagePreview).toBe('hi');
  });

  it('re-appending same messageId replaces in place · keeps sort order stable', async () => {
    const { store } = await boundStore();
    await store.getState().loadConversation('peer-a');
    await store.getState().appendMessage(
      makeMessage({
        messageId: 'a-1',
        bodyText: 'v1',
        timestamp: 100,
        status: 'sending',
      }),
    );
    await store.getState().appendMessage(
      makeMessage({
        messageId: 'a-2',
        bodyText: 'v2',
        timestamp: 200,
        status: 'sent',
      }),
    );
    // re-append a-1 with new status/body (echo scenario).
    await store.getState().appendMessage(
      makeMessage({
        messageId: 'a-1',
        bodyText: 'v1-echo',
        timestamp: 100,
        status: 'sent',
      }),
    );
    const arr = store.getState().messagesByConversation.get('peer-a')!;
    expect(arr.map((m) => m.messageId)).toEqual(['a-1', 'a-2']);
    expect(arr[0].bodyText).toBe('v1-echo');
    expect(arr[0].status).toBe('sent');
  });

  it('emits a NEW Map reference each mutation (zustand shallow reactivity)', async () => {
    const { store } = await boundStore();
    await store.getState().loadConversation('peer-a');
    const before = store.getState().messagesByConversation;
    await store.getState().appendMessage(makeMessage({ messageId: 'a-1' }));
    const after = store.getState().messagesByConversation;
    expect(after).not.toBe(before);
  });
});

describe('loadConversation', () => {
  it('reads from DB and populates the in-memory Map', async () => {
    const { store, dao } = await boundStore();
    await dao.insertMessage(makeMessage({ messageId: 'a-1', bodyText: 'stored', timestamp: 100 }));
    await dao.insertMessage(
      makeMessage({ messageId: 'a-2', bodyText: 'stored-2', timestamp: 200 }),
    );
    const loaded = await store.getState().loadConversation('peer-a');
    expect(loaded.map((m) => m.messageId)).toEqual(['a-1', 'a-2']);
    // Map 에도 · 동일 내용.
    expect(
      store
        .getState()
        .messagesByConversation.get('peer-a')
        ?.map((m) => m.messageId),
    ).toEqual(['a-1', 'a-2']);
  });

  it('deep-copies · caller mutating returned array does NOT change store state', async () => {
    const { store, dao } = await boundStore();
    await dao.insertMessage(makeMessage({ messageId: 'a-1', bodyText: 'orig' }));
    const loaded = await store.getState().loadConversation('peer-a');
    loaded[0].bodyText = 'MUTATED';
    const stored = store.getState().messagesByConversation.get('peer-a')!;
    expect(stored[0].bodyText).toBe('orig');
  });
});

describe('updateMessageStatus', () => {
  it('updates status + error in DB and in Map (when hydrated)', async () => {
    const { store, dao } = await boundStore();
    await store.getState().loadConversation('peer-a');
    await store.getState().appendMessage(makeMessage({ messageId: 'a-1', status: 'sending' }));
    await store.getState().updateMessageStatus('a-1', 'failed', 'network');
    const arr = store.getState().messagesByConversation.get('peer-a')!;
    expect(arr[0].status).toBe('failed');
    expect(arr[0].errorMessage).toBe('network');
    // DB 도 · 동일.
    const dbRows = await dao.loadByConversation('peer-a');
    expect(dbRows[0].status).toBe('failed');
    expect(dbRows[0].errorMessage).toBe('network');
  });

  it('clears errorMessage when the retry succeeds (undefined-passed)', async () => {
    const { store } = await boundStore();
    await store.getState().loadConversation('peer-a');
    await store.getState().appendMessage(makeMessage({ messageId: 'a-1', status: 'sending' }));
    await store.getState().updateMessageStatus('a-1', 'failed', 'network');
    await store.getState().updateMessageStatus('a-1', 'sent');
    const arr = store.getState().messagesByConversation.get('peer-a')!;
    expect(arr[0].status).toBe('sent');
    expect(arr[0].errorMessage).toBeUndefined();
  });
});

describe('markConversationRead · summaries.unreadCount reflects', () => {
  it('drops unreadCount to 0 after mark · then re-arms on newer inbound', async () => {
    const NOW = 500;
    const { store } = await boundStore(() => NOW);
    // 시나리오: 상대 발 · 2건 · timestamp 100, 200. mark(NOW=500) → 둘 다 · read.
    await store.getState().appendMessage(
      makeMessage({
        messageId: 'a-1',
        senderId: 'peer-a',
        bodyText: 'x',
        timestamp: 100,
      }),
    );
    await store.getState().appendMessage(
      makeMessage({
        messageId: 'a-2',
        senderId: 'peer-a',
        bodyText: 'y',
        timestamp: 200,
      }),
    );
    expect(store.getState().conversationSummaries[0].unreadCount).toBe(2);
    await store.getState().markConversationRead('peer-a');
    expect(store.getState().conversationSummaries[0].unreadCount).toBe(0);
    // NOW 이후 · 새 inbound → 다시 unread.
    await store.getState().appendMessage(
      makeMessage({
        messageId: 'a-3',
        senderId: 'peer-a',
        bodyText: 'z',
        timestamp: 600,
      }),
    );
    expect(store.getState().conversationSummaries[0].unreadCount).toBe(1);
  });
});

describe('loadAllSummaries', () => {
  it('reads DB → summaries state', async () => {
    const { store, dao } = await boundStore();
    await dao.insertMessage(
      makeMessage({
        messageId: 'a-1',
        conversationId: 'peer-a',
        senderId: 'peer-a',
        bodyText: 'hi',
        timestamp: 100,
      }),
    );
    await dao.insertMessage(
      makeMessage({
        messageId: 'b-1',
        conversationId: 'peer-b',
        senderId: 'peer-b',
        bodyText: 'bye',
        timestamp: 50,
      }),
    );
    const returned = await store.getState().loadAllSummaries();
    expect(returned.map((s) => s.conversationId)).toEqual(['peer-a', 'peer-b']);
    expect(store.getState().conversationSummaries.map((s) => s.conversationId)).toEqual([
      'peer-a',
      'peer-b',
    ]);
  });
});

describe('deleteConversation · deleteAllForLogout', () => {
  it('deleteConversation removes messages + summary for that room only', async () => {
    const { store } = await boundStore();
    await store.getState().loadConversation('peer-a');
    await store.getState().loadConversation('peer-b');
    await store.getState().appendMessage(makeMessage({ conversationId: 'peer-a' }));
    await store
      .getState()
      .appendMessage(makeMessage({ messageId: 'b-1', conversationId: 'peer-b' }));
    await store.getState().deleteConversation('peer-a');
    expect(store.getState().messagesByConversation.get('peer-a')).toBeUndefined();
    expect(store.getState().messagesByConversation.get('peer-b')?.length).toBe(1);
    expect(store.getState().conversationSummaries.map((s) => s.conversationId)).toEqual(['peer-b']);
  });

  it('deleteAllForLogout wipes DAO + resets Map/summaries', async () => {
    const { store, dao } = await boundStore();
    await store.getState().loadConversation('peer-a');
    await store.getState().appendMessage(makeMessage({ conversationId: 'peer-a' }));
    await store.getState().deleteAllForLogout();
    expect(store.getState().messagesByConversation.size).toBe(0);
    expect(store.getState().conversationSummaries).toEqual([]);
    // DB 도 · 비어있는지 · 직접 확인.
    expect(await dao.loadByConversation('peer-a')).toEqual([]);
  });
});
