/**
 * 작성자가 다시 접속하면 못 연 비밀 메시지의 키를 다시 받아 본다 (2026-10-20).
 *
 * 작성자 앱이 꺼져 있을 때 온 첫 비밀 메시지는 키 요청이 `author_offline` 으로 실패하고,
 * 그 실패로는 서버에 둘의 관계 행이 안 생겨 이후 `author_online` 복구 신호도 오지 않았다.
 */
import { encodeCtDouble } from '@/crypto/normal/envelope';
import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import { createInMemoryCtDoublePendingStore } from '@/features/module/option-b/ct-double-pending-store';
import {
  onlinePeerFromPresence,
  pendingSecretKAuthorAxes,
} from '@/features/module/option-b/offline-peer-secret-lock';

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: { connected: false, send: () => {}, onType: () => () => {} },
}));

const KEY = new Uint8Array(32).fill(7);

function ctDouble(author: string, roomId: string | null): Uint8Array {
  return encodeCtDouble(KEY, author, new Uint8Array([1, 2, 3]), roomId).ctDouble;
}

describe('onlinePeerFromPresence', () => {
  it('다른 사람이 online 이 되면 그 사람 id', () => {
    expect(
      onlinePeerFromPresence({ type: 'presence_change', user: 'bob', status: 'online' }, 'me'),
    ).toBe('bob');
  });
  it('offline · 나 자신 · 모양이 틀린 프레임은 null', () => {
    expect(
      onlinePeerFromPresence({ type: 'presence_change', user: 'bob', status: 'offline' }, 'me'),
    ).toBeNull();
    expect(
      onlinePeerFromPresence({ type: 'presence_change', user: 'me', status: 'online' }, 'me'),
    ).toBeNull();
    expect(onlinePeerFromPresence({ nope: true }, 'me')).toBeNull();
  });
});

describe('pendingSecretKAuthorAxes', () => {
  it('그 작성자의 비밀 1:1 축(방 id · 옛 봉투는 나)만 모으고, 큐는 그대로 둔다', () => {
    const store = createInMemoryCtDoublePendingStore();
    const room = secretDirectRoomId('bob', 'me');
    store.enqueue({
      authorId: 'bob',
      ctDouble: ctDouble('bob', room),
      receiptId: 'r1',
      enqueuedAt: 1,
    });
    store.enqueue({
      authorId: 'bob',
      ctDouble: ctDouble('bob', room),
      receiptId: 'r2',
      enqueuedAt: 2,
    });
    store.enqueue({
      authorId: 'bob',
      ctDouble: ctDouble('bob', null),
      receiptId: 'r3',
      enqueuedAt: 3,
    });
    store.enqueue({
      authorId: 'bob',
      ctDouble: ctDouble('bob', null),
      receiptId: 'r4',
      enqueuedAt: 4,
      groupId: 'sg_x',
    });
    store.enqueue({
      authorId: 'carol',
      ctDouble: ctDouble('carol', null),
      receiptId: 'r5',
      enqueuedAt: 5,
    });

    expect(pendingSecretKAuthorAxes(store, 'bob', 'me').sort()).toEqual([room, 'me'].sort());
    expect(store.sizeByAuthor('bob')).toBe(4);
    expect(store.sizeByAuthor('carol')).toBe(1);
  });

  it('못 연 메시지가 없으면 아무것도 요청하지 않는다', () => {
    expect(pendingSecretKAuthorAxes(createInMemoryCtDoublePendingStore(), 'bob', 'me')).toEqual([]);
  });
});
