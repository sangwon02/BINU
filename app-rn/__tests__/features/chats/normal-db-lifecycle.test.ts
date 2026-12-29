import type { NormalGroupMessageDao } from '@/features/chats/normal-group-message-db';
import type { NormalMessageDao } from '@/features/chats/normal-message-db';

const mockOpenNormal = jest.fn<Promise<NormalMessageDao>, []>();
const mockDeleteNormal = jest.fn<Promise<void>, []>(async () => undefined);
const mockOpenGroup = jest.fn<Promise<NormalGroupMessageDao>, []>();
const mockDeleteGroup = jest.fn<Promise<void>, []>(async () => undefined);

jest.mock('@/features/chats/normal-message-db', () => ({
  InMemoryNormalMessageDao: class {},
  sqliteNormalMessageDaoIfEncrypted: () => mockOpenNormal(),
  deleteNormalMessageDatabase: () => mockDeleteNormal(),
}));

jest.mock('@/features/chats/normal-group-message-db', () => ({
  InMemoryNormalGroupMessageDao: class {},
  sqliteNormalGroupMessageDaoIfEncrypted: () => mockOpenGroup(),
  deleteNormalGroupDatabase: () => mockDeleteGroup(),
}));

// eslint-disable-next-line import/first
import {
  bindNormalSignalMessageDao,
  purgeNormalSignalPersistence,
  useNormalSignalMessageStore,
} from '@/features/chats/normal-signal-message-store-instance';
// eslint-disable-next-line import/first
import {
  bindNormalGroupDao,
  purgeNormalGroupPersistence,
  useNormalGroupStore,
} from '@/features/chats/normal-group-store-instance';

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function normalDao() {
  return {
    open: jest.fn(async () => undefined),
    close: jest.fn(async () => undefined),
    wipeAll: jest.fn(async () => undefined),
    loadByConversation: jest.fn(async () => []),
    loadAllConversationSummaries: jest.fn(async () => []),
    insertMessage: jest.fn(async () => undefined),
    updateStatus: jest.fn(async () => undefined),
    markConversationRead: jest.fn(async () => undefined),
    deleteConversation: jest.fn(async () => undefined),
    deleteMessage: jest.fn(async () => undefined),
  } as unknown as NormalMessageDao;
}

function groupDao() {
  return {
    open: jest.fn(async () => undefined),
    close: jest.fn(async () => undefined),
    wipeAll: jest.fn(async () => undefined),
    loadByGroup: jest.fn(async () => []),
    loadAllGroupSummaries: jest.fn(async () => []),
    insertMessage: jest.fn(async () => undefined),
    updateStatus: jest.fn(async () => undefined),
    markGroupRead: jest.fn(async () => undefined),
    deleteGroup: jest.fn(async () => undefined),
  } as unknown as NormalGroupMessageDao;
}

beforeEach(() => {
  jest.clearAllMocks();
  useNormalSignalMessageStore.setState({ dao: null });
  useNormalGroupStore.setState({ dao: null });
});

it('coalesces concurrent normal-message binds onto one SQLite DAO', async () => {
  const pending = deferred<NormalMessageDao>();
  const dao = normalDao();
  mockOpenNormal.mockReturnValueOnce(pending.promise);

  const first = bindNormalSignalMessageDao();
  const second = bindNormalSignalMessageDao();
  await Promise.resolve();
  expect(mockOpenNormal).toHaveBeenCalledTimes(1);

  pending.resolve(dao);
  await expect(first).resolves.toBe(dao);
  await expect(second).resolves.toBe(dao);
  expect(mockOpenNormal).toHaveBeenCalledTimes(1);
});

it('waits for a normal-message bind before purge closes and deletes it', async () => {
  const pending = deferred<NormalMessageDao>();
  const dao = normalDao();
  mockOpenNormal.mockReturnValueOnce(pending.promise);

  const bind = bindNormalSignalMessageDao();
  const purge = purgeNormalSignalPersistence();
  await Promise.resolve();
  expect(mockDeleteNormal).not.toHaveBeenCalled();

  pending.resolve(dao);
  await bind;
  await purge;
  expect(dao.wipeAll).toHaveBeenCalledTimes(1);
  expect(dao.close).toHaveBeenCalledTimes(1);
  expect(mockDeleteNormal).toHaveBeenCalledTimes(1);
  expect(useNormalSignalMessageStore.getState().dao).toBeNull();
});

it('coalesces concurrent normal-group binds onto one SQLite DAO', async () => {
  const pending = deferred<NormalGroupMessageDao>();
  const dao = groupDao();
  mockOpenGroup.mockReturnValueOnce(pending.promise);

  const first = bindNormalGroupDao();
  const second = bindNormalGroupDao();
  await Promise.resolve();
  expect(mockOpenGroup).toHaveBeenCalledTimes(1);

  pending.resolve(dao);
  await expect(first).resolves.toBe(dao);
  await expect(second).resolves.toBe(dao);
  expect(mockOpenGroup).toHaveBeenCalledTimes(1);
});

it('waits for a normal-group bind before purge closes and deletes it', async () => {
  const pending = deferred<NormalGroupMessageDao>();
  const dao = groupDao();
  mockOpenGroup.mockReturnValueOnce(pending.promise);

  const bind = bindNormalGroupDao();
  const purge = purgeNormalGroupPersistence();
  await Promise.resolve();
  expect(mockDeleteGroup).not.toHaveBeenCalled();

  pending.resolve(dao);
  await bind;
  await purge;
  expect(dao.wipeAll).toHaveBeenCalledTimes(1);
  expect(dao.close).toHaveBeenCalledTimes(1);
  expect(mockDeleteGroup).toHaveBeenCalledTimes(1);
  expect(useNormalGroupStore.getState().dao).toBeNull();
});
