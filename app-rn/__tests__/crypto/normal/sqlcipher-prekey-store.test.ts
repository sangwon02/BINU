/**
 * SqlcipherPrekeyStore · Phase 1 M8 후속 · DB layer + self-heal 테스트.
 *
 * 커버리지:
 *   1. round-trip · one-time / signed prekey · 저장 · 로드 (bytes 보존)
 *   2. 재부팅 시뮬레이션 · store 재open 후 · 동일 데이터 로드
 *   3. popOneTimePrekey · 원자 pop · 재pop null
 *   4. rotateSignedPrekey · current→previous · new→current
 *   5. getNextOneTimePrekeyId · 재고 없으면 1 · 있으면 max+1
 *   6. saveOneTimePrekeys · 중복 id · throw
 *   7. HMAC self-heal · `openSqlcipherPrekeyStoreWithSelfHeal` 가 · 잘못된 키의
 *      · 기존 파일을 · 지우고 · 재open (session-store 규율 대칭)
 *
 * SQL 파서를 · 흉내낼 · 필요는 없고 · 이 store 가 · 쓰는 · SQL 패턴만 · Map 으로
 * 재현한다 (session-store.test 와 · 동일 · fake DB 스타일).
 */

// ─── expo-sqlite mock ──────────────────────────────────────────────────────────
// NOTE · jest.mock factory 는 · 스코프 외부 · TS 인터페이스도 참조 금지. 여기
// 안에선 · type 없이 · 순수 JS 로 · fake DB 를 재현한다 (session-store.test 규율).
jest.mock('expo-sqlite', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dbByName = new Map<string, any>();

  function createDb() {
    return {
      cipherKey: null as string | null,
      cipherVersion: '4.5.0' as string | null,
      closed: false,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      oneTime: new Map<number, any>(),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      signed: new Map<number, any>(),
      tablesCreated: new Set<string>(),
      // 이전 키로 · 봉인된 파일 시뮬레이션 (재설치 · pm clear).
      sealedWithKey: null as string | null,
      // cipher_version 이 · 빈 문자열 (SQLCipher 미활성 빌드) 시뮬레이션.
      cipherInactive: false,
      // 트랜잭션이 열려 있는가 — 중첩 거부용 (실제 SQLite 동작).
      inTransaction: false,
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function assertOpen(db: any) {
    if (db.closed) throw new Error('mock db closed');
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function makeHandle(db: any) {
    return {
      execAsync: async (sql: string) => {
        assertOpen(db);
        const trimmed = sql.trim();
        const keyMatch = trimmed.match(/PRAGMA\s+key\s*=\s*'([^']+)'/i);
        if (keyMatch) {
          db.cipherKey = keyMatch[1] ?? null;
          return;
        }
        if (/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+one_time_prekeys/i.test(trimmed)) {
          db.tablesCreated.add('one_time_prekeys');
          return;
        }
        if (/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+signed_prekeys/i.test(trimmed)) {
          db.tablesCreated.add('signed_prekeys');
          return;
        }
        if (/CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_signed_current/i.test(trimmed)) {
          db.tablesCreated.add('idx_signed_current');
          return;
        }
        if (/BEGIN|COMMIT|ROLLBACK/i.test(trimmed)) {
          return;
        }
      },
      getFirstAsync: async (sql: string, params?: unknown[]) => {
        assertOpen(db);
        const trimmed = sql.trim();
        if (/PRAGMA\s+cipher_version/i.test(trimmed)) {
          if (db.cipherInactive) return { cipher_version: '' };
          return { cipher_version: db.cipherVersion };
        }
        // signed prekey · WHERE is_current = 1
        if (/FROM\s+signed_prekeys\s+WHERE\s+is_current\s*=\s*1/i.test(trimmed)) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const entries = Array.from(db.signed.entries()) as Array<[number, any]>;
          const rows = entries.filter(([, r]) => r.is_current === 1).sort(([a], [b]) => b - a);
          const first = rows[0];
          if (!first) return null;
          const [key_id, r] = first;
          return {
            key_id,
            public_key_base64: r.pub,
            private_key_base64: r.priv,
            signature_base64: r.sig,
            timestamp_ms: r.timestamp_ms,
            is_current: r.is_current,
            created_at: r.created_at,
          };
        }
        // signed prekey · WHERE is_current = 0
        if (/FROM\s+signed_prekeys\s+WHERE\s+is_current\s*=\s*0/i.test(trimmed)) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const entries = Array.from(db.signed.entries()) as Array<[number, any]>;
          const rows = entries.filter(([, r]) => r.is_current === 0).sort(([a], [b]) => b - a);
          const first = rows[0];
          if (!first) return null;
          const [key_id, r] = first;
          return {
            key_id,
            public_key_base64: r.pub,
            private_key_base64: r.priv,
            signature_base64: r.sig,
            timestamp_ms: r.timestamp_ms,
            is_current: r.is_current,
            created_at: r.created_at,
          };
        }
        // one_time_prekeys · SELECT by id
        if (/FROM\s+one_time_prekeys\s+WHERE\s+key_id\s*=\s*\?/i.test(trimmed)) {
          const id = Number(params?.[0]);
          const r = db.oneTime.get(id);
          if (r === undefined) return null;
          return {
            key_id: id,
            public_key_base64: r.pub,
            private_key_base64: r.priv,
            created_at: r.created_at,
          };
        }
        // COUNT(*)
        if (/SELECT\s+COUNT\(\*\)\s+AS\s+count\s+FROM\s+one_time_prekeys/i.test(trimmed)) {
          return { count: db.oneTime.size };
        }
        // MAX(key_id)
        if (/SELECT\s+MAX\(key_id\)\s+AS\s+max_id\s+FROM\s+one_time_prekeys/i.test(trimmed)) {
          if (db.oneTime.size === 0) return { max_id: null };
          let max = -Infinity;
          for (const id of db.oneTime.keys()) if (id > max) max = id;
          return { max_id: max };
        }
        return null;
      },
      getAllAsync: async (sql: string) => {
        assertOpen(db);
        if (/SELECT\s+name\s+FROM\s+sqlite_master/i.test(sql)) {
          if (db.cipherKey === null) throw new Error('no key set');
          // 봉인된 파일 재open · 다른 키 → HMAC 실패 시뮬레이션.
          if (db.sealedWithKey !== null && db.sealedWithKey !== db.cipherKey) {
            throw new Error('file is not a database');
          }
          // 최초 open · 이 open 이후 · 파일은 · 현재 key 로 · 봉인된 상태로 · 유지.
          if (db.sealedWithKey === null) db.sealedWithKey = db.cipherKey;
          return [];
        }
        return [];
      },
      runAsync: async (sql: string, params?: unknown[]) => {
        assertOpen(db);
        const trimmed = sql.trim();
        // INSERT INTO one_time_prekeys
        if (/INSERT\s+INTO\s+one_time_prekeys/i.test(trimmed)) {
          const id = Number(params?.[0]);
          if (db.oneTime.has(id)) {
            throw new Error('UNIQUE constraint failed: one_time_prekeys.key_id');
          }
          db.oneTime.set(id, {
            pub: String(params?.[1]),
            priv: String(params?.[2]),
            created_at: Number(params?.[3]),
          });
          return { changes: 1, lastInsertRowId: id };
        }
        // DELETE FROM one_time_prekeys WHERE key_id = ?
        if (/DELETE\s+FROM\s+one_time_prekeys\s+WHERE\s+key_id\s*=\s*\?/i.test(trimmed)) {
          const id = Number(params?.[0]);
          const existed = db.oneTime.delete(id);
          return { changes: existed ? 1 : 0, lastInsertRowId: 0 };
        }
        // DELETE FROM signed_prekeys WHERE is_current = 0
        if (/DELETE\s+FROM\s+signed_prekeys\s+WHERE\s+is_current\s*=\s*0/i.test(trimmed)) {
          let removed = 0;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const entries = Array.from(db.signed.entries()) as Array<[number, any]>;
          for (const [id, r] of entries) {
            if (r.is_current === 0) {
              db.signed.delete(id);
              removed += 1;
            }
          }
          return { changes: removed, lastInsertRowId: 0 };
        }
        // UPDATE signed_prekeys SET is_current = 0 WHERE is_current = 1 AND key_id != ?
        if (
          /UPDATE\s+signed_prekeys\s+SET\s+is_current\s*=\s*0\s+WHERE\s+is_current\s*=\s*1\s+AND\s+key_id\s*!=\s*\?/i.test(
            trimmed,
          )
        ) {
          const skipId = Number(params?.[0]);
          let updated = 0;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const entries = Array.from(db.signed.entries()) as Array<[number, any]>;
          for (const [id, r] of entries) {
            if (r.is_current === 1 && id !== skipId) {
              r.is_current = 0;
              updated += 1;
            }
          }
          return { changes: updated, lastInsertRowId: 0 };
        }
        // INSERT OR REPLACE INTO signed_prekeys
        if (/INSERT\s+OR\s+REPLACE\s+INTO\s+signed_prekeys/i.test(trimmed)) {
          const id = Number(params?.[0]);
          db.signed.set(id, {
            pub: String(params?.[1]),
            priv: String(params?.[2]),
            sig: String(params?.[3]),
            timestamp_ms: Number(params?.[4]),
            is_current: 1,
            created_at: Number(params?.[5]),
          });
          return { changes: 1, lastInsertRowId: id };
        }
        return { changes: 0, lastInsertRowId: 0 };
      },
      withTransactionAsync: async (fn: () => Promise<void>) => {
        assertOpen(db);
        // 실제 SQLite 처럼 **중첩을 거부**한다. 같은 커넥션에서 트랜잭션이 겹치면
        // SQLite 는 'cannot start a transaction within a transaction' 으로 거부하는데,
        // fake 가 이걸 허용하면 동시 쓰기 버그가 테스트를 그냥 통과한다 —
        // 2026-09-27 에 그룹 SKDM 이 동시에 여러 개 도착해 실기기에서만 터졌다.
        if (db.inTransaction === true) {
          throw new Error('cannot start a transaction within a transaction');
        }
        db.inTransaction = true;
        // 스냅샷 · 실패 시 · 롤백. 트랜잭션 원자성 시뮬레이션.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const snapshotOneTime = new Map<number, any>(db.oneTime);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const signedEntries = Array.from(db.signed.entries()) as Array<[number, any]>;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const snapshotSigned = new Map<number, any>(signedEntries.map(([k, v]) => [k, { ...v }]));
        try {
          await fn();
        } catch (err) {
          db.oneTime.clear();
          for (const [k, v] of snapshotOneTime) db.oneTime.set(k, v);
          db.signed.clear();
          for (const [k, v] of snapshotSigned) db.signed.set(k, v);
          throw err;
        } finally {
          db.inTransaction = false;
        }
      },
      closeAsync: async () => {
        db.closed = true;
      },
    };
  }

  return {
    openDatabaseAsync: jest.fn(async (name: string) => {
      let db = dbByName.get(name);
      if (!db || db.closed) {
        if (!db) db = createDb();
        else {
          // closed 상태 · 다시 open · closed=false 로 살려 · 이전 데이터 유지
          db.closed = false;
          db.cipherKey = null;
        }
        dbByName.set(name, db);
      }
      return makeHandle(db);
    }),
    deleteDatabaseAsync: jest.fn(async (name: string) => {
      dbByName.delete(name);
    }),
    __reset: () => dbByName.clear(),
    __getDb: (name: string) => dbByName.get(name),
    __sealWithKey: (name: string, keyLiteral: string) => {
      let db = dbByName.get(name);
      if (!db) {
        db = createDb();
        dbByName.set(name, db);
      }
      db.sealedWithKey = keyLiteral;
    },
  };
});

import * as SQLite from 'expo-sqlite';

import { fromBase64, toBase64 } from '@/crypto/encoding';
import {
  SqlcipherPrekeyStore,
  openSqlcipherPrekeyStoreWithSelfHeal,
  type OneTimePrekey,
  type SignedPrekey,
} from '@/crypto/normal/prekeys';

const FIXED_KEY = new Uint8Array(32);
for (let i = 0; i < 32; i += 1) FIXED_KEY[i] = i + 1;

function u8(len: number, seed: number): Uint8Array {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) out[i] = (seed + i) & 0xff;
  return out;
}

function u8Equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function makeSigned(id: number, seed: number): SignedPrekey {
  return {
    id,
    publicKey: u8(32, seed),
    privateKey: u8(32, seed + 32),
    signature: u8(64, seed + 64),
    timestamp: 1_700_000_000_000 + id,
  };
}

function makeOneTime(id: number, seed: number): OneTimePrekey {
  return {
    id,
    publicKey: u8(32, seed),
    privateKey: u8(32, seed + 32),
  };
}

beforeEach(() => {
  const mod = SQLite as unknown as { __reset?: () => void };
  mod.__reset?.();
});

describe('SqlcipherPrekeyStore (mocked expo-sqlite)', () => {
  async function openFresh(dbName?: string): Promise<SqlcipherPrekeyStore> {
    const name = dbName ?? `prekeys-${Math.random().toString(36).slice(2)}.db`;
    const store = new SqlcipherPrekeyStore(name, FIXED_KEY);
    await store.open();
    return store;
  }

  it('round-trip · saveOneTimePrekeys + popOneTimePrekey preserves bytes', async () => {
    const store = await openFresh();
    const batch = [makeOneTime(1, 10), makeOneTime(2, 20), makeOneTime(3, 30)];
    await store.saveOneTimePrekeys(batch);

    for (const original of batch) {
      const popped = await store.popOneTimePrekey(original.id);
      expect(popped).not.toBeNull();
      expect(popped!.id).toBe(original.id);
      expect(u8Equal(popped!.publicKey, original.publicKey)).toBe(true);
      expect(u8Equal(popped!.privateKey, original.privateKey)).toBe(true);
    }
    await store.close();
  });

  it('round-trip · saveSignedPrekey + loadCurrentSignedPrekey preserves bytes', async () => {
    const store = await openFresh();
    const sp = makeSigned(1, 100);
    await store.saveSignedPrekey(sp);
    const loaded = await store.loadCurrentSignedPrekey();
    expect(loaded).not.toBeNull();
    expect(loaded!.id).toBe(1);
    expect(loaded!.timestamp).toBe(sp.timestamp);
    expect(u8Equal(loaded!.publicKey, sp.publicKey)).toBe(true);
    expect(u8Equal(loaded!.privateKey, sp.privateKey)).toBe(true);
    expect(u8Equal(loaded!.signature, sp.signature)).toBe(true);
    await store.close();
  });

  it('restart-simulation · reopen sees the same data', async () => {
    const dbName = `prekeys-restart-${Math.random().toString(36).slice(2)}.db`;
    const first = await openFresh(dbName);
    const batch = [makeOneTime(11, 111), makeOneTime(12, 122)];
    await first.saveOneTimePrekeys(batch);
    const sp = makeSigned(7, 700);
    await first.saveSignedPrekey(sp);
    await first.close();

    // Second store instance opens the same DB — data persists (no new master key).
    const second = new SqlcipherPrekeyStore(dbName, FIXED_KEY);
    await second.open();
    expect(await second.countAvailableOneTimePrekeys()).toBe(2);
    expect(await second.getNextOneTimePrekeyId()).toBe(13);
    const popped = await second.popOneTimePrekey(11);
    expect(popped).not.toBeNull();
    expect(u8Equal(popped!.publicKey, batch[0]!.publicKey)).toBe(true);
    const loadedSigned = await second.loadCurrentSignedPrekey();
    expect(loadedSigned).not.toBeNull();
    expect(loadedSigned!.id).toBe(7);
    expect(u8Equal(loadedSigned!.signature, sp.signature)).toBe(true);
    await second.close();
  });

  it('popOneTimePrekey · atomic · second pop returns null', async () => {
    const store = await openFresh();
    await store.saveOneTimePrekeys([makeOneTime(5, 55)]);
    const first = await store.popOneTimePrekey(5);
    expect(first).not.toBeNull();
    const again = await store.popOneTimePrekey(5);
    expect(again).toBeNull();
    // Unknown id also returns null.
    expect(await store.popOneTimePrekey(9999)).toBeNull();
    await store.close();
  });

  it('countAvailableOneTimePrekeys reflects pop', async () => {
    const store = await openFresh();
    await store.saveOneTimePrekeys([makeOneTime(1, 1), makeOneTime(2, 2), makeOneTime(3, 3)]);
    expect(await store.countAvailableOneTimePrekeys()).toBe(3);
    await store.popOneTimePrekey(2);
    expect(await store.countAvailableOneTimePrekeys()).toBe(2);
    await store.close();
  });

  it('getNextOneTimePrekeyId · 1 when empty · max+1 otherwise', async () => {
    const store = await openFresh();
    expect(await store.getNextOneTimePrekeyId()).toBe(1);
    await store.saveOneTimePrekeys([makeOneTime(1, 1), makeOneTime(2, 2)]);
    expect(await store.getNextOneTimePrekeyId()).toBe(3);
    // pop of max · still uses last MAX (id 1 remaining → next = 2)
    await store.popOneTimePrekey(2);
    expect(await store.getNextOneTimePrekeyId()).toBe(2);
    await store.close();
  });

  it('saveOneTimePrekeys · duplicate id throws (batch rolls back)', async () => {
    const store = await openFresh();
    await store.saveOneTimePrekeys([makeOneTime(1, 1)]);
    await expect(store.saveOneTimePrekeys([makeOneTime(2, 2), makeOneTime(1, 3)])).rejects.toThrow(
      /duplicate/,
    );
    // rollback: id 2 must NOT have been persisted despite being processed first.
    expect(await store.countAvailableOneTimePrekeys()).toBe(1);
    expect(await store.popOneTimePrekey(2)).toBeNull();
    await store.close();
  });

  it('rotateSignedPrekey · current → previous · new → current', async () => {
    const store = await openFresh();
    const sp1 = makeSigned(1, 100);
    const sp2 = makeSigned(2, 200);
    const sp3 = makeSigned(3, 300);
    await store.saveSignedPrekey(sp1);
    await store.rotateSignedPrekey(sp2);

    let cur = await store.loadCurrentSignedPrekey();
    let prev = await store.loadPreviousSignedPrekey();
    expect(cur!.id).toBe(2);
    expect(prev!.id).toBe(1);

    // Second rotate · sp3 becomes current · sp2 becomes previous · sp1 evicted.
    await store.rotateSignedPrekey(sp3);
    cur = await store.loadCurrentSignedPrekey();
    prev = await store.loadPreviousSignedPrekey();
    expect(cur!.id).toBe(3);
    expect(prev!.id).toBe(2);
    await store.close();
  });

  it('open() before close() is idempotent', async () => {
    const store = await openFresh();
    await store.open();
    await store.saveOneTimePrekeys([makeOneTime(1, 1)]);
    expect(await store.countAvailableOneTimePrekeys()).toBe(1);
    await store.close();
  });

  it('operations before open() throw not-opened', async () => {
    const store = new SqlcipherPrekeyStore(
      `not-open-${Math.random().toString(36).slice(2)}.db`,
      FIXED_KEY,
    );
    await expect(store.countAvailableOneTimePrekeys()).rejects.toThrow(/not opened/);
    await expect(store.popOneTimePrekey(1)).rejects.toThrow(/not opened/);
  });

  it('base64 encoding of stored bytes is lossless (32B / 64B)', async () => {
    const store = await openFresh();
    // Force · all 0xff · to make encoding boundary explicit.
    const record: SignedPrekey = {
      id: 42,
      publicKey: new Uint8Array(32).fill(0xff),
      privateKey: new Uint8Array(32).fill(0x00),
      signature: new Uint8Array(64).map((_, i) => (i * 13) & 0xff),
      timestamp: 999,
    };
    await store.saveSignedPrekey(record);
    const loaded = await store.loadCurrentSignedPrekey();
    expect(loaded).not.toBeNull();
    expect(u8Equal(loaded!.publicKey, record.publicKey)).toBe(true);
    expect(u8Equal(loaded!.privateKey, record.privateKey)).toBe(true);
    expect(u8Equal(loaded!.signature, record.signature)).toBe(true);
    // Sanity: mock stored value should be base64 of original.
    const mod = SQLite as unknown as { __getDb: (n: string) => unknown };
    void mod;
    // Round-trip through fromBase64(toBase64(x)) must equal identity.
    const b = toBase64(record.publicKey);
    expect(u8Equal(fromBase64(b), record.publicKey)).toBe(true);
    await store.close();
  });
});

describe('openSqlcipherPrekeyStoreWithSelfHeal · HMAC self-heal', () => {
  it('self-heals when the file is sealed with a different key (re-install / pm clear)', async () => {
    const dbName = `prekeys-selfheal-${Math.random().toString(36).slice(2)}.db`;
    // Seal the file with an OLD key literal that does NOT match FIXED_KEY.
    const mod = SQLite as unknown as {
      __sealWithKey: (name: string, key: string) => void;
      __getDb: (name: string) => unknown;
      deleteDatabaseAsync: jest.Mock;
    };
    // Take the toBase64 of a different key.
    const oldKey = new Uint8Array(32).fill(0xaa);
    mod.__sealWithKey(dbName, toBase64(oldKey));

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // Now try to open with FIXED_KEY — first attempt HMAC fails, self-heal deletes,
      // second attempt succeeds against a fresh file.
      const store = await openSqlcipherPrekeyStoreWithSelfHeal(FIXED_KEY, dbName);
      // The store should be usable · new file · no data.
      expect(await store.countAvailableOneTimePrekeys()).toBe(0);
      await store.saveOneTimePrekeys([makeOneTime(1, 1)]);
      expect(await store.countAvailableOneTimePrekeys()).toBe(1);
      // deleteDatabaseAsync must have been called once for the self-heal path.
      expect(mod.deleteDatabaseAsync).toHaveBeenCalledWith(dbName);
      await store.close();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('passes through non-key-mismatch errors without deleting the file', async () => {
    // Simulate cipher_version empty (SQLCipher inactive) — must NOT delete file.
    const dbName = `prekeys-inactive-${Math.random().toString(36).slice(2)}.db`;
    // Reach into the mock to flip cipherInactive before open.
    const mod = SQLite as unknown as {
      openDatabaseAsync: jest.Mock;
      deleteDatabaseAsync: jest.Mock;
      __getDb: (name: string) => { cipherInactive: boolean } | undefined;
    };
    // Prime a db entry with cipherInactive=true.
    await mod.openDatabaseAsync(dbName); // creates the entry
    const dbEntry = mod.__getDb(dbName);
    if (dbEntry) dbEntry.cipherInactive = true;
    // Reset delete-tracker to observe non-invocation.
    mod.deleteDatabaseAsync.mockClear();

    await expect(openSqlcipherPrekeyStoreWithSelfHeal(FIXED_KEY, dbName)).rejects.toThrow(
      /SQLCipher inactive/,
    );
    expect(mod.deleteDatabaseAsync).not.toHaveBeenCalled();
  });
});

describe('동시 쓰기 · 트랜잭션 직렬화', () => {
  /**
   * 같은 커넥션에서 트랜잭션이 겹치면 SQLite 는 거부한다. 이 스토어는 커넥션이
   * 하나인데 호출부가 동시에 들어온다 — 그룹 SKDM 은 한 번에 여러 프레임이 도착하고
   * 각 프레임이 `popOneTimePrekeyForRespond` 로 여기에 쓴다.
   *
   * 직렬화 큐가 없을 때 실기기·에뮬에서 이렇게 터졌다 (2026-09-27):
   *   cannot start a transaction within a transaction
   *   cannot rollback - no transaction is active
   * 그러면 그 프레임이 ACK 되지 않아 서버가 무한 재전송하고 그룹 채팅이 안 열린다.
   */
  it('동시에 들어온 쓰기가 중첩 트랜잭션으로 터지지 않는다', async () => {
    const dbName = `prekeys-concurrent-${Math.random().toString(36).slice(2)}.db`;
    const store = new SqlcipherPrekeyStore(dbName, FIXED_KEY);
    await store.open();

    await store.saveOneTimePrekeys([
      makeOneTime(1, 10),
      makeOneTime(2, 20),
      makeOneTime(3, 30),
      makeOneTime(4, 40),
    ]);

    // 한 틱에 전부 던진다 — await 를 걸지 않으므로 큐가 없으면 그대로 겹친다.
    const results = await Promise.allSettled([
      store.popOneTimePrekey(1),
      store.popOneTimePrekey(2),
      store.popOneTimePrekey(3),
      store.saveSignedPrekey(makeSigned(7, 70)),
    ]);

    for (const r of results) {
      expect(r.status).toBe('fulfilled');
    }
    // 세 개 모두 실제로 소비됐다 (하나라도 롤백되면 남아 있다).
    expect(await store.popOneTimePrekey(1)).toBeNull();
    expect(await store.popOneTimePrekey(2)).toBeNull();
    expect(await store.popOneTimePrekey(3)).toBeNull();

    await store.close();
  });
});
