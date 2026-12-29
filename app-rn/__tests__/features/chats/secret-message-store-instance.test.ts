jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(32) }));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(),
  deleteDatabaseAsync: jest.fn(async () => undefined),
}));

import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';

import { SECRET_DB_KEY_SLOT, SECRET_DB_NAME } from '@/features/chats/secret-message-db';
import {
  purgeSecretPersistence,
  secretMessageStore,
} from '@/features/chats/secret-message-store-instance';

/**
 * #82 composition guard. `purgeSecretPersistence()` is the logout wipe and MUST
 * run BOTH halves: drop the rows (`clearAll`) AND delete the encrypted DB file +
 * per-install SQLCipher key (`deleteSecretDatabase`). Each half is covered on its
 * own (secret-message-store.test / secret-message-db-logout.test) and
 * performLogout is tested with a stubbed `purgeSecretStore` — but nothing
 * asserted the composing function itself calls both. So silently dropping the
 * `deleteSecretDatabase()` line would leave the SQLCipher key + DB surviving
 * logout (the shared-device exposure #79 fixed) with every other test still green.
 *
 * We assert the real wipe path is reached (its SecureStore/SQLite side-effects)
 * rather than spying the module export, so the test also proves the key+file are
 * actually targeted.
 */
describe('purgeSecretPersistence (logout composition)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('runs clearAll AND deleteSecretDatabase (key slot + DB file wipe)', async () => {
    const clearAll = jest.spyOn(secretMessageStore, 'clearAll').mockResolvedValue(undefined);

    await purgeSecretPersistence();

    expect(clearAll).toHaveBeenCalledTimes(1);
    // deleteSecretDatabase ran end-to-end: it removes the per-install SQLCipher
    // key and the encrypted DB file. Dropping the call from purge fails both.
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(SECRET_DB_KEY_SLOT);
    expect(SQLite.deleteDatabaseAsync).toHaveBeenCalledWith(SECRET_DB_NAME);
  });

  it('drops the rows BEFORE deleting the DB file/key (clearAll precedes the wipe)', async () => {
    const clearAll = jest.spyOn(secretMessageStore, 'clearAll').mockResolvedValue(undefined);

    await purgeSecretPersistence();

    expect(clearAll.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(SQLite.deleteDatabaseAsync).mock.invocationCallOrder[0],
    );
  });
});
