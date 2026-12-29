import { concatBytes, utf8ToBytes } from '@noble/ciphers/utils.js';

import type { EpochRoomKeys, EpochRoomScope } from '@/features/chats/epoch-room-keys';
import { lockEpochSessions, revokeEpochAuthor } from '@/features/chats/epoch/epoch-lifecycle';
import type {
  EpochMessageDatabase,
  EpochTransaction,
} from '@/features/chats/epoch/epoch-message-store';
import type { EpochBodySignal } from '@/features/chats/epoch/epoch-messages';
import { createPersonalEpochChat } from '@/features/chats/epoch/personal-epoch-chat';

class MemoryDatabase implements EpochMessageDatabase {
  rows = new Map<string, string>();
  closed = false;
  private queue: Promise<unknown> = Promise.resolve();
  transaction<T>(action: (tx: EpochTransaction) => Promise<T>): Promise<T> {
    const run = async () => {
      if (this.closed) throw new Error('closed');
      const rows = new Map(this.rows);
      const value = await action({
        get: async (key) => rows.get(key) ?? null,
        set: async (key, value) => {
          rows.set(key, value);
        },
        remove: async (key) => {
          rows.delete(key);
        },
        list: async (prefix) =>
          [...rows]
            .filter(([key]) => key.startsWith(prefix))
            .map(([key, value]) => ({ key, value })),
      });
      this.rows = rows;
      return value;
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }
  async close() {
    this.closed = true;
    await this.queue;
  }
}

type Chat = ReturnType<typeof createPersonalEpochChat>;
interface Peer {
  chat: Chat;
  viewId: string;
}
const peers = new Map<string, Peer>();
const cleanup: Chat[] = [];
const time = 1710000000000n;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

function fixture(userId: string) {
  const database = new MemoryDatabase();
  const scope: EpochRoomScope = {
    authorId: userId,
    accountId: `${userId}-account`,
    moduleId: `${userId}-module`,
    roomId: 'room',
  };
  let root: Uint8Array | null = new Uint8Array(32).fill(userId === 'alice' ? 3 : 7);
  const rootReference = root;
  const lockRoot = jest.fn(() => {
    root?.fill(0);
    root = null;
  });
  const roomKeys: EpochRoomKeys = {
    setup: jest.fn(async () => {
      throw new Error('unexpected_setup');
    }),
    unlock: jest.fn(async () => {
      root = new Uint8Array(32).fill(userId === 'alice' ? 3 : 7);
    }),
    destroy: jest.fn(async () => undefined),
    completeDeletion: jest.fn(async () => undefined),
    lock: lockRoot,
    flushAll: lockRoot,
    isUnlocked: (wanted) => wanted.authorId === userId && root !== null,
    getMetadata: jest.fn(async () => null),
    listPendingDeletions: jest.fn(async () => []),
    withRoomKey: <T>(_scope: EpochRoomScope, consume: (key: Uint8Array) => T): T => {
      if (root === null) throw new Error('locked');
      return consume(root);
    },
  };
  const bodySignal: EpochBodySignal = {
    encrypt: jest.fn(async (tx, _header, body) => {
      await tx.set('signal:send', '1');
      return concatBytes(new Uint8Array([123]), body);
    }),
    decrypt: jest.fn(async (tx, _header, wire) => {
      if (wire[0] !== 123) throw new Error('signal_invalid');
      await tx.set('signal:receive', '1');
      return wire.slice(1);
    }),
  };
  const request = jest.fn(async (peerId: string, payload: unknown) => {
    const peer = peers.get(peerId);
    if (!peer) throw new Error('epoch_control_contract_unavailable');
    return { senderId: peerId, payload: await peer.chat.handleControl(userId, payload) };
  });
  const authorSession = jest.fn(async (peerId: string) => {
    const peer = peers.get(peerId);
    if (!peer) throw new Error('epoch_session_contract_unavailable');
    return peer.viewId;
  });
  const frames: Uint8Array[] = [];
  const sendWire = jest.fn(async (_peerId: string, frame: Uint8Array) => {
    frames.push(frame.slice());
  });
  const onInvalidate = jest.fn();
  const clearControlState = jest.fn();
  const chat = createPersonalEpochChat({
    userId,
    roomKeys,
    database,
    bodySignal,
    control: { request },
    authorSession,
    recipientAllowed: async () => true,
    sendWire,
    monotonicNow: () => Date.now(),
    onInvalidate,
    clearControlState,
  });
  const viewId = chat.enter(scope);
  peers.set(userId, { chat, viewId });
  cleanup.push(chat);
  return {
    chat,
    database,
    scope,
    rootReference,
    roomKeys,
    frames,
    bodySignal,
    request,
    authorSession,
    sendWire,
    onInvalidate,
    clearControlState,
  };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(0);
});
afterEach(async () => {
  for (const chat of cleanup.splice(0)) await chat.close();
  peers.clear();
  jest.useRealTimers();
});

describe('personal epoch composition lifecycle', () => {
  it('coalesces concurrent author-view lookups across different epochs', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.chat.messages.send('room', 'alice', 1, utf8ToBytes('first'), time);
    await bob.chat.messages.send('room', 'alice', 1, utf8ToBytes('second'), time + 300_000n);
    const lookup = deferred<string>();
    const started = deferred<void>();
    alice.authorSession.mockImplementation(async () => {
      started.resolve();
      return lookup.promise;
    });
    const receives = Promise.all(bob.frames.map((frame) => alice.chat.messages.receive(frame)));
    await started.promise;
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(alice.authorSession).toHaveBeenCalledTimes(1);
    lookup.resolve(peers.get('bob')!.viewId);
    await receives;
    expect((await alice.chat.messages.read('room')).map((row) => row.body)).toEqual([
      utf8ToBytes('first'),
      utf8ToBytes('second'),
    ]);
  });

  it('bounds timeout waits across historical epochs and recovers after the peer retry interval', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.chat.messages.send('room', 'alice', 1, utf8ToBytes('first'), time);
    await bob.chat.messages.send('room', 'alice', 1, utf8ToBytes('second'), time + 300_000n);
    await alice.chat.messages.receive(bob.frames[0]);
    await alice.chat.messages.receive(bob.frames[1]);
    revokeEpochAuthor('bob', 'room');
    const normalLookup = alice.authorSession.getMockImplementation()!;
    alice.authorSession.mockClear();
    alice.authorSession.mockRejectedValue(new Error('epoch_control_timeout'));
    const locked = await alice.chat.messages.read('room');
    expect(locked.every((row) => row.body === null)).toBe(true);
    expect(alice.authorSession).toHaveBeenCalledTimes(1);
    await alice.chat.messages.read('room');
    expect(alice.authorSession).toHaveBeenCalledTimes(1);
    alice.authorSession.mockImplementation(normalLookup);
    await jest.advanceTimersByTimeAsync(5000);
    const recovered = await alice.chat.messages.read('room');
    expect(recovered.map((row) => row.body)).toEqual([utf8ToBytes('first'), utf8ToBytes('second')]);
  });

  it('a new view does not inherit a previous view timeout cooldown', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.chat.messages.send('room', 'alice', 1, utf8ToBytes('secret'), time);
    alice.authorSession.mockRejectedValueOnce(new Error('epoch_control_timeout'));
    await expect(alice.chat.messages.receive(bob.frames[0])).rejects.toThrow(
      'epoch_control_timeout',
    );
    alice.chat.leave('room');
    await alice.roomKeys.unlock(alice.scope, 'password');
    alice.chat.enter(alice.scope);
    await expect(alice.chat.messages.receive(bob.frames[0])).resolves.toBeUndefined();
    expect(alice.authorSession).toHaveBeenCalledTimes(2);
  });

  it('revokes only the remote author plaintext while retaining the reader own messages', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.chat.messages.send('room', 'alice', 1, utf8ToBytes('Bob message'), time);
    await alice.chat.messages.receive(bob.frames[0]);
    await alice.chat.messages.send('room', 'bob', 1, utf8ToBytes('Alice own message'), time);
    const visible = await alice.chat.messages.read('room');
    const fromBob = visible.find((row) => row.header.authorId === 'bob')!.body!;
    const own = visible.find((row) => row.header.authorId === 'alice')!.body!;
    expect(fromBob).toEqual(utf8ToBytes('Bob message'));
    revokeEpochAuthor('bob', 'room');
    expect(fromBob).toEqual(new Uint8Array(fromBob.length));
    expect(own).toEqual(utf8ToBytes('Alice own message'));
    expect(alice.roomKeys.isUnlocked(alice.scope)).toBe(true);
    expect(alice.onInvalidate).toHaveBeenCalledWith('bob', 'room');
  });

  it('lease expiry zeroizes retained remote plaintext while own messages remain readable', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.chat.messages.send('room', 'alice', 1, utf8ToBytes('Bob secret'), time);
    await alice.chat.messages.receive(bob.frames[0]);
    await alice.chat.messages.send('room', 'bob', 1, utf8ToBytes('Own secret'), time);
    const visible = await alice.chat.messages.read('room');
    const remote = visible.find((row) => row.header.authorId === 'bob')!.body!;
    const own = visible.find((row) => row.header.authorId === 'alice')!.body!;
    expect(alice.authorSession).toHaveBeenCalledTimes(1);
    expect(alice.request).toHaveBeenCalledTimes(1);
    // Failed renewal must never extend the original monotonic deadline.
    alice.request.mockRejectedValue(new Error('author_disconnected'));
    await jest.advanceTimersByTimeAsync(15000);
    expect(remote).toEqual(new Uint8Array(remote.length));
    expect(own).toEqual(utf8ToBytes('Own secret'));
    expect(alice.roomKeys.isUnlocked(alice.scope)).toBe(true);
    expect(alice.onInvalidate).toHaveBeenCalledWith('bob', 'room');
  });

  it('global module lock wipes roots, rendered plaintext and live control state before another send', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.chat.messages.send('room', 'alice', 1, utf8ToBytes('secret'), time);
    await alice.chat.messages.receive(bob.frames[0]);
    const retained = (await alice.chat.messages.read('room'))[0].body!;
    lockEpochSessions();
    expect(retained).toEqual(new Uint8Array(retained.length));
    expect(alice.rootReference).toEqual(new Uint8Array(32));
    expect(bob.rootReference).toEqual(new Uint8Array(32));
    expect(alice.roomKeys.isUnlocked(alice.scope)).toBe(false);
    expect(alice.clearControlState).toHaveBeenCalledTimes(1);
    expect(() => alice.chat.enter(alice.scope)).toThrow('epoch_room_locked');
    await expect(
      alice.chat.messages.send('room', 'bob', 1, utf8ToBytes('blocked'), time),
    ).rejects.toThrow('epoch_room_locked');
    expect(alice.sendWire).not.toHaveBeenCalled();
  });

  it('leave invalidates a pending author-session lookup even after the same room reopens', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.chat.messages.send('room', 'alice', 1, utf8ToBytes('secret'), time);
    const waiting = deferred<string>();
    const started = deferred<void>();
    alice.authorSession.mockImplementationOnce(async () => {
      started.resolve();
      return waiting.promise;
    });
    const receiving = alice.chat.messages.receive(bob.frames[0]);
    await started.promise;
    alice.chat.leave('room');
    await alice.roomKeys.unlock(alice.scope, 'password');
    const newView = alice.chat.enter(alice.scope);
    expect(newView).not.toBe(peers.get('alice')!.viewId);
    waiting.resolve(peers.get('bob')!.viewId);
    await expect(receiving).rejects.toThrow('epoch_view_changed');
    expect(alice.request).not.toHaveBeenCalled();
    expect(alice.bodySignal.decrypt).not.toHaveBeenCalled();
    expect([...alice.database.rows.keys()].filter((key) => key.startsWith('row:'))).toHaveLength(0);
    expect(alice.clearControlState).toHaveBeenCalledTimes(1);
  });

  it('leave invalidates an outstanding grant and rejects a late valid response', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.chat.messages.send('room', 'alice', 1, utf8ToBytes('secret'), time);
    const waiting = deferred<{ senderId: string; payload: unknown }>();
    const started = deferred<void>();
    const transport = alice.request.getMockImplementation()!;
    let response!: { senderId: string; payload: unknown };
    alice.request.mockImplementationOnce(async (peer, payload) => {
      response = await transport(peer, payload);
      started.resolve();
      return waiting.promise;
    });
    const receiving = alice.chat.messages.receive(bob.frames[0]);
    await started.promise;
    alice.chat.leave('room');
    await alice.roomKeys.unlock(alice.scope, 'password');
    alice.chat.enter(alice.scope);
    waiting.resolve(response);
    await expect(receiving).rejects.toThrow('epoch_grant_expired');
    expect(alice.bodySignal.decrypt).not.toHaveBeenCalled();
  });

  it('fails closed when a dedicated control contract is unavailable, preserving only inbox ciphertext', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.chat.messages.send('room', 'alice', 1, utf8ToBytes('secret'), time);
    alice.request.mockRejectedValue(new Error('epoch_control_contract_unavailable'));
    await expect(alice.chat.messages.receive(bob.frames[0])).rejects.toThrow(
      'epoch_control_contract_unavailable',
    );
    expect(alice.request).toHaveBeenCalledTimes(1);
    expect(alice.bodySignal.decrypt).not.toHaveBeenCalled();
    expect(alice.roomKeys.setup).not.toHaveBeenCalled();
    expect(alice.roomKeys.unlock).not.toHaveBeenCalled();
    expect([...alice.database.rows.keys()]).toEqual([expect.stringMatching(/^inbox:/)]);
    expect(alice.sendWire).not.toHaveBeenCalled();
  });

  it('fails closed on missing dedicated body transport instead of producing a legacy message', async () => {
    const alice = fixture('alice');
    const encrypt = jest.mocked(alice.bodySignal.encrypt);
    encrypt.mockRejectedValue(new Error('epoch_body_contract_unavailable'));
    await expect(
      alice.chat.messages.send('room', 'bob', 1, utf8ToBytes('secret'), time),
    ).rejects.toThrow('epoch_body_contract_unavailable');
    expect(alice.database.rows.size).toBe(0);
    expect(alice.sendWire).not.toHaveBeenCalled();
    expect(alice.request).not.toHaveBeenCalled();
  });

  it('close synchronously locks retained data, disposes the database, and unregisters lifecycle callbacks', async () => {
    const alice = fixture('alice');
    await alice.chat.messages.send('room', 'bob', 1, utf8ToBytes('secret'), time);
    const retained = (await alice.chat.messages.read('room'))[0].body!;
    await alice.chat.close();
    expect(retained).toEqual(new Uint8Array(retained.length));
    expect(alice.rootReference).toEqual(new Uint8Array(32));
    expect(alice.database.closed).toBe(true);
    const invalidations = alice.onInvalidate.mock.calls.length;
    lockEpochSessions();
    revokeEpochAuthor('bob');
    expect(alice.onInvalidate).toHaveBeenCalledTimes(invalidations);
    expect(() => alice.chat.enter(alice.scope)).toThrow('epoch_room_locked');
  });
});
