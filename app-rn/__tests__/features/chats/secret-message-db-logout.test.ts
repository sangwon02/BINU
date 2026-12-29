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

import {
  deleteSecretDatabase,
  SECRET_DB_KEY_SLOT,
  SECRET_DB_NAME,
} from '@/features/chats/secret-message-db';

/**
 * Logout security (R-1): the per-install SQLCipher key is NOT per-user, so it
 * MUST be deleted on logout or a different user on the same device could read the
 * prior user's secret ciphertext + metadata at rest. The encrypted DB file is
 * dropped too so the next session starts fresh.
 */
describe('deleteSecretDatabase (logout key + file wipe)', () => {
  it('deletes the per-install SQLCipher key and the encrypted DB file', async () => {
    await deleteSecretDatabase();
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(SECRET_DB_KEY_SLOT);
    expect(SQLite.deleteDatabaseAsync).toHaveBeenCalledWith(SECRET_DB_NAME);
  });

  it('targets the documented slot/name', () => {
    expect(SECRET_DB_KEY_SLOT).toBe('binu.secret-db-key');
    expect(SECRET_DB_NAME).toBe('binu-secret.db');
  });
});
