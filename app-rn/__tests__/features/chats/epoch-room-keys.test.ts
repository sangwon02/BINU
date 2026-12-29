import { toBase64 } from '@/crypto/encoding';
import { createPasswordCheck, deriveRoomKey, verifyPasswordCheck } from '@/crypto/secret-epoch';
import {
  createEpochRoomKeys,
  epochRoomStorageId,
  type EpochRoomMetadata,
  type EpochRoomScope,
} from '@/features/chats/epoch-room-keys';

jest.mock('@/crypto/secret-epoch', () => ({
  deriveRoomKey: jest.fn(),
  createPasswordCheck: jest.fn(),
  verifyPasswordCheck: jest.fn(),
}));

const scope: EpochRoomScope = {
  accountId: 'account',
  moduleId: 'module',
  roomId: 'room',
  authorId: 'alice',
};
function ready(): EpochRoomMetadata {
  return {
    profile: 'binu-chat-epoch-v1',
    scope,
    state: 'ready',
    secretVersion: 7,
    passwordSalt: toBase64(new Uint8Array(16).fill(5)),
    kdf: { algorithm: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1 },
    passwordCheck: {
      nonce: toBase64(new Uint8Array(12)),
      ciphertext: toBase64(new Uint8Array(32)),
    },
  };
}
function harness(initial: EpochRoomMetadata | null = ready()) {
  let record: unknown = initial;
  const authorKey = new Uint8Array(32).fill(2);
  const accountSecret = new Uint8Array(32).fill(3);
  const root = new Uint8Array(32).fill(4);
  const module = {
    getRoomAuthor: jest.fn(async () => authorKey),
    mintRoomAuthor: jest.fn(async () => authorKey),
    destroyRoomAuthor: jest.fn(async () => undefined),
  };
  const metadataStore = {
    load: jest.fn(async () => record),
    save: jest.fn(async (next: EpochRoomMetadata) => {
      record = next;
    }),
    listPendingDeletions: jest.fn(async () => (record ? [record] : [])),
  };
  const isModuleReady = jest.fn(() => true);
  const getAccountSecret = jest.fn(async () => accountSecret);
  jest.mocked(deriveRoomKey).mockResolvedValue(root);
  jest
    .mocked(createPasswordCheck)
    .mockReturnValue({ nonce: new Uint8Array(12), ciphertext: new Uint8Array(32) });
  jest.mocked(verifyPasswordCheck).mockReturnValue(true);
  const service = createEpochRoomKeys({ module, metadataStore, isModuleReady, getAccountSecret });
  return {
    service,
    module,
    metadataStore,
    isModuleReady,
    getAccountSecret,
    authorKey,
    accountSecret,
    root,
    record: () => record,
  };
}

beforeEach(() => jest.clearAllMocks());

test('unlock gets the existing author key once, keeps only K_room, and uses the immutable secret version', async () => {
  const h = harness();
  await h.service.unlock(scope, ' a password ');
  expect(h.module.getRoomAuthor).toHaveBeenCalledWith('room', 'alice');
  expect(h.module.mintRoomAuthor).not.toHaveBeenCalled();
  expect(h.getAccountSecret).toHaveBeenCalledWith(scope, 7);
  expect(deriveRoomKey).toHaveBeenCalledWith(expect.objectContaining({ password: ' a password ' }));
  expect(h.authorKey.every((b) => b === 0)).toBe(true);
  expect(h.accountSecret.every((b) => b === 0)).toBe(true);
  expect(h.service.withRoomKey(scope, (root) => root[0])).toBe(4);
  h.service.lock(scope);
  expect(h.root.every((b) => b === 0)).toBe(true);
  expect(() => h.service.withRoomKey(scope, () => 1)).toThrow('epoch_room_locked');
});

test('wrong password wipes the derived root and does not unlock or replace metadata', async () => {
  const h = harness();
  jest.mocked(verifyPasswordCheck).mockReturnValue(false);
  await expect(h.service.unlock(scope, 'wrong')).rejects.toThrow(
    'epoch_room_password_check_failed',
  );
  expect(h.root.every((b) => b === 0)).toBe(true);
  expect(h.service.isUnlocked(scope)).toBe(false);
  expect(h.metadataStore.save).not.toHaveBeenCalled();
});

test('missing record and missing module key never cause automatic MINT', async () => {
  const h = harness(null);
  await expect(h.service.unlock(scope, 'pw')).rejects.toThrow('epoch_room_missing_metadata');
  expect(h.module.getRoomAuthor).not.toHaveBeenCalled();
  expect(h.module.mintRoomAuthor).not.toHaveBeenCalled();
  h.metadataStore.load.mockResolvedValue(ready());
  h.module.getRoomAuthor.mockRejectedValue(new Error('unknown_room'));
  await expect(h.service.unlock(scope, 'pw')).rejects.toThrow('unknown_room');
  expect(h.module.mintRoomAuthor).not.toHaveBeenCalled();
});

test('flush during asynchronous BLE GET rejects the response and wipes its key', async () => {
  const h = harness();
  let reply!: (key: Uint8Array<ArrayBuffer>) => void;
  h.module.getRoomAuthor.mockImplementation(
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  const pending = h.service.unlock(scope, 'pw');
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  h.service.flushAll();
  reply(h.authorKey);
  await expect(pending).rejects.toThrow('epoch_room_locked');
  expect(h.authorKey.every((b) => b === 0)).toBe(true);
  expect(h.getAccountSecret).not.toHaveBeenCalled();
  expect(h.service.isUnlocked(scope)).toBe(false);
});

test('lock during Argon derivation prevents a late root from restoring access', async () => {
  const h = harness();
  let finish!: (key: Uint8Array) => void;
  jest.mocked(deriveRoomKey).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = h.service.unlock(scope, 'pw');
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  h.service.lock(scope);
  finish(h.root);
  await expect(pending).rejects.toThrow('epoch_room_locked');
  expect(h.root.every((b) => b === 0)).toBe(true);
});

test('explicit setup durably marks initialization before MINT and refuses password replacement', async () => {
  const h = harness(null);
  h.module.mintRoomAuthor.mockImplementation(async () => {
    expect(h.record()).toEqual(
      expect.objectContaining({ state: 'initializing', passwordCheck: null }),
    );
    return h.authorKey;
  });
  await h.service.setup(scope, 'pw', 'pw', 7);
  expect(h.record()).toEqual(expect.objectContaining({ state: 'ready', secretVersion: 7 }));
  expect(h.module.mintRoomAuthor).toHaveBeenCalledTimes(1);
  await expect(h.service.setup(scope, 'new', 'new', 7)).rejects.toThrow(
    'epoch_room_already_configured',
  );
});

test('interrupted setup with a saved check resumes with GET; a missing check fails closed', async () => {
  const h = harness({ ...ready(), state: 'initializing' });
  await h.service.unlock(scope, 'pw');
  expect(h.record()).toEqual(expect.objectContaining({ state: 'ready' }));
  h.metadataStore.load.mockResolvedValue({
    ...ready(),
    state: 'initializing',
    passwordCheck: null,
  });
  await expect(h.service.unlock(scope, 'pw')).rejects.toThrow('epoch_room_setup_incomplete');
  expect(h.module.mintRoomAuthor).not.toHaveBeenCalled();
});

test('failed deletion stays durable and blocks future access until deletion ACK', async () => {
  const h = harness();
  h.module.destroyRoomAuthor.mockRejectedValueOnce(new Error('disconnected'));
  await expect(h.service.destroy(scope)).rejects.toThrow('disconnected');
  expect(h.record()).toEqual(expect.objectContaining({ state: 'deleting' }));
  await expect(h.service.unlock(scope, 'pw')).rejects.toThrow('epoch_room_locked');
  expect(await h.service.listPendingDeletions('account', 'module')).toHaveLength(1);
  await h.service.destroy(scope);
  expect(h.record()).toEqual(expect.objectContaining({ state: 'deleted' }));
  await expect(h.service.setup(scope, 'pw', 'pw', 7)).rejects.toThrow();
});

test('restart reads deletion tombstone before trying GET or MINT', async () => {
  const h = harness({ ...ready(), state: 'deleting' });
  await expect(h.service.unlock(scope, 'pw')).rejects.toThrow('epoch_room_deleted');
  expect(h.module.getRoomAuthor).not.toHaveBeenCalled();
  expect(h.module.mintRoomAuthor).not.toHaveBeenCalled();
});

test('persistent metadata and deletion replay are account/module scoped', async () => {
  const h = harness();
  const other = { ...scope, moduleId: 'other' };
  await expect(h.service.getMetadata(other)).rejects.toThrow('epoch_room_metadata_scope_mismatch');
  expect(epochRoomStorageId({ ...scope, roomId: 'a/b' })).not.toBe(
    epochRoomStorageId({ ...scope, roomId: 'a_b' }),
  );
  await expect(h.service.listPendingDeletions('other', 'module')).rejects.toThrow(
    'epoch_room_invalid_pending_deletion',
  );
});

test('delete invalidates an in-flight unlock and waits for it before sending the module command', async () => {
  const h = harness();
  let reply!: (key: Uint8Array<ArrayBuffer>) => void;
  h.module.getRoomAuthor.mockImplementation(
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  const opening = h.service.unlock(scope, 'pw');
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
  const deleting = h.service.destroy(scope);
  expect(h.module.destroyRoomAuthor).not.toHaveBeenCalled();
  reply(h.authorKey);
  await expect(opening).rejects.toThrow('epoch_room_locked');
  await deleting;
  expect(h.record()).toEqual(expect.objectContaining({ state: 'deleted' }));
  expect(h.service.isUnlocked(scope)).toBe(false);
});

test('failure to persist deletion never calls the module or reports deletion complete', async () => {
  const h = harness();
  await h.service.unlock(scope, 'pw');
  h.metadataStore.save.mockRejectedValue(new Error('disk_full'));
  await expect(h.service.destroy(scope)).rejects.toThrow('disk_full');
  expect(h.module.destroyRoomAuthor).not.toHaveBeenCalled();
  expect(h.service.isUnlocked(scope)).toBe(false);
  expect(h.root.every((b) => b === 0)).toBe(true);
});

test('account-secret API failure leaves new room absent without MINT', async () => {
  const h = harness(null);
  h.getAccountSecret.mockRejectedValue(new Error('offline'));
  await expect(h.service.setup(scope, 'pw', 'pw', 7)).rejects.toThrow('offline');
  expect(h.record()).toBeNull();
  expect(h.module.mintRoomAuthor).not.toHaveBeenCalled();
  expect(h.metadataStore.save).not.toHaveBeenCalled();
});

test('deleting an unopened room creates a durable tombstone without minting a key', async () => {
  const h = harness(null);
  await h.service.destroy(scope);
  expect(h.module.destroyRoomAuthor).toHaveBeenCalledWith(scope.roomId, scope.authorId);
  expect(h.module.mintRoomAuthor).not.toHaveBeenCalled();
  expect(h.metadataStore.save.mock.calls.map(([record]) => record.state)).toEqual([
    'deleting',
    'deleted',
  ]);
  await expect(h.service.setup(scope, 'pw', 'pw', 1)).rejects.toThrow('epoch_room_locked');
});

test('session invalidation during deletion metadata I/O prevents a BLE command on the replacement session', async () => {
  const h = harness();
  let loaded!: (value: EpochRoomMetadata) => void;
  h.metadataStore.load.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        loaded = resolve;
      }),
  );
  const operation = h.service.destroy(scope);
  h.service.flushAll();
  // A replacement connection can already be ready with the same room scope.
  h.isModuleReady.mockReturnValue(true);
  loaded(ready());
  await expect(operation).rejects.toThrow('epoch_room_locked');
  expect(h.module.destroyRoomAuthor).not.toHaveBeenCalled();
  expect(h.record()).toEqual(expect.objectContaining({ state: 'deleting' }));
});
