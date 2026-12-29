import { utf8ToBytes } from '@noble/ciphers/utils.js';

import { parseWire } from '@/crypto/secret-epoch';
import type { EpochRoomRuntime } from '@/features/chats/epoch-room-runtime';
import { createGroupEpochChat } from '@/features/chats/epoch/group-epoch-chat';
import type {
  EpochMessageDatabase,
  EpochTransaction,
} from '@/features/chats/epoch/epoch-message-store';

class MemoryDatabase implements EpochMessageDatabase {
  rows = new Map<string, string>();

  async transaction<T>(work: (tx: EpochTransaction) => Promise<T>): Promise<T> {
    const rows = new Map(this.rows);
    const result = await work({
      get: async (key) => rows.get(key) ?? null,
      set: async (key, value) => {
        rows.set(key, value);
      },
      remove: async (key) => {
        rows.delete(key);
      },
      list: async (prefix) =>
        [...rows].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    });
    this.rows = rows;
    return result;
  }

  async close(): Promise<void> {}
}

function fakeRooms(userId: string, rootByte: number): EpochRoomRuntime {
  const root = new Uint8Array(32).fill(rootByte);
  const scope = {
    accountId: userId,
    authorId: userId,
    moduleId: `${userId}-module`,
    roomId: 'sg_room',
  };
  return {
    service: {
      isUnlocked: () => true,
      withRoomKey: <T>(_scope: unknown, consume: (key: Uint8Array) => T) => consume(root),
      getMetadata: async () => ({ state: 'ready', secretVersion: 1 }),
      lock: jest.fn(),
    },
    scopeFor: async () => scope,
    setup: async () => undefined,
    unlock: async () => undefined,
    deleteRoom: async (_scope: unknown, cleanup: () => Promise<void>) => cleanup(),
  } as unknown as EpochRoomRuntime;
}

type GroupChat = ReturnType<typeof createGroupEpochChat>;

function linkedChats() {
  const chats = new Map<string, GroupChat>();
  const create = (userId: string, rootByte: number) => {
    const database = new MemoryDatabase();
    const chat = createGroupEpochChat({
      userId,
      database,
      rooms: fakeRooms(userId, rootByte),
      control: {
        request: async (peer, payload) => ({
          senderId: peer,
          payload: await chats.get(peer)!.handleControl(userId, payload),
        }),
      },
      isReady: () => true,
      preparePeer: async () => undefined,
      monotonicNow: () => 0,
      onLock: jest.fn(),
    });
    chats.set(userId, chat);
    return { chat, database };
  };
  return { chats, create };
}

describe('group epoch composition', () => {
  it('delivers only a recipient-specific epoch and re-seals the received body locally', async () => {
    const linked = linkedChats();
    const alice = linked.create('alice', 7);
    const bob = linked.create('bob', 11);
    await alice.chat.open('sg_room', 'pw', 1n, ['alice', 'bob'], 'pw');
    await bob.chat.open('sg_room', 'pw', 1n, ['alice', 'bob'], 'pw');

    const messageId = new Uint8Array(16).fill(3);
    const common = alice.chat.createCommonHeader('sg_room', 1_710_000_000_000n, messageId);
    const frame = await alice.chat.sealWire({
      roomId: 'sg_room',
      recipientId: 'bob',
      membershipEpoch: common.membershipEpoch,
      secretVersion: common.secretVersion,
      sentAtMs: common.sentAtMs,
      messageId,
      sealedSender: utf8ToBytes('sender-key ciphertext'),
    });

    const opened = await bob.chat.openWire(frame);
    expect(opened.sealedSender).toEqual(utf8ToBytes('sender-key ciphertext'));
    const local = await bob.chat.sealLocal(opened.header, utf8ToBytes('hello group'));
    expect(local.nonce).not.toEqual(parseWire(frame).nonce);
    expect(await bob.chat.openLocal(opened.header, local)).toEqual(utf8ToBytes('hello group'));

    alice.chat.close();
    bob.chat.close();
  });

  it('denies an old recipient after membership changes', async () => {
    const linked = linkedChats();
    const alice = linked.create('alice', 7);
    const bob = linked.create('bob', 11);
    await alice.chat.open('sg_room', 'pw', 1n, ['alice', 'bob'], 'pw');
    await bob.chat.open('sg_room', 'pw', 1n, ['alice', 'bob'], 'pw');
    const messageId = new Uint8Array(16).fill(4);
    const common = alice.chat.createCommonHeader('sg_room', 1_710_000_000_000n, messageId);
    const frame = await alice.chat.sealWire({
      roomId: 'sg_room',
      recipientId: 'bob',
      membershipEpoch: 1n,
      secretVersion: common.secretVersion,
      sentAtMs: common.sentAtMs,
      messageId,
      sealedSender: utf8ToBytes('old ciphertext'),
    });

    alice.chat.updateMembership('sg_room', 2n, ['alice']);
    await expect(bob.chat.openWire(frame)).rejects.toThrow('group_epoch_not_member');

    alice.chat.close();
    bob.chat.close();
  });

  it('retries the exact queued recipient frame once and removes it after success', async () => {
    const linked = linkedChats();
    const alice = linked.create('alice', 7);
    linked.create('bob', 11);
    await alice.chat.open('sg_room', 'pw', 1n, ['alice', 'bob'], 'pw');
    const messageId = new Uint8Array(16).fill(5);
    const common = alice.chat.createCommonHeader('sg_room', 1_710_000_000_000n, messageId);
    const frame = await alice.chat.sealWire({
      roomId: 'sg_room',
      recipientId: 'bob',
      membershipEpoch: 1n,
      secretVersion: common.secretVersion,
      sentAtMs: common.sentAtMs,
      messageId,
      sealedSender: utf8ToBytes('fixed ciphertext'),
    });
    await alice.chat.queueWires([frame]);
    const send = jest.fn(async () => undefined);

    expect(await alice.chat.retryOutbox('sg_room', '05'.repeat(16), send)).toBe(1);
    expect(send).toHaveBeenCalledWith('bob', frame);
    expect(await alice.chat.retryOutbox('sg_room', '05'.repeat(16), send)).toBe(0);

    for (const chat of linked.chats.values()) chat.close();
  });
});
