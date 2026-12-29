import { concatBytes, utf8ToBytes } from '@noble/ciphers/utils.js';

import { deriveEpochKey, type EpochContext } from '@/crypto/secret-epoch';
import {
  EpochMessages,
  type EpochBodySignal,
  type EpochMessageOptions,
} from '@/features/chats/epoch/epoch-messages';
import type {
  EpochMessageDatabase,
  EpochTransaction,
} from '@/features/chats/epoch/epoch-message-store';

/** Transaction staging imitates SQLCipher commit/rollback, including Signal state. */
class MemoryDatabase implements EpochMessageDatabase {
  records = new Map<string, string>();
  rejectPrefix: string | null = null;
  private closed = false;
  private queue: Promise<unknown> = Promise.resolve();
  transaction<T>(work: (tx: EpochTransaction) => Promise<T>): Promise<T> {
    const run = async () => {
      if (this.closed) throw new Error('database_closed');
      const staged = new Map(this.records);
      const tx: EpochTransaction = {
        get: async (key) => staged.get(key) ?? null,
        set: async (key, value) => {
          if (this.rejectPrefix && key.startsWith(this.rejectPrefix)) throw new Error('disk_full');
          staged.set(key, value);
        },
        remove: async (key) => {
          staged.delete(key);
        },
        list: async (prefix) =>
          [...staged]
            .filter(([key]) => key.startsWith(prefix))
            .map(([key, value]) => ({ key, value })),
      };
      const result = await work(tx);
      if (this.closed) throw new Error('database_closed');
      this.records = staged;
      return result;
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }
  async close(): Promise<void> {
    this.closed = true;
    await this.queue;
  }
  keys(prefix: string) {
    return [...this.records.keys()].filter((key) => key.startsWith(prefix));
  }
}

const root = new Uint8Array(32).fill(7);
const sentAt = 1710000000000n;

function fixture(userId: 'bob' | 'alice') {
  const database = new MemoryDatabase();
  let ready = true;
  const sent: Uint8Array[] = [];
  const signal: EpochBodySignal = {
    encrypt: jest.fn(async (tx, _header, body) => {
      const count = Number((await tx.get('signal:send')) ?? '0');
      await tx.set('signal:send', String(count + 1));
      return concatBytes(new Uint8Array([0xab]), body);
    }),
    decrypt: jest.fn(async (tx, _header, wire) => {
      if (wire[0] !== 0xab) throw new Error('signal_invalid');
      const count = Number((await tx.get('signal:receive')) ?? '0');
      await tx.set('signal:receive', String(count + 1));
      await tx.set('signal:prekey-consumed', '1');
      return wire.slice(1);
    }),
  };
  const sendWire = jest.fn(async (_recipient: string, wire: Uint8Array) => {
    sent.push(wire.slice());
  });
  const requestEpoch = jest.fn(async (_context: EpochContext) => undefined);
  const options: EpochMessageOptions = {
    userId,
    database,
    signal,
    isReady: () => ready,
    withRoomKey: <T>(_room: string, consume: (key: Uint8Array) => T) => consume(root),
    withRemoteEpochKey: <T>(context: EpochContext, consume: (key: Uint8Array) => T) => {
      const key = deriveEpochKey(root, context);
      try {
        return consume(key);
      } finally {
        key.fill(0);
      }
    },
    requestEpoch,
    sendWire,
  };
  const messages = new EpochMessages(options);
  return {
    messages,
    database,
    signal,
    sendWire,
    requestEpoch,
    sent,
    options,
    setReady: (value: boolean) => {
      ready = value;
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

describe('personal epoch message transactions', () => {
  it('sends, opens, reseals and reads history without repeating Signal decryption', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    const body = utf8ToBytes('비밀 본문');
    const messageId = await bob.messages.send('room', 'alice', 1, body, sentAt);
    expect(bob.database.keys('outbox:')).toHaveLength(0);
    expect(bob.database.keys('permission:')).toHaveLength(1);
    expect(bob.database.records.get('signal:send')).toBe('1');
    expect([...bob.database.records.values()].join('')).not.toContain('비밀 본문');
    await alice.messages.receive(bob.sent[0]);
    expect(alice.database.records.get('signal:receive')).toBe('1');
    expect(alice.database.records.get('signal:prekey-consumed')).toBe('1');
    expect(alice.database.keys('row:')).toHaveLength(1);
    const received = await alice.messages.read('room');
    expect(received[0].body).toEqual(body);
    expect(alice.signal.decrypt).toHaveBeenCalledTimes(1);
    expect(received[0].header.messageId).toHaveLength(16);
    expect(bob.database.keys('row:')[0]).toContain(messageId);
    expect((await bob.messages.read('room'))[0].body).toEqual(body);
    expect(bob.requestEpoch).not.toHaveBeenCalled();
  });

  it('rolls back Signal, local row, permission and outbox together on storage failure', async () => {
    const bob = fixture('bob');
    bob.database.rejectPrefix = 'outbox:';
    await expect(
      bob.messages.send('room', 'alice', 1, utf8ToBytes('body'), sentAt),
    ).rejects.toThrow('disk_full');
    expect(bob.database.records.size).toBe(0);
    expect(bob.sendWire).not.toHaveBeenCalled();
  });

  it('retries exact committed wire bytes after transport failure without advancing Signal again', async () => {
    const bob = fixture('bob');
    bob.sendWire.mockImplementationOnce(async (_peer, wire) => {
      bob.sent.push(wire.slice());
      throw new Error('offline');
    });
    await expect(
      bob.messages.send('room', 'alice', 1, utf8ToBytes('body'), sentAt),
    ).rejects.toThrow('offline');
    expect(bob.database.keys('outbox:')).toHaveLength(1);
    expect(bob.database.keys('row:')).toHaveLength(1);
    await bob.messages.retryOutbox();
    expect(bob.sent[1]).toEqual(bob.sent[0]);
    expect(bob.signal.encrypt).toHaveBeenCalledTimes(1);
    expect(bob.database.keys('outbox:')).toHaveLength(0);
  });

  it('persists received ciphertext while unavailable but never consumes a prekey or writes plaintext', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.messages.send('room', 'alice', 1, utf8ToBytes('body'), sentAt);
    alice.requestEpoch.mockRejectedValueOnce(new Error('author_offline'));
    await expect(alice.messages.receive(bob.sent[0])).rejects.toThrow('author_offline');
    expect(alice.database.keys('inbox:')).toHaveLength(1);
    expect(alice.database.keys('row:')).toHaveLength(0);
    expect(alice.signal.decrypt).not.toHaveBeenCalled();
    await alice.messages.receive(bob.sent[0]);
    expect(alice.database.records.get('signal:receive')).toBe('1');
  });

  it('rolls back receiver Signal/prekey changes if local reseal cannot be committed', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.messages.send('room', 'alice', 1, utf8ToBytes('body'), sentAt);
    alice.database.rejectPrefix = 'row:';
    await expect(alice.messages.receive(bob.sent[0])).rejects.toThrow('disk_full');
    expect(alice.database.keys('inbox:')).toHaveLength(1);
    expect(alice.database.records.get('signal:receive')).toBeUndefined();
    expect(alice.database.records.get('signal:prekey-consumed')).toBeUndefined();
    expect(alice.database.keys('row:')).toHaveLength(0);
    alice.database.rejectPrefix = null;
    await alice.messages.receive(bob.sent[0]);
    expect(alice.database.records.get('signal:receive')).toBe('1');
  });

  it('rejects inner context substitution and rolls back its Signal mutations', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.messages.send('room', 'alice', 1, utf8ToBytes('body'), sentAt);
    const original = alice.signal.decrypt;
    alice.signal.decrypt = jest.fn(async (tx, header, wire) => {
      const inner = await original(tx, header, wire);
      inner[0] ^= 1;
      return inner;
    });
    await expect(alice.messages.receive(bob.sent[0])).rejects.toThrow('context mismatch');
    expect(alice.database.records.get('signal:receive')).toBeUndefined();
    expect(alice.database.keys('row:')).toHaveLength(0);
  });

  it('ignores an already completed delivery without requesting another key or replaying Signal', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.messages.send('room', 'alice', 1, utf8ToBytes('body'), sentAt);
    await alice.messages.receive(bob.sent[0]);
    alice.requestEpoch.mockRejectedValue(new Error('author_offline'));
    await expect(alice.messages.receive(bob.sent[0])).resolves.toBeUndefined();
    expect(alice.requestEpoch).toHaveBeenCalledTimes(1);
    expect(alice.signal.decrypt).toHaveBeenCalledTimes(1);
  });

  it('rejects new sends into a closed epoch after clock rollback', async () => {
    const bob = fixture('bob');
    await bob.messages.send('room', 'alice', 1, utf8ToBytes('new'), sentAt + 300000n);
    await expect(bob.messages.send('room', 'alice', 1, utf8ToBytes('old'), sentAt)).rejects.toThrow(
      'epoch_clock_rollback',
    );
    expect(bob.signal.encrypt).toHaveBeenCalledTimes(1);
    expect(bob.database.keys('row:')).toHaveLength(1);
  });

  it('does not commit or send an encryption completed after module lock', async () => {
    const bob = fixture('bob');
    const pending = deferred<void>();
    const started = deferred<void>();
    const original = bob.signal.encrypt;
    bob.signal.encrypt = jest.fn(async (tx, header, body) => {
      const wire = await original(tx, header, body);
      started.resolve();
      await pending.promise;
      return wire;
    });
    const sending = bob.messages.send('room', 'alice', 1, utf8ToBytes('body'), sentAt);
    await started.promise;
    bob.messages.lock();
    pending.resolve();
    await expect(sending).rejects.toThrow('epoch_room_locked');
    expect(bob.database.records.size).toBe(0);
    expect(bob.sendWire).not.toHaveBeenCalled();
  });

  it('does not open a pending receive after lock, even if the module becomes ready again', async () => {
    const bob = fixture('bob');
    const alice = fixture('alice');
    await bob.messages.send('room', 'alice', 1, utf8ToBytes('body'), sentAt);
    const grant = deferred<void>();
    const requested = deferred<void>();
    alice.requestEpoch.mockImplementationOnce(async () => {
      requested.resolve();
      await grant.promise;
    });
    const receiving = alice.messages.receive(bob.sent[0]);
    await requested.promise;
    alice.messages.lock();
    grant.resolve();
    await expect(receiving).rejects.toThrow('epoch_room_locked');
    expect(alice.signal.decrypt).not.toHaveBeenCalled();
    expect(alice.database.keys('row:')).toHaveLength(0);
  });
});

it('requests an unavailable epoch only once when reading several messages from it', async () => {
  const bob = fixture('bob');
  const alice = fixture('alice');
  await bob.messages.send('room', 'alice', 1, utf8ToBytes('first'), sentAt);
  await bob.messages.send('room', 'alice', 1, utf8ToBytes('second'), sentAt + 1n);
  await alice.messages.receive(bob.sent[0]);
  await alice.messages.receive(bob.sent[1]);
  alice.requestEpoch.mockClear();
  alice.requestEpoch.mockRejectedValue(new Error('offline'));
  const rows = await alice.messages.read('room');
  expect(rows).toHaveLength(2);
  expect(rows.every((row) => row.body === null)).toBe(true);
  expect(alice.requestEpoch).toHaveBeenCalledTimes(1);
});

it('cached-only rendering never requests a missing key and still renders our own rows', async () => {
  const bob = fixture('bob');
  const alice = fixture('alice');
  await bob.messages.send('room', 'alice', 1, utf8ToBytes('peer'), sentAt);
  await alice.messages.receive(bob.sent[0]);
  await alice.messages.send('room', 'bob', 1, utf8ToBytes('own'), sentAt);
  alice.options.withRemoteEpochKey = () => {
    throw new Error('epoch_grant_required');
  };
  alice.requestEpoch.mockClear();
  const rows = await alice.messages.read('room', { requestMissingKeys: false });
  expect(alice.requestEpoch).not.toHaveBeenCalled();
  expect(rows.find((row) => row.header.authorId === 'bob')?.body).toBeNull();
  expect(rows.find((row) => row.header.authorId === 'alice')?.body).toEqual(utf8ToBytes('own'));
});

it('hydrates each distinct missing epoch once and refreshes after every acquired grant', async () => {
  const bob = fixture('bob');
  const alice = fixture('alice');
  for (const offset of [0n, 1n, 300_000n]) {
    await bob.messages.send('room', 'alice', 1, utf8ToBytes('peer'), sentAt + offset);
    await alice.messages.receive(bob.sent[bob.sent.length - 1]);
  }
  alice.options.withRemoteEpochKey = () => {
    throw new Error('epoch_grant_required');
  };
  alice.requestEpoch.mockClear();
  const refresh = jest.fn(async () => {});
  await alice.messages.requestReadKeys('room', refresh);
  expect(alice.requestEpoch).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('room deletion preserves another room and account-wide prekeys', async () => {
  const bob = fixture('bob');
  await bob.messages.send('room', 'alice', 1, utf8ToBytes('one'), sentAt);
  await bob.messages.send('other', 'alice', 1, utf8ToBytes('two'), sentAt);
  bob.database.records.set('epoch-prekey:retained', 'private');
  await bob.messages.deleteRoom('room');
  expect(bob.database.keys('row:')).toHaveLength(1);
  expect(bob.database.keys('row:')[0]).toContain('other');
  expect(bob.database.keys('permission:')).toHaveLength(1);
  expect(bob.database.records.get('epoch-prekey:retained')).toBe('private');
});
