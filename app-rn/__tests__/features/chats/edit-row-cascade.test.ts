/**
 * 원본을 지우면 그 **수정본 줄**도 함께 지운다 (2026-10-31 · `edit-row-cascade.ts`).
 *
 * 일반채팅 수정은 원본을 고치지 않고 수정본을 새 메시지로 보낸다 — 인용 = 고치기 전 글, 본문 = 고친
 * 글. 원본만 지우면 수정본 줄이 남아 옛 앱에는 답장 말풍선으로, 이 앱에는 채팅 검색에 지운 글이 남았다.
 *
 * 지키는 것:
 *   - 상대의 '모두에게서 삭제' 신호를 받으면 그 사람이 그 메시지를 고친 줄까지 지운다.
 *   - **남의 줄은 건드리지 않는다** — 다른 사람이 같은 메시지를 겨냥해 보낸 줄 · 댓글은 남는다.
 *   - 그룹(`g_`)도 같은 규칙으로 방 저장소에서 지운다.
 */

import type { WsSignalEvent } from '@/api/ws/events';
import { handleMessageActionSignal } from '@/features/chats/app-message-action-handler';
import {
  deleteEditRows,
  findEditRowIds,
  latestEditAt,
  loadDirectRowWithEdit,
  loadGroupRowWithEdit,
} from '@/features/chats/edit-row-cascade';
import { encodeCommentBodyText } from '@/features/chats/message-comment';
import { encodeEditBodyText } from '@/features/chats/message-edit';
import {
  InMemoryNormalGroupMessageDao,
  type NormalGroupMessage,
  type NormalGroupMessageDao,
} from '@/features/chats/normal-group-message-db';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import {
  InMemoryNormalMessageDao,
  type NormalMessage,
  type NormalMessageDao,
} from '@/features/chats/normal-message-db';
import { sealNormalBody } from '@/features/chats/normal-sealed-envelope';
import { useNormalSignalMessageStore } from '@/features/chats/normal-signal-message-store-instance';

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: { onType: jest.fn(() => jest.fn()) },
}));

const GROUP = `g_${'ab'.repeat(32)}`;

function direct(over: Partial<NormalMessage> & { messageId: string }): NormalMessage {
  return {
    conversationId: 'bob',
    senderId: 'bob',
    recipientId: 'me',
    bodyText: '7시',
    timestamp: 100,
    status: 'delivered',
    ...over,
  };
}

function group(over: Partial<NormalGroupMessage> & { messageId: string }): NormalGroupMessage {
  return {
    groupId: GROUP,
    senderId: 'bob',
    bodyText: '7시',
    timestamp: 100,
    status: 'delivered',
    ...over,
  };
}

const editBy = (by: string, target: string, author = by) =>
  encodeEditBodyText({ messageId: target, senderId: author }, '7시', '8시');

let directDao: InMemoryNormalMessageDao;
let groupDao: InMemoryNormalGroupMessageDao;

beforeEach(async () => {
  directDao = new InMemoryNormalMessageDao();
  await directDao.open();
  groupDao = new InMemoryNormalGroupMessageDao();
  await groupDao.open();
  useNormalSignalMessageStore.setState({ dao: null, messagesByConversation: new Map() });
  useNormalGroupStore.setState({ dao: null, messagesByGroup: new Map() });
  useNormalSignalMessageStore.getState().bind(directDao);
  useNormalGroupStore.getState().bind(groupDao);
});

async function directIds(): Promise<string[]> {
  return (await directDao.loadByConversation('bob')).map((m) => m.messageId);
}

describe('1:1 — 상대의 모두에게서 삭제', () => {
  it('원본과 같은 사람이 고친 줄을 지우고, 남의 줄 · 댓글은 남긴다', async () => {
    await directDao.insertMessage(direct({ messageId: 'm1' }));
    await directDao.insertMessage(
      direct({ messageId: 'e1', bodyText: editBy('bob', 'm1'), timestamp: 200 }),
    );
    // 다른 사람이 자기가 작성자라고 적어 같은 메시지를 겨냥한 줄 — 지우면 안 된다.
    await directDao.insertMessage(
      direct({
        messageId: 'e-mallory',
        senderId: 'mallory',
        bodyText: editBy('mallory', 'm1'),
        timestamp: 210,
      }),
    );
    await directDao.insertMessage(
      direct({
        messageId: 'c1',
        senderId: 'me',
        bodyText: encodeCommentBodyText({ messageId: 'm1', senderId: 'bob' }, '7시', '좋아'),
        timestamp: 220,
      }),
    );

    await handleMessageActionSignal({
      type: 'signal',
      signal_type: 'delete',
      local_message_id: 'm1',
      sender: 'bob',
    } as unknown as WsSignalEvent);

    expect(await directIds()).toEqual(['e-mallory', 'c1']);
  });

  it('작성자가 아닌 사람의 삭제 신호는 아무것도 지우지 않는다(기존 게이트 그대로)', async () => {
    await directDao.insertMessage(direct({ messageId: 'm1' }));
    await directDao.insertMessage(
      direct({ messageId: 'e1', bodyText: editBy('bob', 'm1'), timestamp: 200 }),
    );

    await handleMessageActionSignal({
      type: 'signal',
      signal_type: 'delete',
      conversation_id: 'bob',
      local_message_id: 'm1',
      sender: 'mallory',
    } as unknown as WsSignalEvent);

    expect(await directIds()).toEqual(['m1', 'e1']);
  });
});

describe('그룹 — 방 저장소에서 같은 규칙', () => {
  it('원본 작성자의 수정본만 지운다', async () => {
    await groupDao.upsertGroupMeta({
      groupId: GROUP,
      groupName: 'G',
      ownerId: 'bob',
      memberIds: [],
    });
    await groupDao.insertMessage(group({ messageId: 'm1' }));
    await groupDao.insertMessage(
      group({ messageId: 'e1', bodyText: editBy('bob', 'm1'), timestamp: 200 }),
    );
    await groupDao.insertMessage(
      group({
        messageId: 'e-carol',
        senderId: 'carol',
        bodyText: editBy('carol', 'm1'),
        timestamp: 210,
      }),
    );

    await handleMessageActionSignal({
      type: 'signal',
      signal_type: 'delete',
      conversation_id: GROUP,
      local_message_id: 'm1',
      sender: 'bob',
    } as unknown as WsSignalEvent);

    expect((await groupDao.loadByGroup(GROUP)).map((m) => m.messageId)).toEqual(['e-carol']);
  });
});

describe('직접 부르는 헬퍼', () => {
  it('findEditRowIds · deleteEditRows — 저장소가 안 열렸으면 빈 배열', async () => {
    useNormalSignalMessageStore.setState({ dao: null });
    expect(await findEditRowIds('bob', 'm1', 'bob')).toEqual([]);
    expect(await deleteEditRows('bob', 'm1', 'bob')).toEqual([]);
  });

  it('deleteEditRows 는 지운 id 를 돌려준다(보낸 쪽은 이 id 로 삭제 신호를 보낸다)', async () => {
    await directDao.insertMessage(direct({ messageId: 'm1', senderId: 'me' }));
    await directDao.insertMessage(
      direct({ messageId: 'e1', senderId: 'me', bodyText: editBy('me', 'm1'), timestamp: 200 }),
    );
    expect(await deleteEditRows('bob', 'm1', 'me')).toEqual(['e1']);
    expect(await directIds()).toEqual(['m1']);
  });
});

describe('latestEditAt — 목록 밖 원본의 고친 시각(라임이)', () => {
  const sealedEditBy = (by: string, target: string) =>
    sealNormalBody({
      authorId: by,
      kind: 'edit',
      targetId: target,
      quoteSenderId: by,
      inner: '8시',
    });

  it('1:1 — 작성자의 마지막 수정본 시각(봉인 수정본 포함), 못 보낸 수정본 · 남의 줄은 빼고, 없으면 null', async () => {
    await directDao.insertMessage(direct({ messageId: 'm1' }));
    expect(await latestEditAt('bob', 'm1', 'bob', false)).toBeNull();
    await directDao.insertMessage(
      direct({ messageId: 'e1', bodyText: editBy('bob', 'm1'), timestamp: 200 }),
    );
    await directDao.insertMessage(
      direct({ messageId: 'e2', bodyText: sealedEditBy('bob', 'm1'), timestamp: 300 }),
    );
    await directDao.insertMessage(
      direct({
        messageId: 'e-failed',
        bodyText: editBy('bob', 'm1'),
        timestamp: 400,
        status: 'failed',
      }),
    );
    await directDao.insertMessage(
      direct({
        messageId: 'e-mallory',
        senderId: 'mallory',
        bodyText: editBy('mallory', 'm1'),
        timestamp: 500,
      }),
    );
    expect(await latestEditAt('bob', 'm1', 'bob', false)).toBe(300);
  });

  it('그룹 — 방 저장소에서 같은 규칙', async () => {
    await groupDao.upsertGroupMeta({
      groupId: GROUP,
      groupName: 'G',
      ownerId: 'bob',
      memberIds: [],
    });
    await groupDao.insertMessage(group({ messageId: 'm1' }));
    expect(await latestEditAt(GROUP, 'm1', 'bob')).toBeNull();
    await groupDao.insertMessage(
      group({ messageId: 'e1', bodyText: editBy('bob', 'm1'), timestamp: 200 }),
    );
    await groupDao.insertMessage(
      group({
        messageId: 'e-carol',
        senderId: 'carol',
        bodyText: editBy('carol', 'm1'),
        timestamp: 300,
      }),
    );
    expect(await latestEditAt(GROUP, 'm1', 'bob')).toBe(200);
  });

  it('저장소가 안 열렸으면 던진다 — 안 고친 것으로 치지 않는다', async () => {
    useNormalSignalMessageStore.setState({ dao: null });
    await expect(latestEditAt('bob', 'm1', 'bob', false)).rejects.toThrow();
  });
});

describe('라임이 — 목록 밖 옛 줄 읽기 (2026-11-13)', () => {
  /** 암호 DB 처럼 이어지는 저장소 — 메모리 대체 저장소가 아니다(없으면 정말 지워진 것). */
  const persistentDirect = (dao: InMemoryNormalMessageDao) =>
    ({
      loadMessage: (id: string) => dao.loadMessage(id),
      findEditRowIds: (room: string, target: string, author: string, since?: number) =>
        dao.findEditRowIds(room, target, author, since),
    }) as unknown as NormalMessageDao;
  const persistentGroup = (dao: InMemoryNormalGroupMessageDao) =>
    ({
      loadMessage: (room: string, id: string) => dao.loadMessage(room, id),
      findEditRowIds: (room: string, target: string, author: string, since?: number) =>
        dao.findEditRowIds(room, target, author, since),
    }) as unknown as NormalGroupMessageDao;

  it('latestEditAt(since) — 원본 시각 앞의 줄은 보지 않는다(옛 줄마다 방 전체를 훑지 않게)', async () => {
    await directDao.insertMessage(
      direct({ messageId: 'e-old', bodyText: editBy('bob', 'm1'), timestamp: 90 }),
    );
    await directDao.insertMessage(direct({ messageId: 'm1' }));
    expect(await latestEditAt('bob', 'm1', 'bob', false, 100)).toBeNull();
    await directDao.insertMessage(
      direct({ messageId: 'e1', bodyText: editBy('bob', 'm1'), timestamp: 200 }),
    );
    expect(await latestEditAt('bob', 'm1', 'bob', false, 100)).toBe(200);

    await groupDao.insertMessage(
      group({ messageId: 'e-old', bodyText: editBy('bob', 'm1'), timestamp: 90 }),
    );
    await groupDao.insertMessage(group({ messageId: 'm1' }));
    expect(await latestEditAt(GROUP, 'm1', 'bob', true, 100)).toBeNull();
  });

  it('1:1 — 고친 시각을 같이 넘기고, 수정본은 원본 시각부터 찾는다', async () => {
    await directDao.insertMessage(direct({ messageId: 'm1', timestamp: 150 }));
    await directDao.insertMessage(
      direct({ messageId: 'e1', bodyText: editBy('bob', 'm1'), timestamp: 200 }),
    );
    const find = jest.spyOn(directDao, 'findEditRowIds');
    expect(await loadDirectRowWithEdit('m1')).toMatchObject({
      messageId: 'm1',
      bodyText: '7시',
      editedAt: 200,
    });
    expect(find).toHaveBeenCalledWith('bob', 'm1', 'bob', 150);
  });

  it('1:1 — 저장소에 없으면 null(지워졌다), 메모리 대체 저장소에 없으면 undefined(모른다 — 라임이가 잊지 않는다)', async () => {
    // 암호 DB 를 못 열어 메모리로 대신한 저장소 — 지난 실행의 메시지는 원래 여기 없다.
    expect(await loadDirectRowWithEdit('m-old')).toBeUndefined();
    useNormalSignalMessageStore.setState({ dao: persistentDirect(directDao) });
    expect(await loadDirectRowWithEdit('m-old')).toBeNull();
  });

  it('그룹 — 같은 규칙(고친 시각 · 원본 시각부터 · 메모리 대체 저장소는 모른다)', async () => {
    await groupDao.upsertGroupMeta({
      groupId: GROUP,
      groupName: 'G',
      ownerId: 'bob',
      memberIds: [],
    });
    await groupDao.insertMessage(group({ messageId: 'm1', timestamp: 150 }));
    await groupDao.insertMessage(
      group({ messageId: 'e1', bodyText: editBy('bob', 'm1'), timestamp: 200 }),
    );
    const find = jest.spyOn(groupDao, 'findEditRowIds');
    expect(await loadGroupRowWithEdit(GROUP, 'm1')).toMatchObject({
      messageId: 'm1',
      editedAt: 200,
    });
    expect(find).toHaveBeenCalledWith(GROUP, 'm1', 'bob', 150);

    expect(await loadGroupRowWithEdit(GROUP, 'm-old')).toBeUndefined();
    useNormalGroupStore.setState({ dao: persistentGroup(groupDao) });
    expect(await loadGroupRowWithEdit(GROUP, 'm-old')).toBeNull();
  });
});
