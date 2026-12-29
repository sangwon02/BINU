import * as SQLite from 'expo-sqlite';
import { bytesToHex } from '@noble/ciphers/utils.js';

import {
  epochDatabaseName,
  SqliteEpochMessageDatabase,
} from '@/features/chats/epoch/epoch-message-store';

jest.mock('expo-sqlite', () => {
  const files = new Map<string, { key: string | null; owner: string | null }>();
  const opened: string[] = [];
  return {
    defaultDatabaseDirectory: '/app/SQLite',
    __files: files,
    __opened: opened,
    openDatabaseAsync: jest.fn(async (name: string) => {
      opened.push(name);
      if (!files.has(name)) files.set(name, { key: null, owner: null });
      const file = files.get(name)!;
      let appliedKey = '';
      const execAsync = jest.fn(async (sql: string) => {
        const key = sql.match(/PRAGMA key = "x'([0-9a-f]+)'"/);
        if (key) appliedKey = key[1];
        if (sql.includes('CREATE TABLE') && file.key === null) file.key = appliedKey;
      });
      const getFirstAsync = jest.fn(async (sql: string, key?: string) => {
        if (sql.includes('cipher_version')) return { cipher_version: '4.5.0' };
        if (sql.includes('user_version')) {
          if (file.key !== null && file.key !== appliedKey)
            throw new Error('Error code 26: file is not a database');
          return { user_version: 1 };
        }
        if (key === 'epoch-database-owner')
          return file.owner === null ? null : { value: file.owner };
        return null;
      });
      const db = {
        execAsync,
        getFirstAsync,
        getAllAsync: jest.fn(async () => {
          if (file.key !== null && file.key !== appliedKey)
            throw new Error('Error code 26: file is not a database');
          return [];
        }),
        withExclusiveTransactionAsync: jest.fn(async () => {
          throw new Error('unkeyed exclusive connection');
        }),
        withTransactionAsync: jest.fn(async (work: () => unknown) => work()),
        closeAsync: jest.fn(async () => undefined),
      };
      return db;
    }),
  };
});

jest.mock('expo-file-system', () => {
  const sqlite = jest.requireMock('expo-sqlite');
  return {
    File: class {
      readonly name: string;
      constructor(_directory: string, name: string) {
        this.name = name;
      }
      get exists() {
        return sqlite.__files.has(this.name);
      }
    },
  };
});

const legacyName = 'binu-secret-epoch-v1.db';
const keyA = new Uint8Array(32).fill(0x11);
const keyB = new Uint8Array(32).fill(0x22);
const mock = SQLite as typeof SQLite & {
  __files: Map<string, { key: string | null; owner: string | null }>;
  __opened: string[];
};

beforeEach(() => {
  mock.__files.clear();
  mock.__opened.length = 0;
});

it('uses distinct opaque filenames for each account and module key', () => {
  expect(epochDatabaseName(keyA, 'alice')).not.toBe(epochDatabaseName(keyB, 'alice'));
  expect(epochDatabaseName(keyA, 'alice')).not.toBe(epochDatabaseName(keyA, 'bob'));
  expect(epochDatabaseName(keyA, 'alice')).not.toContain('alice');
});

it('preserves an unreadable legacy DB and opens a scoped DB for the new module', async () => {
  mock.__files.set(legacyName, { key: bytesToHex(keyA), owner: 'alice' });
  const opened = await SqliteEpochMessageDatabase.open(keyB, 'alice');
  expect(mock.__opened).toEqual([legacyName, epochDatabaseName(keyB, 'alice')]);
  expect(mock.__files.get(legacyName)).toEqual({ key: bytesToHex(keyA), owner: 'alice' });
  await opened.close();
});

it('continues to use a readable legacy DB and its history', async () => {
  mock.__files.set(legacyName, { key: bytesToHex(keyA), owner: 'alice' });
  const opened = await SqliteEpochMessageDatabase.open(keyA, 'alice');
  expect(mock.__opened).toEqual([legacyName]);
  await opened.close();
});

it('reads records through the keyed shared connection, never an exclusive one', async () => {
  const opened = await SqliteEpochMessageDatabase.open(keyA, 'alice');
  await expect(opened.transaction((tx) => tx.get('epoch-database-owner'))).resolves.toBeNull();
  await opened.close();
});

it('does not reuse another account’s readable legacy DB', async () => {
  mock.__files.set(legacyName, { key: bytesToHex(keyA), owner: 'alice' });
  const opened = await SqliteEpochMessageDatabase.open(keyA, 'bob');
  expect(mock.__opened).toEqual([legacyName, epochDatabaseName(keyA, 'bob')]);
  await opened.close();
});

it('fails closed if the current scoped DB cannot be decrypted', async () => {
  const scopedName = epochDatabaseName(keyA, 'alice');
  mock.__files.set(scopedName, { key: bytesToHex(keyB), owner: 'alice' });
  await expect(SqliteEpochMessageDatabase.open(keyA, 'alice')).rejects.toThrow(
    'file is not a database',
  );
  expect(mock.__opened).toEqual([scopedName]);
});
