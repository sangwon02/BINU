import * as SQLite from 'expo-sqlite';

import { registerEpochLifecycle } from '@/features/chats/epoch/epoch-lifecycle';
import { useSecretPeerConversationsStore } from '@/features/chats/secret-peer-conversations-store';
import { runModuleResetLocalCleanup } from '@/features/module/option-b/module-reset';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';
import { runLocalDataWipe, runSignOutCleanup } from '@/store/sign-out-cleanup';

jest.mock('expo-sqlite', () => ({
  ...jest.requireActual('expo-sqlite'),
  deleteDatabaseAsync: jest.fn(async () => undefined),
}));

const mockFiles = [
  'binu-secret-epoch-v1.db',
  `binu-secret-epoch-v1-${'c'.repeat(32)}.db`,
  'unrelated.db',
];
jest.mock('expo-file-system', () => ({
  ...jest.requireActual('expo-file-system'),
  Directory: class {
    exists = true;
    list = () => mockFiles.map((name) => ({ name }));
  },
}));

jest.setTimeout(30_000);

const EPOCH_DB = 'binu-secret-epoch-v1.db';
const EPOCH_ROOM = `se_${'a'.repeat(32)}`;
const LEGACY_ROOM = `sd_${'b'.repeat(64)}`;

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.mocked(SQLite.deleteDatabaseAsync).mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('sign-out locks at once, closes the vault and keeps the DB; a full wipe deletes it', async () => {
  const actions: string[] = [];
  const dispose = registerEpochLifecycle({ lockAll: () => actions.push('lock'), revoke: () => {} });
  jest.spyOn(useSecretVaultStore.getState(), 'close').mockImplementation(async () => {
    actions.push('close');
  });
  jest.mocked(SQLite.deleteDatabaseAsync).mockImplementation(async (name) => {
    if (name === EPOCH_DB) actions.push('delete');
  });
  try {
    const pending = runSignOutCleanup();
    expect(actions[0]).toBe('lock');
    await pending;
    expect(actions).toContain('close');
    expect(actions).not.toContain('delete');
    actions.length = 0;
    const wipe = runLocalDataWipe();
    expect(actions[0]).toBe('lock');
    await wipe;
    expect(actions).toContain('delete');
    const deleted = jest.mocked(SQLite.deleteDatabaseAsync).mock.calls.map(([name]) => name);
    expect(deleted).toContain(mockFiles[1]);
    expect(deleted).not.toContain('unrelated.db');
    expect(actions.indexOf('close')).toBeLessThan(actions.indexOf('delete'));
    expect(
      jest.mocked(SQLite.deleteDatabaseAsync).mock.calls.filter(([name]) => name === EPOCH_DB),
    ).toHaveLength(1);
  } finally {
    dispose();
  }
});

it('module reset deletes epoch persistence and removes only independent epoch rooms', async () => {
  const actions: string[] = [];
  useSecretPeerConversationsStore.setState({
    hydrated: true,
    records: {
      [EPOCH_ROOM]: { createdBy: 'alice', peer: 'bob', createdAt: 1 },
      [LEGACY_ROOM]: { createdBy: 'alice', peer: 'bob', createdAt: 1 },
    },
  });
  const dispose = registerEpochLifecycle({ lockAll: () => actions.push('lock'), revoke: () => {} });
  jest.spyOn(useSecretVaultStore.getState(), 'close').mockImplementation(async () => {
    actions.push('close');
  });
  jest.mocked(SQLite.deleteDatabaseAsync).mockImplementation(async (name) => {
    if (name === EPOCH_DB) actions.push('delete');
  });
  try {
    const pending = runModuleResetLocalCleanup();
    // The durable prekey-reset marker is written before the asynchronous vault close.
    expect(actions).toEqual(['lock']);
    await pending;
    expect(actions).toEqual(['lock', 'close', 'delete']);
    expect(useSecretPeerConversationsStore.getState().records[EPOCH_ROOM]).toBeUndefined();
    expect(useSecretPeerConversationsStore.getState().records[LEGACY_ROOM]).toBeDefined();
  } finally {
    dispose();
  }
});

it('a failed epoch file deletion does not preserve invalid room-list entries after reset', async () => {
  useSecretPeerConversationsStore.setState({
    hydrated: true,
    records: { [EPOCH_ROOM]: { createdBy: 'alice', peer: 'bob', createdAt: 1 } },
  });
  jest.spyOn(useSecretVaultStore.getState(), 'close').mockResolvedValue(undefined);
  jest.mocked(SQLite.deleteDatabaseAsync).mockImplementation(async (name) => {
    if (name === EPOCH_DB) throw new Error('disk unavailable');
  });
  await runModuleResetLocalCleanup();
  expect(useSecretPeerConversationsStore.getState().records[EPOCH_ROOM]).toBeUndefined();
});
