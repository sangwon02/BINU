import { toBase64 } from '@/crypto/encoding';
import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import {
  SIGNED_PREKEY_MAX_AGE_MS,
  SIGNED_PREKEY_ROTATION_MS,
} from '@/crypto/normal/prekeys/prekeys';
import { ed25519GenerateKeyPair } from '@/crypto/normal/primitives';
import type { PersonalMessageHeader } from '@/crypto/secret-epoch';
import {
  createEpochBodyPrekeys,
  type EpochBodyPrekeysOptions,
} from '@/features/chats/epoch/epoch-body-prekeys';
import { lockEpochSessions } from '@/features/chats/epoch/epoch-lifecycle';
import type {
  EpochMessageDatabase,
  EpochTransaction,
} from '@/features/chats/epoch/epoch-message-store';
import type {
  EpochPrekeyApi,
  EpochPrekeyBundle,
  EpochPrekeyUpload,
} from '@/features/chats/epoch/epoch-prekey-api';

jest.mock('@/store/auth-store', () => ({ useAuthStore: {} }));

function database() {
  let committed = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;
  const db: EpochMessageDatabase = {
    transaction: <T>(work: (tx: EpochTransaction) => Promise<T>): Promise<T> => {
      const run = async () => {
        if (closed) throw new Error('closed');
        const staged = new Map(committed);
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
        if (closed) throw new Error('closed');
        committed = staged;
        return result;
      };
      const result = queue.then(run);
      queue = result.catch(() => undefined);
      return result;
    },
    close: async () => {
      closed = true;
    },
  };
  return { db, records: () => new Map(committed) };
}

const instances: ReturnType<typeof createEpochBodyPrekeys>[] = [];
afterEach(() => {
  for (const instance of instances.splice(0)) instance.close();
});

async function harness(userId = 'bob') {
  const keys = ed25519GenerateKeyPair();
  const provider = await MockIdentityKeyProvider.fromExisting(keys.priv, keys.pub);
  let now = 1_700_000_000_000;
  let ready = true;
  let server: EpochPrekeyUpload | null = null;
  let available = new Map<number, EpochPrekeyUpload['one_time_prekeys'][number]>();
  const issued = new Map<string, EpochPrekeyBundle>();
  const seenIds = new Set<number>();
  const db = database();
  const inventory = () => ({
    profile: 'binu-chat-epoch-v1' as const,
    user_id: userId,
    identity_pub_base64: toBase64(keys.pub),
    signed_prekey_id: server?.signed_prekey.key_id ?? null,
    one_time_count: available.size,
  });
  const upload = jest.fn(async (input: EpochPrekeyUpload) => {
    if (server?.signed_prekey.key_id !== input.signed_prekey.key_id) available = new Map();
    server = structuredClone(input);
    for (const opk of input.one_time_prekeys) {
      if (!seenIds.has(opk.key_id)) available.set(opk.key_id, opk);
      seenIds.add(opk.key_id);
    }
    return inventory();
  });
  const claim = jest.fn(async (_peer: string, input: Parameters<EpochPrekeyApi['claim']>[1]) => {
    const existing = issued.get(input.request_id);
    if (existing) return structuredClone(existing);
    const first = available.values().next().value;
    if (!server || !first) throw new Error('epoch_prekeys_exhausted');
    available.delete(first.key_id);
    const bundle: EpochPrekeyBundle = {
      ...inventory(),
      request_id: input.request_id,
      room_id: input.room_id,
      signed_prekey: server.signed_prekey,
      one_time_prekey: first,
    };
    issued.set(input.request_id, bundle);
    return structuredClone(bundle);
  });
  const api: EpochPrekeyApi = { upload, inventory: jest.fn(async () => inventory()), claim };
  const options = {
    userId,
    database: db.db,
    identityProvider: provider,
    identityLookup: async () => keys.pub,
    now: () => now,
    isReady: () => ready,
    api,
  };
  const make = (patch: Partial<EpochBodyPrekeysOptions> = {}) => {
    const store = createEpochBodyPrekeys({ ...options, ...patch });
    instances.push(store);
    return store;
  };
  return {
    ...db,
    provider,
    keys,
    api,
    upload,
    claim,
    make,
    store: make(),
    inventory,
    time: () => now,
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
    setReady: (value: boolean) => {
      ready = value;
    },
    loseServer: () => {
      server = null;
      available.clear();
    },
  };
}

function header(now: number, counter = 1): PersonalMessageHeader {
  return {
    profile: 'binu-chat-epoch-v1',
    scope: 1,
    transportKind: 1,
    roomId: 'room',
    authorId: 'alice',
    recipientId: 'bob',
    secretVersion: 1,
    membershipEpoch: 0n,
    epochId: BigInt(Math.floor(now / 300000)),
    sentAtMs: BigInt(now),
    messageId: new Uint8Array(16).fill(counter),
    deliveryId: new Uint8Array(16).fill(counter + 40),
  };
}

test('persists private material before uploading only public keys, and does not replenish a full pool', async () => {
  const h = await harness();
  const original = h.upload.getMockImplementation()!;
  h.upload.mockImplementation(async (payload) => {
    const records = h.records();
    expect([...records.keys()].filter((key) => key.includes(':one-time:'))).toHaveLength(100);
    expect([...records.values()].some((value) => value.includes('privateKey'))).toBe(true);
    expect(JSON.stringify(payload)).not.toMatch(/private|secret/);
    return original(payload);
  });
  await h.store.synchronize();
  await h.store.synchronize();
  expect(h.upload).toHaveBeenCalledTimes(1);
  expect(h.inventory().one_time_count).toBe(100);
  expect([...h.records().keys()].every((key) => key.startsWith('epoch-body-prekeys:'))).toBe(true);
});

test('HTTP response loss and service restart retry the exact persisted upload without generating keys', async () => {
  const h = await harness();
  const original = h.upload.getMockImplementation()!;
  h.upload.mockImplementationOnce(async (payload) => {
    await original(payload);
    throw new Error('response lost');
  });
  await expect(h.store.synchronize()).rejects.toThrow('response lost');
  const payload = structuredClone(h.upload.mock.calls[0][0]);
  const saved = h.records();
  h.store.close();
  await h.make().synchronize();
  expect(h.upload.mock.calls[1][0]).toEqual(payload);
  expect(h.records().size).toBe(saved.size);
  expect(h.inventory().one_time_count).toBe(100);
});

test.each(['signed', 'one-time'])(
  'pending retry rejects a missing %s private key before publishing',
  async (kind) => {
    const h = await harness();
    h.upload.mockRejectedValueOnce(new Error('offline'));
    await expect(h.store.synchronize()).rejects.toThrow('offline');
    const key = [...h.records().keys()].find((value) => value.includes(`:${kind}:`))!;
    await h.db.transaction((tx) => tx.remove(key));
    await expect(h.store.synchronize()).rejects.toThrow(/missing/);
    expect(h.upload).toHaveBeenCalledTimes(1);
  },
);

test('rotates after 48 hours, keeps delayed-message private material and never reuses IDs', async () => {
  const h = await harness();
  await h.store.synchronize();
  const first = h.upload.mock.calls[0][0];
  h.advance(SIGNED_PREKEY_ROTATION_MS);
  await h.store.synchronize();
  const second = h.upload.mock.calls[1][0];
  expect(second.signed_prekey.key_id).toBeGreaterThan(first.one_time_prekeys.at(-1)!.key_id);
  const material = await h.db.transaction((tx) =>
    h.store.loadRespondMaterial(tx, header(h.time()), first.one_time_prekeys[0].key_id),
  );
  expect(toBase64(material.signedPrekeyPub)).toBe(first.signed_prekey.public_key_base64);
  material.signedPrekeyPriv.fill(0);
  material.oneTimePrekeyPriv?.fill(0);
});

test('Signal first receive and OPK consumption roll back together, then retry decrypts exactly once', async () => {
  const bob = await harness();
  const alice = await harness('alice');
  await bob.store.synchronize();
  const sender = alice.make({ api: bob.api, identityLookup: async () => bob.keys.pub });
  const receiver = bob.make({ identityLookup: async () => alice.keys.pub });
  const h = header(bob.time());
  const body = new TextEncoder().encode('hello');
  const wire = await alice.db.transaction((tx) => sender.signal.encrypt(tx, h, body));
  const before = bob.records();
  await expect(
    bob.db.transaction(async (tx) => {
      const plain = await receiver.signal.decrypt(tx, h, wire);
      expect(plain).toEqual(body);
      plain.fill(0);
      throw new Error('message write failed');
    }),
  ).rejects.toThrow('message write failed');
  expect(bob.records()).toEqual(before);
  expect(await bob.db.transaction((tx) => receiver.signal.decrypt(tx, h, wire))).toEqual(body);
  const id = bob.claim.mock.results[0];
  const allocated = (await id.value).one_time_prekey.key_id;
  await expect(
    bob.db.transaction((tx) => receiver.loadRespondMaterial(tx, h, allocated)),
  ).rejects.toThrow('epoch_prekeys_one_time_key_missing');
  expect([...bob.records().keys()].some((key) => key.startsWith('epoch-body-session:'))).toBe(true);
});

test('a received OPK during lost upload acknowledgement stays consumed on exact upload retry', async () => {
  const h = await harness();
  const original = h.upload.getMockImplementation()!;
  h.upload.mockImplementationOnce(async (payload) => {
    await original(payload);
    throw new Error('lost ack');
  });
  await expect(h.store.synchronize()).rejects.toThrow('lost ack');
  const bundle = await h.api.claim('bob', {
    profile: 'binu-chat-epoch-v1',
    identity_pub_base64: toBase64(h.keys.pub),
    request_id: 'a'.repeat(32),
    room_id: 'room',
  });
  const material = await h.db.transaction((tx) =>
    h.store.loadRespondMaterial(tx, header(h.time()), bundle.one_time_prekey.key_id),
  );
  material.signedPrekeyPriv.fill(0);
  material.oneTimePrekeyPriv?.fill(0);
  await h.store.synchronize();
  expect(h.inventory().one_time_count).toBe(99);
  expect([...h.records().keys()].some((key) => key.includes('pending-consumed'))).toBe(false);
  await expect(
    h.db.transaction((tx) =>
      h.store.loadRespondMaterial(tx, header(h.time()), bundle.one_time_prekey.key_id),
    ),
  ).rejects.toThrow('epoch_prekeys_one_time_key_missing');
});

test('missing server inventory or local metadata never silently regenerates an existing namespace', async () => {
  const h = await harness();
  await h.store.synchronize();
  h.loseServer();
  await expect(h.store.synchronize()).rejects.toThrow('epoch_prekeys_server_state_mismatch');
  const metaKey = [...h.records().keys()].find((key) => key.endsWith(':meta'))!;
  await h.db.transaction((tx) => tx.remove(metaKey));
  await expect(h.store.synchronize()).rejects.toThrow('epoch_prekeys_local_store_missing');
  expect(h.upload).toHaveBeenCalledTimes(1);
});

test('explicit module-reset recovery retires old private material and starts above server key floor', async () => {
  const h = await harness();
  await h.store.synchronize();
  const firstId = h.upload.mock.calls[0][0].signed_prekey.key_id;
  let pending = true;
  let recovered = false;
  const api: EpochPrekeyApi = {
    ...h.api,
    inventory: jest.fn(async () => ({ ...h.inventory(), next_key_id: recovered ? 102 : 1 })),
    reset: jest.fn(async () => {
      h.loseServer();
      recovered = true;
      return { ...h.inventory(), next_key_id: 102 };
    }),
  };
  const store = h.make({
    api,
    recovery: {
      pending: async () =>
        pending
          ? {
              profile: 'binu-chat-epoch-v1',
              module_identity_pub_base64: toBase64(h.keys.pub),
              reset_id: 'a'.repeat(32),
            }
          : null,
      complete: async () => {
        pending = false;
      },
    },
  });
  await store.synchronize();
  expect(api.reset).toHaveBeenCalledTimes(1);
  expect(h.upload.mock.calls[1][0].signed_prekey.key_id).toBe(102);
  expect(h.upload.mock.calls[1][0].signed_prekey.key_id).toBeGreaterThan(firstId);
  expect([...h.records().keys()].some((key) => key.endsWith(`:signed:${firstId}`))).toBe(false);
  await store.synchronize();
  expect(api.reset).toHaveBeenCalledTimes(1);
});

test('global module lock invalidates a pending publication; restart retries without replacing keys', async () => {
  const h = await harness();
  const original = h.upload.getMockImplementation()!;
  h.upload.mockImplementationOnce(async (payload) => {
    const response = await original(payload);
    lockEpochSessions();
    return response;
  });
  await expect(h.store.synchronize()).rejects.toThrow('epoch_prekeys_locked');
  await h.store.synchronize();
  expect(h.upload.mock.calls[1][0]).toEqual(h.upload.mock.calls[0][0]);
  h.setReady(false);
  await expect(h.store.synchronize()).rejects.toThrow('epoch_prekeys_locked');
});

test('expired private prekeys cannot bootstrap and old records are removed on maintenance', async () => {
  const h = await harness();
  await h.store.synchronize();
  const old = h.upload.mock.calls[0][0].one_time_prekeys[0].key_id;
  h.advance(SIGNED_PREKEY_ROTATION_MS);
  await h.store.synchronize();
  h.advance(SIGNED_PREKEY_MAX_AGE_MS);
  await expect(
    h.db.transaction((tx) => h.store.loadRespondMaterial(tx, header(h.time()), old)),
  ).rejects.toThrow('epoch_prekeys_signed_key_expired');
  await h.store.synchronize();
  expect([...h.records().keys()].some((key) => key.endsWith(`:one-time:${old}`))).toBe(false);
});

test('replenishes below threshold without rotating the signed key or reusing OPK IDs', async () => {
  const h = await harness();
  await h.store.synchronize();
  for (let i = 0; i < 81; i++) {
    await h.api.claim('bob', {
      profile: 'binu-chat-epoch-v1',
      identity_pub_base64: toBase64(h.keys.pub),
      room_id: 'room',
      request_id: i.toString(16).padStart(32, '0'),
    });
  }
  await h.store.synchronize();
  const first = h.upload.mock.calls[0][0];
  const next = h.upload.mock.calls[1][0];
  expect(next.signed_prekey).toEqual(first.signed_prekey);
  expect(next.one_time_prekeys[0].key_id).toBeGreaterThan(first.one_time_prekeys.at(-1)!.key_id);
  expect(h.inventory().one_time_count).toBe(119);
});

test('refuses pending public/private mismatch without uploading the damaged pending payload', async () => {
  const h = await harness();
  h.upload.mockRejectedValueOnce(new Error('offline'));
  await expect(h.store.synchronize()).rejects.toThrow('offline');
  await h.db.transaction(async (tx) => {
    const [record] = await tx.list('epoch-body-prekeys:');
    const metaKey = [...h.records().keys()].find((key) => key.endsWith(':meta'))!;
    expect(record).toBeDefined();
    const raw = JSON.parse((await tx.get(metaKey))!);
    raw.pending.signed_prekey.public_key_base64 = toBase64(new Uint8Array(32));
    await tx.set(metaKey, JSON.stringify(raw));
  });
  await expect(h.store.synchronize()).rejects.toThrow('epoch_prekeys_pending_mismatch');
  expect(h.upload).toHaveBeenCalledTimes(1);
});

test('rejects missing OPK and own clock rollback without consuming any key', async () => {
  const h = await harness();
  await h.store.synchronize();
  const before = h.records();
  await expect(
    h.db.transaction((tx) => h.store.loadRespondMaterial(tx, header(h.time()), null)),
  ).rejects.toThrow('epoch_prekeys_one_time_key_required');
  h.advance(-1);
  await expect(h.store.synchronize()).rejects.toThrow('epoch_prekeys_clock_rollback');
  expect(h.records()).toEqual(before);
});

test('accepts a small peer clock offset but rejects a far-future prekey bundle', async () => {
  const bob = await harness();
  const alice = await harness('alice');
  bob.advance(60_000);
  await bob.store.synchronize();
  const sender = alice.make({ api: bob.api, identityLookup: async () => bob.keys.pub });
  await expect(sender.fetchBundle(header(alice.time()))).resolves.toMatchObject({ userId: 'bob' });
  alice.advance(-6 * 60_000);
  await expect(sender.fetchBundle(header(alice.time(), 2))).rejects.toThrow(
    'epoch_prekeys_bundle_expired',
  );
});

test('closing the prekey service blocks even an existing Signal session', async () => {
  const bob = await harness();
  const alice = await harness('alice');
  await bob.store.synchronize();
  const sender = alice.make({ api: bob.api, identityLookup: async () => bob.keys.pub });
  const body = new Uint8Array([1]);
  await alice.db.transaction((tx) => sender.signal.encrypt(tx, header(alice.time()), body));
  sender.close();
  await expect(
    alice.db.transaction((tx) => sender.signal.encrypt(tx, header(alice.time(), 2), body)),
  ).rejects.toThrow('epoch_prekeys_locked');
});

test('lock during Signal receive commit rolls back both the session and OPK removal', async () => {
  const bob = await harness();
  const alice = await harness('alice');
  await bob.store.synchronize();
  const sender = alice.make({ api: bob.api, identityLookup: async () => bob.keys.pub });
  const receiver = bob.make({ identityLookup: async () => alice.keys.pub });
  const h = header(bob.time());
  const wire = await alice.db.transaction((tx) =>
    sender.signal.encrypt(tx, h, new Uint8Array([8])),
  );
  const before = bob.records();
  await expect(
    bob.db.transaction((tx) =>
      receiver.signal.decrypt(
        {
          ...tx,
          set: async (key, value) => {
            await tx.set(key, value);
            if (key.startsWith('epoch-body-session:')) lockEpochSessions();
          },
        },
        h,
        wire,
      ),
    ),
  ).rejects.toThrow('epoch_prekeys_locked');
  expect(bob.records()).toEqual(before);
  expect(await bob.db.transaction((tx) => receiver.signal.decrypt(tx, h, wire))).toEqual(
    new Uint8Array([8]),
  );
});
