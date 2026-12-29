import { createMockSecretModuleClient } from '@/features/module/option-b/mock-secret-module-client';

const mockStorage = new Map<string, string>();
let mockFailRead = false;
let mockFailWrite = false;

jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => {
    if (mockFailRead) throw new Error('read failed');
    return mockStorage.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string) => {
    if (mockFailWrite) throw new Error('write failed');
    mockStorage.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    if (mockFailWrite) throw new Error('delete failed');
    mockStorage.delete(key);
  },
}));

const options = { autoConnect: true, selfUserId: 'alice' };
const storageKey = 'binu.optionb.mock.room-authors-v3.alice';

beforeEach(() => {
  mockStorage.clear();
  mockFailRead = false;
  mockFailWrite = false;
});

it('persists independent room keys, single-flights creation and returns owned copies', async () => {
  const client = createMockSecretModuleClient(options);
  const [first, duplicate] = await Promise.all([
    client.mintRoomAuthor('room', 'alice'),
    client.mintRoomAuthor('room', 'alice'),
  ]);
  expect(first).toEqual(duplicate);
  expect(first).not.toBe(duplicate);
  const other = await client.mintRoomAuthor('other', 'alice');
  expect(other).not.toEqual(first);
  const restarted = createMockSecretModuleClient(options);
  expect(await restarted.getRoomAuthor('room', 'alice')).toEqual(first);
  duplicate.fill(0);
  expect(await client.getRoomAuthor('room', 'alice')).toEqual(first);
});

it('does not replace missing roots with legacy peer roots, and rejects another account', async () => {
  const client = createMockSecretModuleClient(options);
  await client.mintKAuthor('room');
  await expect(client.getRoomAuthor('room', 'alice')).rejects.toMatchObject({
    kind: 'unknown_room',
  });
  await expect(client.mintRoomAuthor('room', 'bob')).rejects.toMatchObject({ kind: 'not_owner' });
  expect(mockStorage.has(storageKey)).toBe(false);
});

it('deletion is idempotent and preserves other rooms after restart', async () => {
  const client = createMockSecretModuleClient(options);
  await client.mintRoomAuthor('a', 'alice');
  const remaining = await client.mintRoomAuthor('b', 'alice');
  await client.destroyRoomAuthor('a', 'alice');
  await client.destroyRoomAuthor('a', 'alice');
  const restarted = createMockSecretModuleClient(options);
  await expect(restarted.getRoomAuthor('a', 'alice')).rejects.toMatchObject({
    kind: 'unknown_room',
  });
  expect(await restarted.getRoomAuthor('b', 'alice')).toEqual(remaining);
});

it('does not acknowledge failed creation/deletion or erase records on read errors', async () => {
  const client = createMockSecretModuleClient(options);
  const original = await client.mintRoomAuthor('room', 'alice');
  mockFailRead = true;
  await expect(client.getRoomAuthor('room', 'alice')).rejects.toThrow('read failed');
  await expect(client.mintRoomAuthor('new', 'alice')).rejects.toThrow('read failed');
  mockFailRead = false;
  mockFailWrite = true;
  await expect(client.destroyRoomAuthor('room', 'alice')).rejects.toThrow('write failed');
  await expect(client.mintRoomAuthor('new', 'alice')).rejects.toThrow('write failed');
  mockFailWrite = false;
  expect(await client.getRoomAuthor('room', 'alice')).toEqual(original);
  await expect(client.getRoomAuthor('new', 'alice')).rejects.toMatchObject({
    kind: 'unknown_room',
  });
});

it('refuses malformed persisted records instead of treating them as first setup', async () => {
  mockStorage.set(storageKey, '{broken');
  const client = createMockSecretModuleClient(options);
  await expect(client.mintRoomAuthor('room', 'alice')).rejects.toThrow();
  expect(mockStorage.get(storageKey)).toBe('{broken');
});

it('rejects unbound/stranger/disconnected phones and clears room keys on reset', async () => {
  for (const initialOwnership of ['unbound', 'stranger'] as const) {
    const client = createMockSecretModuleClient({ ...options, initialOwnership });
    await expect(client.mintRoomAuthor('room', 'alice')).rejects.toMatchObject({
      kind: 'not_owner',
    });
  }
  const client = createMockSecretModuleClient(options);
  await client.mintRoomAuthor('room', 'alice');
  client.disconnect();
  await expect(client.getRoomAuthor('room', 'alice')).rejects.toMatchObject({
    kind: 'not_connected',
  });
  await client.connect();
  await client.resetModule('000000');
  expect(mockStorage.has(storageKey)).toBe(false);
});
