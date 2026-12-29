/**
 * 비밀방 쪽 단위 읽기 (2026-10-22 · `message-page`).
 *
 * 쌓인 비밀 단톡이 느려진 원인 — 방을 열 때 · K_author 가 올 때마다 방 전체를 다시 읽어 한 통씩
 * 전부 풀었다. 이제 쪽 단위 store 는 최근 쪽만 풀고, 위로 올리면 한 쪽씩 더 읽는다. 일반 방
 * store(쪽 단위 아님)는 예전 그대로 방 전체다.
 */

import {
  InMemoryNormalGroupMessageDao,
  type NormalGroupMessage,
} from '@/features/chats/normal-group-message-db';
import { createNormalGroupStore } from '@/features/chats/normal-group-store';
import { InMemoryNormalMessageDao, type NormalMessage } from '@/features/chats/normal-message-db';
import { createNormalSignalMessageStore } from '@/features/chats/normal-signal-message-store';
import {
  isOlderThanCursor,
  prependOlderPage,
  type MessageCursor,
} from '@/features/chats/message-page';

const G = 'sg_room';
const C = 'sd_room';
const hex = (n: number) => n.toString(16).padStart(32, '0');

function groupRow(n: number, over: Partial<NormalGroupMessage> = {}): NormalGroupMessage {
  return {
    messageId: hex(n),
    groupId: G,
    senderId: n % 2 === 0 ? 'me' : 'bob',
    bodyText: `m${n}`,
    timestamp: 1_000 + n,
    status: 'delivered',
    ...over,
  };
}

function directRow(n: number, over: Partial<NormalMessage> = {}): NormalMessage {
  return {
    messageId: hex(n),
    conversationId: C,
    senderId: n % 2 === 0 ? 'me' : 'bob',
    recipientId: n % 2 === 0 ? 'bob' : 'me',
    bodyText: `m${n}`,
    timestamp: 1_000 + n,
    status: 'delivered',
    ...over,
  };
}

/** 쪽 읽기를 지원하는 DAO — SQLite 비밀 DAO 처럼 `before` 쿼리를 따로 갖는다. */
class PagedGroupDao extends InMemoryNormalGroupMessageDao {
  beforeCalls = 0;
  async loadByGroupBefore(groupId: string, before: MessageCursor, limit: number) {
    this.beforeCalls += 1;
    const older = (await this.loadByGroup(groupId)).filter((m) => isOlderThanCursor(m, before));
    return older.slice(Math.max(0, older.length - limit));
  }
}

async function groupStoreWith(n: number, dao = new PagedGroupDao(), pageSize = 3) {
  await dao.open();
  for (let i = 0; i < n; i++) await dao.insertMessage(groupRow(i));
  const store = createNormalGroupStore({ now: () => 9_999, pageSize });
  store.getState().bind(dao);
  return { store, dao };
}

const ids = (rows: readonly { bodyText: string | null }[] | undefined) =>
  (rows ?? []).map((r) => r.bodyText);

describe('비밀 단톡 store · 쪽 단위', () => {
  it('방을 열면 최근 한 쪽만 읽고, 더 오래된 것이 남았다고 표시한다', async () => {
    const { store } = await groupStoreWith(10);
    const rows = await store.getState().loadGroup(G);
    expect(ids(rows)).toEqual(['m7', 'm8', 'm9']);
    expect(store.getState().olderByGroup.get(G)).toBe(true);
  });

  it('위로 올리면 한 쪽씩 앞에 붙고, 다 읽으면 표시를 내린다', async () => {
    const { store, dao } = await groupStoreWith(7);
    await store.getState().loadGroup(G);
    await expect(store.getState().loadOlderGroup(G)).resolves.toBe(3);
    expect(ids(store.getState().messagesByGroup.get(G))).toEqual([
      'm1',
      'm2',
      'm3',
      'm4',
      'm5',
      'm6',
    ]);
    expect(store.getState().olderByGroup.get(G)).toBe(true);
    await expect(store.getState().loadOlderGroup(G)).resolves.toBe(1);
    expect(ids(store.getState().messagesByGroup.get(G))[0]).toBe('m0');
    expect(store.getState().olderByGroup.get(G)).toBeUndefined();
    await expect(store.getState().loadOlderGroup(G)).resolves.toBe(0);
    expect(dao.beforeCalls).toBe(2);
  });

  it('다시 읽기(K_author 도착 등)는 들고 있는 만큼만 — 올려 둔 쪽을 버리지 않고, 방 전체도 안 읽는다', async () => {
    const { store, dao } = await groupStoreWith(20);
    await store.getState().loadGroup(G);
    await store.getState().loadOlderGroup(G);
    const spy = jest.spyOn(dao, 'loadByGroup');
    const rows = await store.getState().loadGroup(G);
    expect(rows).toHaveLength(6);
    expect(spy).toHaveBeenCalledWith(G, 6);
    expect(store.getState().olderByGroup.get(G)).toBe(true);
  });

  it('겹쳐 불러도(다시 읽기 + 위로 올리기) 방금 붙인 쪽이 사라지지 않는다', async () => {
    const { store } = await groupStoreWith(20);
    await store.getState().loadGroup(G);
    await Promise.all([store.getState().loadOlderGroup(G), store.getState().loadGroup(G)]);
    expect(store.getState().messagesByGroup.get(G)).toHaveLength(6);
  });

  it('검색용으로 방 전체를 읽고, 방을 나가면 최근 한 쪽만 남긴다', async () => {
    const { store } = await groupStoreWith(10);
    await store.getState().loadGroup(G);
    await expect(store.getState().loadEntireGroup(G)).resolves.toHaveLength(10);
    expect(store.getState().olderByGroup.get(G)).toBeUndefined();
    store.getState().releaseOlderGroup(G);
    expect(ids(store.getState().messagesByGroup.get(G))).toEqual(['m7', 'm8', 'm9']);
    expect(store.getState().olderByGroup.get(G)).toBe(true);
  });

  it('새 메시지는 그대로 붙고, 아직 안 읽은 옛 구간의 메시지(다시 보낸 것)는 DB 에만 둔다', async () => {
    const { store, dao } = await groupStoreWith(10);
    await store.getState().loadGroup(G);
    await store.getState().appendMessage(groupRow(10));
    expect(ids(store.getState().messagesByGroup.get(G))).toEqual(['m7', 'm8', 'm9', 'm10']);
    await store.getState().appendMessage(groupRow(50, { timestamp: 1_002 }));
    expect(ids(store.getState().messagesByGroup.get(G))).toEqual(['m7', 'm8', 'm9', 'm10']);
    await expect(dao.hasMessage(G, hex(50))).resolves.toBe(true);
  });

  it('방을 열 때 최근 쪽 밖에 남은 내 미전송 행도 찾는다 — 보내다 앱이 죽은 경우', async () => {
    const dao = new PagedGroupDao();
    await dao.open();
    for (let i = 0; i < 10; i++) {
      await dao.insertMessage(
        groupRow(i, i === 1 || i === 2 ? { senderId: 'me', status: 'pending' } : {}),
      );
    }
    const { store } = await groupStoreWith(0, dao);
    await store.getState().loadGroup(G);
    const unsent = await store.getState().loadOwnUnsentGroup(G, 'me');
    expect(ids(unsent)).toEqual(['m1', 'm2']);
    await store.getState().loadEntireGroup(G);
    await expect(store.getState().loadOwnUnsentGroup(G, 'me')).resolves.toEqual([]);
  });

  it('DAO 에 쪽 쿼리가 없으면 limit 을 늘려 읽는다', async () => {
    const { store } = await groupStoreWith(7, new PagedGroupDao());
    const plain = new InMemoryNormalGroupMessageDao();
    await plain.open();
    for (let i = 0; i < 7; i++) await plain.insertMessage(groupRow(i));
    const store2 = createNormalGroupStore({ pageSize: 3 });
    store2.getState().bind(plain);
    await store2.getState().loadGroup(G);
    await store2.getState().loadOlderGroup(G);
    await store.getState().loadGroup(G);
    await store.getState().loadOlderGroup(G);
    expect(ids(store2.getState().messagesByGroup.get(G))).toEqual(
      ids(store.getState().messagesByGroup.get(G)),
    );
  });

  it('쪽 단위가 아닌 store(일반 단톡)는 예전처럼 방 전체 — 위로 올리기는 아무 일도 안 한다', async () => {
    const dao = new InMemoryNormalGroupMessageDao();
    await dao.open();
    for (let i = 0; i < 10; i++) await dao.insertMessage(groupRow(i));
    const store = createNormalGroupStore();
    store.getState().bind(dao);
    await expect(store.getState().loadGroup(G)).resolves.toHaveLength(10);
    await expect(store.getState().loadOlderGroup(G)).resolves.toBe(0);
    expect(store.getState().olderByGroup.size).toBe(0);
  });
});

describe('비밀 1:1 store · 쪽 단위', () => {
  async function directStoreWith(n: number, pageSize = 3) {
    const dao = new InMemoryNormalMessageDao();
    await dao.open();
    for (let i = 0; i < n; i++) await dao.insertMessage(directRow(i));
    const store = createNormalSignalMessageStore({ now: () => 9_999, pageSize });
    store.getState().bind(dao);
    return { store, dao };
  }

  it('최근 쪽 → 위로 올리기 → 검색용 전체 → 나가면 한 쪽', async () => {
    const { store } = await directStoreWith(8);
    expect(ids(await store.getState().loadConversation(C))).toEqual(['m5', 'm6', 'm7']);
    expect(store.getState().olderByConversation.get(C)).toBe(true);
    await expect(store.getState().loadOlderConversation(C)).resolves.toBe(3);
    expect(ids(store.getState().messagesByConversation.get(C))[0]).toBe('m2');
    await expect(store.getState().loadEntireConversation(C)).resolves.toHaveLength(8);
    expect(store.getState().olderByConversation.get(C)).toBeUndefined();
    store.getState().releaseOlderConversation(C);
    expect(ids(store.getState().messagesByConversation.get(C))).toEqual(['m5', 'm6', 'm7']);
  });

  it('옛 구간의 메시지는 DB 에만, 새 메시지는 화면에', async () => {
    const { store } = await directStoreWith(8);
    await store.getState().loadConversation(C);
    await store.getState().appendMessage(directRow(40, { timestamp: 1_001 }));
    await store.getState().appendMessage(directRow(8));
    expect(ids(store.getState().messagesByConversation.get(C))).toEqual(['m5', 'm6', 'm7', 'm8']);
  });

  it('쪽 단위가 아니면(일반 1:1) 예전처럼 방 전체', async () => {
    const dao = new InMemoryNormalMessageDao();
    await dao.open();
    for (let i = 0; i < 8; i++) await dao.insertMessage(directRow(i));
    const store = createNormalSignalMessageStore();
    store.getState().bind(dao);
    await expect(store.getState().loadConversation(C)).resolves.toHaveLength(8);
    await expect(store.getState().loadOlderConversation(C)).resolves.toBe(0);
  });
});

describe('prependOlderPage', () => {
  it('같은 id 는 들고 있던 것이 이기고, 결과는 오래된 것부터', () => {
    const held = [groupRow(5, { status: 'sent' }), groupRow(6)];
    const merged = prependOlderPage(held, [groupRow(4), groupRow(5, { status: 'failed' })]);
    expect(merged.map((m) => m.bodyText)).toEqual(['m4', 'm5', 'm6']);
    expect(merged[1]!.status).toBe('sent');
  });
});
