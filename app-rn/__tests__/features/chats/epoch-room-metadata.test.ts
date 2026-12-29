import { toBase64 } from '@/crypto/encoding';
import type { EpochRoomMetadata, EpochRoomScope } from '@/features/chats/epoch-room-keys';
import {
  createEpochRoomMetadataStore,
  type EpochMetadataStorage,
} from '@/features/chats/epoch-room-metadata';

const scope: EpochRoomScope = {
  accountId: 'alice',
  moduleId: 'module',
  roomId: 'room',
  authorId: 'alice',
};
function record(roomId = 'room'): EpochRoomMetadata {
  return {
    profile: 'binu-chat-epoch-v1',
    scope: { ...scope, roomId },
    state: 'initializing',
    secretVersion: 1,
    passwordSalt: toBase64(new Uint8Array(16)),
    kdf: { algorithm: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1 },
    passwordCheck: null,
  };
}
function harness() {
  const values = new Map<string, string>();
  const storage: EpochMetadataStorage = {
    getItem: jest.fn(async (key: string) => values.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
  };
  return { values, storage, store: createEpochRoomMetadataStore(storage) };
}

test('concurrent saves from two adapters preserve every room and the pending deletion index', async () => {
  const h = harness();
  const other = createEpochRoomMetadataStore(h.storage);
  await Promise.all([h.store.save(record('a')), other.save({ ...record('b'), state: 'deleting' })]);
  expect(await h.store.load({ ...scope, roomId: 'a' })).toEqual(record('a'));
  expect(await h.store.listPendingDeletions('alice', 'module')).toEqual([
    { ...record('b'), state: 'deleting' },
  ]);
  expect(h.values.size).toBe(1);
});

test('failed native write leaves previous room records intact and future queue operations run', async () => {
  const h = harness();
  await h.store.save(record('a'));
  jest.mocked(h.storage.setItem).mockRejectedValueOnce(new Error('disk_full'));
  await expect(h.store.save(record('b'))).rejects.toThrow('disk_full');
  expect(await h.store.load({ ...scope, roomId: 'b' })).toBeNull();
  expect(await h.store.load({ ...scope, roomId: 'a' })).toEqual(record('a'));
  await h.store.save(record('b'));
});

test('unreadable metadata is not treated as a new account document or overwritten', async () => {
  const h = harness();
  await h.store.save(record());
  const key = [...h.values.keys()][0];
  h.values.set(key, 'corrupt');
  await expect(h.store.save(record('b'))).rejects.toThrow();
  expect(h.values.get(key)).toBe('corrupt');
});

test('metadata cannot cross account/module scopes or lose terminal deletion state', async () => {
  const h = harness();
  await h.store.save({ ...record(), state: 'deleting' });
  expect(await h.store.load({ ...scope, accountId: 'bob' })).toBeNull();
  expect(await h.store.listPendingDeletions('alice', 'other')).toEqual([]);
  await expect(h.store.save(record())).rejects.toThrow('epoch_room_invalid_state_transition');
  await h.store.save({ ...record(), state: 'deleted' });
  await expect(h.store.save({ ...record(), state: 'deleting' })).rejects.toThrow(
    'epoch_room_invalid_state_transition',
  );
});

test('secret version, salt and password check become immutable', async () => {
  const h = harness();
  const configured = {
    ...record(),
    state: 'ready' as const,
    passwordCheck: {
      nonce: toBase64(new Uint8Array(12)),
      ciphertext: toBase64(new Uint8Array(32)),
    },
  };
  await h.store.save(configured);
  await expect(h.store.save({ ...configured, secretVersion: 2 })).rejects.toThrow(
    'epoch_room_immutable_metadata',
  );
  await expect(h.store.save({ ...configured, passwordCheck: null })).rejects.toThrow(
    'epoch_room_missing_check',
  );
  await expect(
    h.store.save({
      ...configured,
      passwordCheck: {
        ...configured.passwordCheck,
        ciphertext: toBase64(new Uint8Array(32).fill(1)),
      },
    }),
  ).rejects.toThrow('epoch_room_immutable_password');
});

test('legacy deleted records remain pending until durable local cleanup is confirmed', async () => {
  const h = harness();
  const deleted = { ...record(), state: 'deleted' as const };
  await h.store.save(deleted);
  expect(await h.store.listPendingDeletions('alice', 'module')).toEqual([deleted]);
  await h.store.save({ ...deleted, localCleanupComplete: true });
  expect(await h.store.load(scope)).toEqual(
    expect.objectContaining({ localCleanupComplete: true }),
  );
  expect(await h.store.listPendingDeletions('alice', 'module')).toEqual([]);
  await expect(h.store.save(deleted)).rejects.toThrow('epoch_room_invalid_state_transition');
});

test('cannot mark local cleanup complete before module deletion is confirmed', async () => {
  const h = harness();
  await expect(
    h.store.save({ ...record(), state: 'deleting', localCleanupComplete: true }),
  ).rejects.toThrow('epoch_room_invalid_cleanup_state');
  expect(h.values.size).toBe(0);
});
