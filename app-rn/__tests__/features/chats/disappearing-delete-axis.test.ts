/**
 * 사라지는 메시지 — **화면에서도** 사라져야 한다.
 *
 * ⚠️ 회귀 방어(2026-07-28 에뮬 실측): 10초를 걸고 보냈는데 14초 뒤에도 말풍선이
 * 그대로 있었다. DB row 는 지워졌는데 메모리 배열이 안 지워졌기 때문이다 —
 * `useNormalSignalMessageStore` 의 키는 일반 1:1 에서 **상대 user_id** 인데, 스레드는
 * **방 id(`r_...`)** 로 삭제를 요청한다. 키가 어긋나 배열에서 빠지지 않았고, 방을
 * 나갔다 들어와야 사라졌다.
 *
 * 이제 store 는 주어진 키에 없으면 전체 버킷에서 그 messageId 를 찾아 지운다.
 */

import { useNormalSignalMessageStore } from '@/features/chats/normal-signal-message-store-instance';
import type { NormalMessage } from '@/features/chats/normal-message-db';

const PEER = 'bob';
const ROOM = 'r_4336ebab';

function row(messageId: string): NormalMessage {
  return {
    messageId,
    conversationId: PEER,
    senderId: 'alice',
    recipientId: PEER,
    bodyText: '사라질 메시지',
    timestamp: 1_000,
    status: 'sent',
  };
}

/** DAO 스텁 — 삭제 호출만 기록한다(실제 SQLCipher 는 다른 스위트가 본다). */
function stubDao() {
  const deleted: string[] = [];
  return {
    deleted,
    dao: {
      insertMessage: async () => {},
      loadConversation: async () => [],
      loadAllConversationSummaries: async () => [],
      markConversationRead: async () => {},
      deleteConversation: async () => {},
      deleteMessage: async (messageId: string) => {
        deleted.push(messageId);
      },
      updateMessageStatus: async () => {},
    },
  };
}

beforeEach(() => {
  useNormalSignalMessageStore.setState({
    dao: null,
    messagesByConversation: new Map(),
    conversationSummaries: [],
  });
});

describe('사라지는 메시지 · 로컬 삭제', () => {
  it('방 id 로 지워도 상대 id 버킷의 말풍선이 사라진다', async () => {
    const { dao, deleted } = stubDao();
    useNormalSignalMessageStore.setState({
      dao: dao as never,
      messagesByConversation: new Map([[PEER, [row('m-1'), row('m-2')]]]),
    });

    // 스레드가 넘기는 키는 방 id — store 의 키(상대 id)와 다르다.
    await useNormalSignalMessageStore.getState().deleteMessage(ROOM, 'm-1');

    expect(deleted).toEqual(['m-1']);
    const left = useNormalSignalMessageStore.getState().messagesByConversation.get(PEER);
    expect(left?.map((m) => m.messageId)).toEqual(['m-2']);
  });

  it('키가 맞는 경우도 그대로 동작한다', async () => {
    const { dao } = stubDao();
    useNormalSignalMessageStore.setState({
      dao: dao as never,
      messagesByConversation: new Map([[PEER, [row('m-1')]]]),
    });

    await useNormalSignalMessageStore.getState().deleteMessage(PEER, 'm-1');

    expect(useNormalSignalMessageStore.getState().messagesByConversation.get(PEER)).toEqual([]);
  });

  it('없는 메시지를 지워도 다른 방은 건드리지 않는다', async () => {
    const { dao } = stubDao();
    useNormalSignalMessageStore.setState({
      dao: dao as never,
      messagesByConversation: new Map([
        [PEER, [row('m-1')]],
        ['carol', [row('m-9')]],
      ]),
    });

    await useNormalSignalMessageStore.getState().deleteMessage(ROOM, 'nope');

    expect(useNormalSignalMessageStore.getState().messagesByConversation.get('carol')).toHaveLength(
      1,
    );
    expect(useNormalSignalMessageStore.getState().messagesByConversation.get(PEER)).toHaveLength(1);
  });
});
