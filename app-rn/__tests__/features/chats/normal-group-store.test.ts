/**
 * NormalGroupStore · Phase 1 M9 · B3 · zustand store tests
 *
 * B2 · normal-message-store 테스트 shape 을 · 그대로 · 반영 · 그룹 도메인으로 변환.
 */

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
  InMemoryNormalGroupMessageDao,
  type NormalGroupMessage,
  type NormalGroupMessageDao,
} from '@/features/chats/normal-group-message-db';
import {
  createNormalGroupStore,
  type NormalGroupStoreState,
} from '@/features/chats/normal-group-store';
import type { StoreApi, UseBoundStore } from 'zustand';

type Store = UseBoundStore<StoreApi<NormalGroupStoreState>>;

async function boundStore(
  nowFn: () => number = () => 999,
): Promise<{ store: Store; dao: NormalGroupMessageDao }> {
  const dao = new InMemoryNormalGroupMessageDao();
  await dao.open();
  const store = createNormalGroupStore({ now: nowFn });
  store.getState().bind(dao);
  return { store, dao };
}

function makeMessage(overrides: Partial<NormalGroupMessage> = {}): NormalGroupMessage {
  return {
    messageId: 'gmsg-1',
    groupId: 'grp-a',
    senderId: 'alice',
    bodyText: 'hi',
    timestamp: 1_700_000_000_000,
    status: 'sent',
    ...overrides,
  };
}

describe('createNormalGroupStore (unbound)', () => {
  it('throws when API is called before bind()', async () => {
    const store = createNormalGroupStore();
    await expect(store.getState().loadGroup('x')).rejects.toThrow(/not bound/i);
  });
});

describe('appendMessage · reactive Map + summary refresh', () => {
  it('DB insert · Map append when hydrated', async () => {
    const { store, dao } = await boundStore();
    await store.getState().upsertGroupMeta({
      groupId: 'grp-a',
      groupName: 'X',
      ownerId: 'alice',
      memberIds: ['alice', 'bob'],
    });
    await store.getState().loadGroup('grp-a');
    await store.getState().appendMessage(makeMessage({ messageId: 'a-1', timestamp: 100 }));
    const map = store.getState().messagesByGroup;
    expect(map.get('grp-a')?.map((m) => m.messageId)).toEqual(['a-1']);
    expect((await dao.loadByGroup('grp-a')).map((m) => m.messageId)).toEqual(['a-1']);
    const summaries = store.getState().groupSummaries;
    expect(summaries).toHaveLength(1);
    expect(summaries[0].lastMessagePreview).toBe('hi');
  });

  it('does NOT populate Map when group is not yet hydrated', async () => {
    const { store, dao } = await boundStore();
    await store.getState().upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice'],
    });
    await store.getState().appendMessage(makeMessage({ messageId: 'a-1' }));
    expect(store.getState().messagesByGroup.get('grp-a')).toBeUndefined();
    expect((await dao.loadByGroup('grp-a')).map((m) => m.messageId)).toEqual(['a-1']);
  });

  it('emits a NEW Map reference each mutation', async () => {
    const { store } = await boundStore();
    await store.getState().upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice'],
    });
    await store.getState().loadGroup('grp-a');
    const before = store.getState().messagesByGroup;
    await store.getState().appendMessage(makeMessage({ messageId: 'a-1' }));
    const after = store.getState().messagesByGroup;
    expect(after).not.toBe(before);
  });
});

describe('updateMessageStatus', () => {
  it('updates status + error in DB and Map', async () => {
    const { store, dao } = await boundStore();
    await store.getState().upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice'],
    });
    await store.getState().loadGroup('grp-a');
    await store.getState().appendMessage(makeMessage({ messageId: 'a-1', status: 'sending' }));
    await store.getState().updateMessageStatus('a-1', 'failed', 'network');
    const arr = store.getState().messagesByGroup.get('grp-a')!;
    expect(arr[0].status).toBe('failed');
    expect(arr[0].errorMessage).toBe('network');
    const rows = await dao.loadByGroup('grp-a');
    expect(rows[0].status).toBe('failed');
  });
});

describe('markGroupRead', () => {
  it('drops unreadCount to 0 after mark', async () => {
    const NOW = 500;
    const { store } = await boundStore(() => NOW);
    await store.getState().upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice', 'bob'],
    });
    await store.getState().appendMessage(makeMessage({ messageId: 'a', timestamp: 100 }));
    await store.getState().appendMessage(makeMessage({ messageId: 'b', timestamp: 200 }));
    expect(store.getState().groupSummaries[0].unreadCount).toBe(2);
    await store.getState().markGroupRead('grp-a');
    expect(store.getState().groupSummaries[0].unreadCount).toBe(0);
  });
});

/**
 * ⚠️ 회귀 방어: '사라지는 메시지' 가 그룹에서 아무것도 못 지웠다. 1:1 store 에는
 * 있던 deleteMessage 가 그룹 store/DAO 에만 없어서, 타이머가 돌아도 지울 행을 찾지
 * 못했다 — 말풍선도 DB row 도 남는데 사용자는 사라진 줄 알았다.
 */
describe('deleteMessage · 사라지는 메시지', () => {
  it('DB row + 메모리 배열에서 그 한 줄만 지운다', async () => {
    const { store, dao } = await boundStore();
    await store.getState().upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice'],
    });
    await store.getState().loadGroup('grp-a');
    await store.getState().appendMessage(makeMessage({ messageId: 'a', groupId: 'grp-a' }));
    await store.getState().appendMessage(makeMessage({ messageId: 'b', groupId: 'grp-a' }));

    await store.getState().deleteMessage('grp-a', 'a');

    expect((await dao.loadByGroup('grp-a')).map((m) => m.messageId)).toEqual(['b']);
    expect(
      store
        .getState()
        .messagesByGroup.get('grp-a')
        ?.map((m) => m.messageId),
    ).toEqual(['b']);
  });

  // ⚠️ 방 키가 다르면 **지우지 않는다.** 한때 반대로 만들었다(키가 어긋나도 messageId
  // 로 전 버킷을 훑어 지움). 1:1 store 가 그렇게 하는 이유를 그대로 가져온 건데,
  // 그룹에서는 그게 원격 파괴 경로를 연다 — `disappear` 시그널은 작성자·방 소속 검증이
  // 없어서, 같은 방을 공유하는 사람이 아무 방에서나 **다른 그룹의 message_id** 를 실어
  // 보내면 그 방 메시지가 사라졌다. DAO 도 SQL 에서 group_id 를 강제하므로, 메모리만
  // 훑어 지우면 화면에서만 사라지는 더 헷갈리는 상태가 된다.
  it('방 키가 다르면 지우지 않는다 — 원격 disappear 가 남의 방을 지우던 경로', async () => {
    const { store } = await boundStore();
    await store.getState().upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice'],
    });
    await store.getState().loadGroup('grp-a');
    await store.getState().appendMessage(makeMessage({ messageId: 'a', groupId: 'grp-a' }));

    await store.getState().deleteMessage('r_wrong_key', 'a');

    expect(
      store
        .getState()
        .messagesByGroup.get('grp-a')
        ?.map((m) => m.messageId),
    ).toEqual(['a']);
  });

  it('없는 id 를 지워도 다른 방은 그대로다 (no-op)', async () => {
    const { store } = await boundStore();
    await store.getState().upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice'],
    });
    await store.getState().loadGroup('grp-a');
    await store.getState().appendMessage(makeMessage({ messageId: 'a', groupId: 'grp-a' }));

    await store.getState().deleteMessage('grp-a', 'nope');

    expect(store.getState().messagesByGroup.get('grp-a')?.length).toBe(1);
  });
});

describe('deleteGroup + deleteAllForLogout', () => {
  it('deleteGroup removes messages + summary for that group only', async () => {
    const { store } = await boundStore();
    await store.getState().upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice'],
    });
    await store.getState().upsertGroupMeta({
      groupId: 'grp-b',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice'],
    });
    await store.getState().loadGroup('grp-a');
    await store.getState().loadGroup('grp-b');
    await store.getState().appendMessage(makeMessage({ messageId: 'a', groupId: 'grp-a' }));
    await store.getState().appendMessage(makeMessage({ messageId: 'b', groupId: 'grp-b' }));
    await store.getState().deleteGroup('grp-a');
    expect(store.getState().messagesByGroup.get('grp-a')).toBeUndefined();
    expect(store.getState().messagesByGroup.get('grp-b')?.length).toBe(1);
    expect(store.getState().groupSummaries.map((s) => s.groupId)).toEqual(['grp-b']);
  });

  it('deleteAllForLogout wipes DAO + resets Map/summaries', async () => {
    const { store, dao } = await boundStore();
    await store.getState().upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice'],
    });
    await store.getState().loadGroup('grp-a');
    await store.getState().appendMessage(makeMessage());
    store.setState({ senderKeyInstalledBumps: new Map([['grp-a', 1]]) });
    await store.getState().deleteAllForLogout();
    expect(store.getState().messagesByGroup.size).toBe(0);
    expect(store.getState().groupSummaries).toEqual([]);
    expect(store.getState().senderKeyInstalledBumps.size).toBe(0);
    expect(await dao.loadByGroup('grp-a')).toEqual([]);
  });
});
