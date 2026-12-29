import { toBase64 } from '@/crypto/encoding';
import type { EpochRoomMetadata, EpochRoomScope } from '@/features/chats/epoch-room-keys';
import { createEpochRoomMetadataStore } from '@/features/chats/epoch-room-metadata';
import {
  createEpochRoomRuntime,
  type EpochRoomRuntimeSnapshot,
} from '@/features/chats/epoch-room-runtime';
import type { SecretModuleClient } from '@/features/module/option-b/secret-module-client';

jest.mock('@/features/module/option-b/secret-module-store', () => ({ useSecretModuleStore: {} }));
jest.mock('@/store/auth-store', () => ({ useAuthStore: {} }));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function record(roomId = 'se_room'): EpochRoomMetadata {
  return {
    profile: 'binu-chat-epoch-v1',
    scope: {
      accountId: 'alice',
      authorId: 'alice',
      roomId,
      moduleId: toBase64(new Uint8Array(32).fill(3)),
    },
    state: 'deleting',
    secretVersion: 1,
    passwordSalt: toBase64(new Uint8Array(16)),
    kdf: { algorithm: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1 },
    passwordCheck: null,
  };
}
function fixture() {
  const values = new Map<string, string>();
  const storage = {
    getItem: jest.fn(async (key: string) => values.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
  };
  const metadataStore = createEpochRoomMetadataStore(storage);
  const client = {
    status: jest.fn(() => 'ready'),
    getModuleIdentityPub: jest.fn(async () => new Uint8Array(32).fill(3)),
    onLivenessEvent: jest.fn(() => () => {}),
    getRoomAuthor: jest.fn(),
    mintRoomAuthor: jest.fn(),
    destroyRoomAuthor: jest.fn(async () => {}),
  };
  let snapshot: EpochRoomRuntimeSnapshot = {
    username: 'alice',
    authenticated: true,
    session: 'session',
    ready: true,
    client: client as unknown as SecretModuleClient,
  };
  const subscribers = new Set<() => void>();
  const getAccountSecret = jest.fn();
  const createRuntime = () => {
    const runtime = createEpochRoomRuntime({
      metadataStore,
      getAccountSecret,
      environment: {
        read: () => snapshot,
        subscribe: (changed) => {
          subscribers.add(changed);
          return () => {
            subscribers.delete(changed);
          };
        },
      },
    });
    runtime.start();
    return runtime;
  };
  return {
    metadataStore,
    load: async (scope: EpochRoomScope) =>
      (await metadataStore.load(scope)) as EpochRoomMetadata | null,
    storage,
    client,
    getAccountSecret,
    createRuntime,
    change: (patch: Partial<EpochRoomRuntimeSnapshot>) => {
      snapshot = { ...snapshot, ...patch };
      for (const changed of subscribers) changed();
    },
  };
}

test('fresh runtime finishes a pending deletion without opening a room or requesting keys', async () => {
  const f = fixture();
  const pending = record();
  await f.metadataStore.save(pending);
  const runtime = f.createRuntime();
  const cleanup = jest.fn(async () => {
    expect((await f.load(pending.scope))?.state).toBe('deleted');
  });
  await runtime.retryPendingDeletions(cleanup);
  expect(f.client.destroyRoomAuthor).toHaveBeenCalledWith('se_room', 'alice');
  expect(cleanup).toHaveBeenCalledWith(pending.scope);
  expect((await f.load(pending.scope))?.localCleanupComplete).toBe(true);
  await runtime.retryPendingDeletions(cleanup);
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(f.client.destroyRoomAuthor).toHaveBeenCalledTimes(1);
  expect(f.client.getRoomAuthor).not.toHaveBeenCalled();
  expect(f.client.mintRoomAuthor).not.toHaveBeenCalled();
  expect(f.getAccountSecret).not.toHaveBeenCalled();
  runtime.stop();
});

test('a failed room does not prevent other rooms from completing and is retried later', async () => {
  const f = fixture();
  await f.metadataStore.save(record('a'));
  await f.metadataStore.save(record('b'));
  f.client.destroyRoomAuthor.mockRejectedValueOnce(new Error('BLE timeout'));
  const runtime = f.createRuntime();
  const cleanup = jest.fn(async () => {});
  await expect(runtime.retryPendingDeletions(cleanup)).rejects.toThrow('BLE timeout');
  expect((await f.load(record('a').scope))?.state).toBe('deleting');
  expect((await f.load(record('b').scope))?.localCleanupComplete).toBe(true);
  await runtime.retryPendingDeletions(cleanup);
  expect((await f.load(record('a').scope))?.localCleanupComplete).toBe(true);
  expect(f.client.destroyRoomAuthor).toHaveBeenCalledTimes(3);
  runtime.stop();
});

test('app restart after local cleanup failure retries local work without another BLE deletion', async () => {
  const f = fixture();
  await f.metadataStore.save(record());
  const runtime = f.createRuntime();
  await expect(
    runtime.retryPendingDeletions(async () => {
      throw new Error('DB closed');
    }),
  ).rejects.toThrow('DB closed');
  expect((await f.load(record().scope))?.state).toBe('deleted');
  runtime.stop();
  const restarted = f.createRuntime();
  const cleanup = jest.fn(async () => {});
  await restarted.retryPendingDeletions(cleanup);
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(f.client.destroyRoomAuthor).toHaveBeenCalledTimes(1);
  expect((await f.load(record().scope))?.localCleanupComplete).toBe(true);
  restarted.stop();
});

test('completion write failure remains pending and repeats idempotent local cleanup', async () => {
  const f = fixture();
  await f.metadataStore.save({ ...record(), state: 'deleted' });
  const runtime = f.createRuntime();
  const cleanup = jest.fn(async () => {});
  f.storage.setItem.mockRejectedValueOnce(new Error('disk full'));
  await expect(runtime.retryPendingDeletions(cleanup)).rejects.toThrow('disk full');
  expect((await f.load(record().scope))?.localCleanupComplete).toBeUndefined();
  await runtime.retryPendingDeletions(cleanup);
  expect(cleanup).toHaveBeenCalledTimes(2);
  expect(f.client.destroyRoomAuthor).not.toHaveBeenCalled();
  runtime.stop();
});

test('overlapping manual deletion and retry share one BLE operation and one cleanup', async () => {
  const f = fixture();
  await f.metadataStore.save(record());
  const runtime = f.createRuntime();
  const gate = deferred();
  const entered = deferred();
  f.client.destroyRoomAuthor.mockImplementationOnce(async () => {
    entered.resolve();
    await gate.promise;
  });
  const cleanup = jest.fn(async () => {});
  const first = runtime.retryPendingDeletions(cleanup);
  await entered.promise;
  const second = runtime.retryPendingDeletions(cleanup);
  const manual = runtime.deleteRoom(record().scope, cleanup);
  gate.resolve();
  await Promise.all([first, second, manual]);
  expect(f.client.destroyRoomAuthor).toHaveBeenCalledTimes(1);
  expect(cleanup).toHaveBeenCalledTimes(1);
  runtime.stop();
});

test('account change during BLE deletion cannot clean up the new account or mark local completion', async () => {
  const f = fixture();
  await f.metadataStore.save(record());
  const runtime = f.createRuntime();
  const gate = deferred();
  const entered = deferred();
  f.client.destroyRoomAuthor.mockImplementationOnce(async () => {
    entered.resolve();
    await gate.promise;
  });
  const cleanup = jest.fn(async () => {});
  const operation = runtime.retryPendingDeletions(cleanup);
  const rejected = expect(operation).rejects.toThrow('epoch_room_locked');
  await entered.promise;
  f.change({ username: 'bob', session: 'bob session' });
  gate.resolve();
  await rejected;
  expect(cleanup).not.toHaveBeenCalled();
  expect((await f.load(record().scope))?.localCleanupComplete).toBeUndefined();
  await runtime.retryPendingDeletions(cleanup);
  expect(cleanup).not.toHaveBeenCalled();
  runtime.stop();
});

test('disconnect during local cleanup leaves the completion marker unset', async () => {
  const f = fixture();
  await f.metadataStore.save({ ...record(), state: 'deleted' });
  const runtime = f.createRuntime();
  const cleanup = jest.fn(async () => {
    f.change({ ready: false });
  });
  await expect(runtime.retryPendingDeletions(cleanup)).rejects.toThrow('epoch_room_locked');
  expect((await f.load(record().scope))?.localCleanupComplete).toBeUndefined();
  f.change({ ready: true });
  await runtime.retryPendingDeletions(async () => {});
  expect((await f.load(record().scope))?.localCleanupComplete).toBe(true);
  runtime.stop();
});
