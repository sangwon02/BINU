import type { GroupMessageHeader } from '@/crypto/secret-epoch';
import type {
  GroupEpochLocalCrypto,
  SecretGroupMessageDao,
  sqliteSecretGroupMessageDaoIfEncrypted,
} from '@/features/chats/secret-group-message-db';

type OpenOptions = Parameters<typeof sqliteSecretGroupMessageDaoIfEncrypted>[0];
const mockOpen = jest.fn<Promise<SecretGroupMessageDao | null>, [OpenOptions]>();
const mockFallback = jest.fn<SecretGroupMessageDao, [OpenOptions]>();
const mockEpoch = jest.fn<GroupEpochLocalCrypto | null, []>();

jest.mock('@/features/chats/secret-group-message-db', () => ({
  sqliteSecretGroupMessageDaoIfEncrypted: (options: OpenOptions) => mockOpen(options),
  InMemorySecretGroupMessageDao: class {
    constructor(options: OpenOptions) {
      return mockFallback(options);
    }
  },
}));
jest.mock('@/features/chats/epoch/use-epoch-conversation', () => ({
  getGroupEpochChat: () => mockEpoch(),
}));
jest.mock('@/features/module/option-b/group-kauthor-session-store', () => ({
  useGroupKAuthorSessionStore: { getState: () => ({ peek: () => null }) },
}));

import {
  bindSecretGroupMessageDao,
  purgeSecretGroupPersistence,
  useSecretGroupMessageStore,
} from '@/features/chats/secret-group-message-store-instance';

function daoStub() {
  return {
    open: jest.fn(async () => undefined),
    close: jest.fn(async () => undefined),
    wipeAll: jest.fn(async () => undefined),
  } as unknown as SecretGroupMessageDao;
}

beforeEach(() => {
  jest.resetAllMocks();
  useSecretGroupMessageStore.setState({ dao: null });
});

afterEach(async () => {
  await purgeSecretGroupPersistence();
});

it('reuses one DAO for concurrent binds while preserving epoch crypto injection', async () => {
  const dao = daoStub();
  mockOpen.mockResolvedValue(dao);
  const [first, second] = await Promise.all([
    bindSecretGroupMessageDao({ selfUserId: 'alice' }),
    bindSecretGroupMessageDao({ selfUserId: 'alice' }),
  ]);
  expect(first).toBe(dao);
  expect(second).toBe(dao);
  expect(mockOpen).toHaveBeenCalledTimes(1);
  expect(mockOpen).toHaveBeenCalledWith(
    expect.objectContaining({
      selfUserId: 'alice',
      epochCrypto: { sealLocal: expect.any(Function), openLocal: expect.any(Function) },
    }),
  );
});

it('finishes opening before purge and creates a new DAO only after cleanup', async () => {
  const first = daoStub();
  const second = daoStub();
  let resolve!: (dao: SecretGroupMessageDao) => void;
  mockOpen.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  mockOpen.mockResolvedValueOnce(second);
  const bind = bindSecretGroupMessageDao({ selfUserId: 'alice' });
  const purge = purgeSecretGroupPersistence();
  const rebind = bindSecretGroupMessageDao({ selfUserId: 'bob' });
  await Promise.resolve();
  expect(mockOpen).toHaveBeenCalledTimes(1);
  expect(first.close).not.toHaveBeenCalled();
  resolve(first);
  await expect(bind).resolves.toBe(first);
  await purge;
  await expect(rebind).resolves.toBe(second);
  expect(first.wipeAll).toHaveBeenCalledTimes(1);
  expect(first.close).toHaveBeenCalledTimes(1);
  expect(mockOpen).toHaveBeenLastCalledWith(expect.objectContaining({ selfUserId: 'bob' }));
  expect(jest.mocked(first.close).mock.invocationCallOrder[0]).toBeLessThan(
    mockOpen.mock.invocationCallOrder[1],
  );
  expect(useSecretGroupMessageStore.getState().dao).toBe(second);
});

it.each([false, true])(
  'keeps epoch delegation for in-memory=%s and fails closed without runtime',
  async (fallback) => {
    const dao = daoStub();
    mockOpen.mockResolvedValue(dao);
    mockFallback.mockReturnValue(dao);
    await bindSecretGroupMessageDao({ selfUserId: 'alice', preferInMemory: fallback });
    const options = fallback ? mockFallback.mock.calls[0][0] : mockOpen.mock.calls[0][0];
    const crypto = options.epochCrypto!;
    const header = { scope: 2, roomId: 'sg_test' } as GroupMessageHeader;
    const body = new Uint8Array([1, 2]);
    const record = { ciphertext: new Uint8Array([3, 4]), nonce: new Uint8Array(12) };
    const initial = {
      sealLocal: jest.fn(async () => record),
      openLocal: jest.fn(async () => body),
    };
    mockEpoch.mockReturnValue(initial);
    await expect(crypto.sealLocal(header, body)).resolves.toBe(record);
    expect(initial.sealLocal).toHaveBeenCalledWith(header, body);
    const replacement = {
      sealLocal: jest.fn(async () => record),
      openLocal: jest.fn(async () => body),
    };
    mockEpoch.mockReturnValue(replacement);
    await expect(crypto.openLocal(header, record)).resolves.toBe(body);
    expect(replacement.openLocal).toHaveBeenCalledWith(header, record);
    expect(initial.openLocal).not.toHaveBeenCalled();
    mockEpoch.mockReturnValue(null);
    expect(() => crypto.sealLocal(header, body)).toThrow('group_epoch_module_not_ready');
    expect(() => crypto.openLocal(header, record)).toThrow('group_epoch_module_not_ready');
    if (fallback) {
      expect(mockOpen).not.toHaveBeenCalled();
      expect(dao.open).toHaveBeenCalledTimes(1);
    }
  },
);
