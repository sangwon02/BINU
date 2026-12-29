import { randomBytes } from '@/crypto/normal/primitives';
import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import { toBase64 } from '@/crypto/encoding';
import { createEpochBodyPrekeys } from '@/features/chats/epoch/epoch-body-prekeys';
import {
  createEpochChatRuntime,
  type EpochChatRuntime,
} from '@/features/chats/epoch/epoch-chat-runtime';
import type {
  EpochChatApi,
  EpochQueuedMessage,
  EpochRelayOptions,
} from '@/features/chats/epoch/epoch-chat-network';
import type { EpochRoomRuntime } from '@/features/chats/epoch-room-runtime';
import type { EpochRoomMetadata, EpochRoomScope } from '@/features/chats/epoch-room-keys';
import type {
  EpochMessageDatabase,
  EpochTransaction,
} from '@/features/chats/epoch/epoch-message-store';
import type {
  EpochPrekeyApi,
  EpochPrekeyBundle,
  EpochPrekeyUpload,
} from '@/features/chats/epoch/epoch-prekey-api';

jest.mock('@/features/chats/epoch-room-runtime', () => ({
  createEpochRoomRuntime: jest.fn(() => {
    throw new Error('inject room/BLE boundary');
  }),
}));

const ROOM = 'se_123456789012345678901234567890ab';
function memoryDatabase() {
  let records = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();
  const db: EpochMessageDatabase = {
    transaction<T>(work: (tx: EpochTransaction) => Promise<T>): Promise<T> {
      const operation = queue.then(async () => {
        const staged = new Map(records);
        const result = await work({
          get: async (key) => staged.get(key) ?? null,
          set: async (key, value) => {
            staged.set(key, value);
          },
          remove: async (key) => {
            staged.delete(key);
          },
          list: async (prefix) =>
            [...staged]
              .filter(([key]) => key.startsWith(prefix))
              .map(([key, value]) => ({ key, value })),
        });
        records = staged;
        return result;
      });
      queue = operation.catch(() => undefined);
      return operation;
    },
    close: async () => {},
  };
  return { db, records: () => new Map(records) };
}
/** Only the already-tested password/BLE boundary is simulated. All epoch KDF/AES and Signal
 * prekey generation, X3DH, Double Ratchet, envelopes, leases and local resealing are real. */
function roomBoundary(user: string): EpochRoomRuntime {
  const persistedRoot = randomBytes(32);
  let root: Uint8Array | null = null;
  const scope: EpochRoomScope = {
    accountId: user,
    authorId: user,
    moduleId: `module-${user}`,
    roomId: ROOM,
  };
  let metadata: EpochRoomMetadata | null = null;
  const unlock = async () => {
    root = persistedRoot.slice();
  };
  const lock = () => {
    root?.fill(0);
    root = null;
  };
  const setup = async () => {
    metadata = {
      profile: 'binu-chat-epoch-v1',
      scope,
      state: 'ready',
      secretVersion: 1,
      passwordSalt: toBase64(randomBytes(16)),
      kdf: { algorithm: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1 },
      passwordCheck: { nonce: toBase64(randomBytes(12)), ciphertext: toBase64(randomBytes(32)) },
    };
    await unlock();
  };
  const service: EpochRoomRuntime['service'] = {
    setup,
    unlock,
    lock,
    flushAll: lock,
    getMetadata: async () => metadata,
    isUnlocked: (candidate) =>
      candidate.roomId === ROOM && candidate.authorId === user && root !== null,
    withRoomKey: <T>(_scope: EpochRoomScope, consume: (key: Uint8Array) => T): T => {
      if (!root) throw new Error('epoch_room_locked');
      return consume(root);
    },
    destroy: async () => {
      lock();
      if (metadata) metadata.state = 'deleted';
    },
    completeDeletion: async () => {
      if (metadata) metadata.localCleanupComplete = true;
    },
    listPendingDeletions: async () => [],
  };
  return {
    service,
    scopeFor: async (roomId) => ({ ...scope, roomId }),
    setup,
    unlock,
    start: () => {},
    stop: lock,
    beforeLock: lock,
    deleteRoom: async (target, cleanup) => {
      await service.destroy(target);
      await cleanup(target);
      await service.completeDeletion(target);
    },
    retryPendingDeletions: async () => {},
    setAccountSecretProvider: () => {},
    hasAccountSecretProvider: () => true,
  };
}
async function environment() {
  const users = ['alice', 'bob'] as const;
  const identities = {
    alice: await MockIdentityKeyProvider.generate(),
    bob: await MockIdentityKeyProvider.generate(),
  };
  const uploads = new Map<string, EpochPrekeyUpload>();
  const publicOpks = new Map<string, Map<number, EpochPrekeyUpload['one_time_prekeys'][number]>>();
  const usedOpks = new Map<string, Set<number>>();
  const claims = new Map<string, EpochPrekeyBundle>();
  const claimed = jest.fn();
  const prekeyApi = (user: string): EpochPrekeyApi => {
    const inventory = async () => ({
      profile: 'binu-chat-epoch-v1' as const,
      user_id: user,
      identity_pub_base64: toBase64(
        await identities[user as keyof typeof identities].identityPub(),
      ),
      signed_prekey_id: uploads.get(user)?.signed_prekey.key_id ?? null,
      one_time_count: publicOpks.get(user)?.size ?? 0,
    });
    return {
      inventory,
      upload: async (input) => {
        uploads.set(user, structuredClone(input));
        const keys = publicOpks.get(user) ?? new Map();
        const seen = usedOpks.get(user) ?? new Set();
        for (const opk of input.one_time_prekeys)
          if (!seen.has(opk.key_id)) {
            keys.set(opk.key_id, opk);
            seen.add(opk.key_id);
          }
        publicOpks.set(user, keys);
        usedOpks.set(user, seen);
        return inventory();
      },
      claim: async (peer, input) => {
        const axis = `${user}:${peer}:${input.request_id}`;
        const prior = claims.get(axis);
        if (prior) return structuredClone(prior);
        const upload = uploads.get(peer);
        const keys = publicOpks.get(peer);
        const opk = keys?.values().next().value;
        if (!upload || !keys || !opk) throw new Error('missing live published body prekeys');
        keys.delete(opk.key_id);
        claimed(user, peer, opk.key_id);
        const result: EpochPrekeyBundle = {
          ...input,
          profile: 'binu-chat-epoch-v1',
          user_id: peer,
          identity_pub_base64: upload.identity_pub_base64,
          signed_prekey: upload.signed_prekey,
          one_time_prekey: opk,
        };
        claims.set(axis, result);
        return structuredClone(result);
      },
    };
  };
  const relayListeners = new Map<string, (sender: string, payload: unknown) => void>();
  const relayOptions = new Map<string, EpochRelayOptions>();
  const queues = new Map<string, EpochQueuedMessage[]>();
  const controlFrames: unknown[] = [];
  const bodyFrames: EpochQueuedMessage[] = [];
  const acknowledged = jest.fn();
  const ready = { alice: true, bob: true };
  const dbs = { alice: memoryDatabase(), bob: memoryDatabase() };
  const runtimes = {} as Record<'alice' | 'bob', EpochChatRuntime>;
  for (const user of users) {
    const api: EpochChatApi = {
      send: async (peer, room, delivery, frame) => {
        const message: EpochQueuedMessage = {
          receipt_id: `${user}-${delivery}`,
          sender_id: user,
          room_id: room,
          delivery_id: delivery,
          envelope_base64: frame,
        };
        const queue = queues.get(peer) ?? [];
        if (!queue.some((m) => m.receipt_id === message.receipt_id)) queue.push(message);
        queues.set(peer, queue);
        bodyFrames.push(message);
      },
      pending: async () => [...(queues.get(user) ?? [])],
      acknowledge: async (receipt) => {
        // ACK must only happen after a durable receive row and Signal update exist.
        expect(
          [...dbs[user].records().keys()].some((key) => key.startsWith('epoch-body-session:')),
        ).toBe(true);
        acknowledged(user, receipt);
        queues.set(
          user,
          (queues.get(user) ?? []).filter((m) => m.receipt_id !== receipt),
        );
      },
    };
    runtimes[user] = createEpochChatRuntime({
      userId: user,
      token: user,
      database: dbs[user].db,
      identityProvider: identities[user],
      identityLookup: async (peer) =>
        peer === 'alice' || peer === 'bob' ? identities[peer].identityPub() : null,
      api,
      isReady: () => ready[user],
      peerFor: (room) => (room === ROOM ? (user === 'alice' ? 'bob' : 'alice') : null),
      noteIncoming: jest.fn(),
      removeRecord: jest.fn(),
      roomRuntime: roomBoundary(user),
      prekeysFactory: (options) => createEpochBodyPrekeys({ ...options, api: prekeyApi(user) }),
      relayFactory: (options) => {
        relayOptions.set(user, options);
        return {
          isReady: () => ready[user],
          start: () => {},
          send: async (peer, payload) => {
            if (!ready[user] || !ready[peer as keyof typeof ready]) throw new Error('offline');
            controlFrames.push(structuredClone(payload));
            queueMicrotask(() => relayListeners.get(peer)?.(user, structuredClone(payload)));
          },
          subscribe: (handler) => {
            relayListeners.set(user, handler);
            return () => {
              relayListeners.delete(user);
            };
          },
          close: () => {
            relayListeners.delete(user);
          },
        };
      },
    });
  }
  return {
    ...runtimes,
    dbs,
    controlFrames,
    bodyFrames,
    claimed,
    acknowledged,
    ready,
    relayOptions,
    queued: (user: string) => queues.get(user) ?? [],
    close: async () => {
      await Promise.all(users.map((user) => runtimes[user].close()));
    },
  };
}

describe('two real personal epoch chat runtimes', () => {
  let env: Awaited<ReturnType<typeof environment>>;
  beforeEach(async () => {
    env = await environment();
  });
  afterEach(async () => {
    await env.close();
  });
  async function openBoth() {
    await Promise.all([env.alice.enter(ROOM, 'bob'), env.bob.enter(ROOM, 'alice')]);
    expect(env.alice.getSnapshot().error).toBeNull();
    expect(env.alice.getSnapshot().phase).toBe('setup');
    expect(env.bob.getSnapshot().phase).toBe('setup');
    await Promise.all([
      env.alice.setup('password', 'password'),
      env.bob.setup('password', 'password'),
    ]);
    expect(env.alice.getSnapshot().phase).toBe('open');
    expect(env.bob.getSnapshot().phase).toBe('open');
  }
  it('sends both ways using actual body/control Signal, acknowledges durable receive, and reseals history', async () => {
    await openBoth();
    await env.alice.send('Alice secret message');
    await env.bob.retry();
    expect(env.bob.getSnapshot().messages.map((m) => m.text)).toContain('Alice secret message');
    await env.bob.send('Bob secret reply');
    await env.alice.retry();
    expect(env.alice.getSnapshot().messages.map((m) => m.text)).toEqual([
      'Alice secret message',
      'Bob secret reply',
    ]);
    expect(env.acknowledged).toHaveBeenCalledTimes(2);
    expect(env.claimed).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(env.bodyFrames)).not.toContain('secret message');
    expect(JSON.stringify(env.controlFrames)).not.toContain('epoch_key_request');
    for (const database of Object.values(env.dbs)) {
      expect(JSON.stringify([...database.records()])).not.toContain('Alice secret message');
      expect([...database.records().keys()].some((key) => key.includes('control'))).toBe(false);
    }
  });
  it('reopens local history using a fresh epoch grant without replaying body Signal or claiming another OPK', async () => {
    await openBoth();
    await env.bob.send('history survives resealing');
    await env.alice.retry();
    const before = [...env.dbs.alice.records()].filter(([key]) =>
      key.startsWith('epoch-body-session:'),
    );
    env.alice.lock();
    expect(env.alice.getSnapshot().messages).toEqual([]);
    await env.alice.unlock('password');
    // Entry renders the local row immediately, then acquires the new view-bound grant.
    expect(env.alice.getSnapshot().phase).toBe('open');
    expect(env.alice.getSnapshot().messages[0].text).toBeNull();
    await env.alice.retry();
    expect(env.alice.getSnapshot().messages.map((m) => m.text)).toEqual([
      'history survives resealing',
    ]);
    expect(
      [...env.dbs.alice.records()].filter(([key]) => key.startsWith('epoch-body-session:')),
    ).toEqual(before);
    expect(env.claimed).toHaveBeenCalledTimes(1);
  });
  it("locks peer plaintext on an offline event while preserving the owner's own text", async () => {
    await openBoth();
    await env.alice.send('own text');
    await env.bob.retry();
    await env.bob.send('peer text');
    await env.alice.retry();
    env.ready.bob = false;
    env.relayOptions.get('alice')!.onPeerOffline('bob');
    expect(env.alice.getSnapshot().messages.find((m) => m.authorId === 'bob')?.text).toBeNull();
    expect(env.alice.getSnapshot().messages.find((m) => m.authorId === 'alice')?.text).toBe(
      'own text',
    );
  });
  it('allows re-entry and an outgoing send while the other secret view is locked', async () => {
    await openBoth();
    await env.alice.send('own history');
    await env.bob.retry();
    await env.bob.send('peer history');
    await env.alice.retry();
    env.bob.lock();
    env.alice.lock();
    await env.alice.unlock('password');
    expect(env.alice.getSnapshot()).toMatchObject({ phase: 'open', busy: false });
    expect(env.alice.getSnapshot().messages.map((m) => m.text)).toEqual(['own history', null]);
    await env.alice.send('queued while peer is locked');
    expect(env.alice.getSnapshot().messages.map((m) => m.text)).toContain(
      'queued while peer is locked',
    );
    expect(env.queued('bob')).toHaveLength(1);
  });
  it('handles both users sending their first message before receiving the other', async () => {
    await openBoth();
    await Promise.all([env.alice.send('simultaneous Alice'), env.bob.send('simultaneous Bob')]);
    await Promise.all([env.alice.retry(), env.bob.retry()]);
    expect(env.alice.getSnapshot().messages.map((message) => message.text)).toContain(
      'simultaneous Bob',
    );
    expect(env.bob.getSnapshot().messages.map((message) => message.text)).toContain(
      'simultaneous Alice',
    );
    expect(env.acknowledged).toHaveBeenCalledTimes(2);
  });
});
