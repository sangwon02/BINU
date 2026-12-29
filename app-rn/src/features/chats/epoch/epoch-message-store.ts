import * as SQLite from 'expo-sqlite';
import { Directory, File } from 'expo-file-system';
import { bytesToHex } from '@noble/ciphers/utils.js';
import { z } from 'zod';

import { hkdfSha256, ZERO_SALT_32 } from '@/crypto/normal/primitives';

/** All body ratchets, prekey consumption, rows, grants' recipient ledger and outbox
 * share this transaction. Control-session state/epoch keys never enter this DB. */
export interface EpochTransaction {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  list(prefix: string): Promise<{ key: string; value: string }[]>;
}
export interface EpochMessageDatabase {
  transaction<T>(work: (tx: EpochTransaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  /** Exact opened SQLite file; only module reset may remove it after close. */
  readonly storageName?: string;
}
const DATABASE_NAME = 'binu-secret-epoch-v1.db';

/** A room DB belongs to one account and one K_seal. Changing Mock/real modules must not
 * try to open another module's ciphertext with the new key. The suffix reveals neither. */
export function epochDatabaseName(key: Uint8Array, accountId: string): string {
  if (key.length !== 32 || !accountId) throw new Error('epoch_database_scope_invalid');
  const tag = hkdfSha256(
    key,
    ZERO_SALT_32,
    `binu-secret-epoch-db-name-v1:${JSON.stringify(accountId)}`,
    16,
  );
  try {
    return `binu-secret-epoch-v1-${bytesToHex(tag)}.db`;
  } finally {
    tag.fill(0);
  }
}

function isLegacyKeyMismatch(error: unknown): boolean {
  return error instanceof Error && /file is not a database/i.test(error.message);
}

function databaseFile(name: string): File {
  const directory = SQLite.defaultDatabaseDirectory as string;
  return new File(directory.startsWith('file://') ? directory : `file://${directory}`, name);
}

/** 모듈이 꺼져 있으면 방 DB 이름(K_seal 에서 나온다)을 알 수 없어 폴더에서 찾아 지운다. */
export async function deleteAllEpochDatabases(): Promise<void> {
  const root = SQLite.defaultDatabaseDirectory as string;
  const directory = new Directory(root.startsWith('file://') ? root : `file://${root}`);
  const names = directory.exists ? directory.list().map((entry) => entry.name) : [];
  for (const name of names) {
    if (/^binu-secret-epoch-v1(?:-[0-9a-f]{32})?\.db$/.test(name)) {
      await SQLite.deleteDatabaseAsync(name);
    }
  }
}

export class SqliteEpochMessageDatabase implements EpochMessageDatabase {
  private closed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private constructor(
    private readonly db: SQLite.SQLiteDatabase,
    readonly storageName: string,
  ) {}
  static async open(key: Uint8Array, accountId: string): Promise<SqliteEpochMessageDatabase> {
    if (key.length !== 32) throw new Error('epoch_database_key_length');
    const scopedName = epochDatabaseName(key, accountId);
    // An existing scoped DB must always fail closed on an unreadable key or corruption.
    if (databaseFile(scopedName).exists) return this.openNamed(key, scopedName);

    // Before this fix every module/account used the same filename. Reuse a readable legacy DB
    // so existing history survives the upgrade. An unreadable legacy DB is preserved untouched;
    // the current account+module gets its own DB instead of deleting another module's history.
    if (databaseFile(DATABASE_NAME).exists) {
      try {
        const legacy = await this.openNamed(key, DATABASE_NAME);
        const owner = await legacy.transaction((tx) => tx.get('epoch-database-owner'));
        if (owner === null || owner === accountId) return legacy;
        await legacy.close();
      } catch (error) {
        if (!isLegacyKeyMismatch(error)) throw error;
      }
    }
    return this.openNamed(key, scopedName);
  }

  private static async openNamed(
    key: Uint8Array,
    name: string,
  ): Promise<SqliteEpochMessageDatabase> {
    const db = await SQLite.openDatabaseAsync(name);
    try {
      // Only locally generated key bytes are formatted; user input always uses binding.
      await db.execAsync(`PRAGMA key = "x'${bytesToHex(key)}'";`);
      const cipher = await db.getFirstAsync<{ cipher_version?: string }>('PRAGMA cipher_version;');
      if (!cipher?.cipher_version) throw new Error('epoch_sqlcipher_required');
      // PRAGMA user_version can return zero before SQLCipher has verified page 1. A real
      // schema read is required, otherwise a wrong-key legacy DB appears to open and fails
      // only later in the chat bootstrap transaction.
      await db.getAllAsync('SELECT name FROM sqlite_master WHERE type = ?', 'table');
      const version = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;');
      if (version !== null && version.user_version !== 0 && version.user_version !== 1)
        throw new Error('epoch_database_unsupported_version');
      await db.execAsync(
        'PRAGMA user_version = 1; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; CREATE TABLE IF NOT EXISTS epoch_records (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);',
      );
      return new SqliteEpochMessageDatabase(db, name);
    } catch (error) {
      await db.closeAsync();
      throw error;
    }
  }
  async transaction<T>(work: (tx: EpochTransaction) => Promise<T>): Promise<T> {
    if (this.closed) throw new Error('epoch_database_closed');
    const run = async (): Promise<T> => {
      if (this.closed) throw new Error('epoch_database_closed');
      let result: T | undefined;
      // Expo's exclusive transaction opens another native SQLite connection. That connection
      // does not inherit this handle's SQLCipher PRAGMA key and fails with SQLITE_NOTADB.
      // The per-instance promise queue above serializes work on the keyed shared handle.
      await this.db.withTransactionAsync(async () => {
        const db = this.db;
        const tx: EpochTransaction = {
          get: async (key) =>
            (
              await db.getFirstAsync<{ value: string }>(
                'SELECT value FROM epoch_records WHERE key = ?',
                key,
              )
            )?.value ?? null,
          set: async (key, value) => {
            await db.runAsync(
              'INSERT INTO epoch_records(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
              key,
              value,
            );
          },
          remove: async (key) => {
            await db.runAsync('DELETE FROM epoch_records WHERE key = ?', key);
          },
          list: async (prefix) =>
            db.getAllAsync<{ key: string; value: string }>(
              'SELECT key,value FROM epoch_records WHERE substr(key,1,?) = ? ORDER BY key',
              prefix.length,
              prefix,
            ),
        };
        result = await work(tx);
        if (this.closed) throw new Error('epoch_database_closed_during_transaction');
      });
      return result as T;
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }
  async close(): Promise<void> {
    this.closed = true;
    await this.queue;
    await this.db.closeAsync();
  }
}

/** Strict JSON boundary for non-secret message routing metadata. u64 stays decimal text. */
export const epochStoredHeaderSchema = z
  .object({
    profile: z.literal('binu-chat-epoch-v1'),
    scope: z.literal(1),
    transportKind: z.literal(1),
    roomId: z.string().min(1).max(96),
    authorId: z.string().min(1).max(96),
    recipientId: z.string().min(1).max(96),
    secretVersion: z.number().int().min(0).max(0xffff_ffff),
    membershipEpoch: z.literal('0'),
    epochId: z.string().regex(/^(0|[1-9][0-9]{0,19})$/),
    sentAtMs: z.string().regex(/^(0|[1-9][0-9]{0,19})$/),
    messageId: z.string().regex(/^[0-9a-f]{32}$/),
    deliveryId: z.string().regex(/^[0-9a-f]{32}$/),
  })
  .strict();
