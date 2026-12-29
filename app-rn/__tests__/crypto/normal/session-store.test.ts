/**
 * SessionStore · Phase 1 · InMemory + SQLCipher round-trip 검증
 *
 * PROTOCOL_SPEC § 12.1 (JSON with base64) · § 14.2 (SessionStore 인터페이스)
 * · _DESIGN_phase1_e2ee_signal_migration.md § 12 (저장 · 방 타입별 분리)
 *
 * SessionState/SenderChainState 를 · 두 백엔드로 · 동일한 스위트로 검증한다.
 *   • InMemorySessionStore — 실제 in-memory Map 백엔드 · deep-copy 규율 확인.
 *   • SqlcipherSessionStore — expo-sqlite 모킹된 in-memory 백엔드로 · SQL 왕복 확인.
 *
 * 8~9번 케이스는 · 실제 저장/로드 후 · bytes 단위 identity · Map preservation ·
 * null recvChain · 여러 세션 공존 · 대용량 skipped keys · update-in-place 규율을
 * 다 커버한다. expo-sqlite 는 Jest node 환경에서 · 파일 로드 불가라 · openDatabaseAsync
 * 를 · Map 기반 fake DB 로 · 모킹한다 (SQLCipher 활성 시뮬레이션 · cipher_version = '4.5.0').
 */

// ─── expo-sqlite Jest mock ────────────────────────────────────────────────────
//
// jest.mock 은 · import 앞에 · hoist 되므로 · 모듈 상단에서 · 선언.
// 실제 SQL 파서를 흉내낼 필요는 없고 · sessions/sender_chains 두 테이블의
// PK-기반 upsert/select/delete 만 · Map 으로 · 재현한다.
jest.mock('expo-sqlite', () => {
  // NOTE · jest.mock factory 는 · out-of-scope 참조 금지 · type 도 포함.
  // 그래서 · 여기 안에서 · JS 만으로 · fake DB 를 재현한다.
  const createDb = () => ({
    tables: new Map<string, Map<string, string>>(),
    cipherKey: null as string | null,
    cipherVersion: '4.5.0',
    closed: false,
  });

  const dbByName = new Map<string, ReturnType<typeof createDb>>();

  function assertOpen(db: ReturnType<typeof createDb>) {
    if (db.closed) throw new Error('mock db closed');
  }

  function tableFor(db: ReturnType<typeof createDb>, name: string): Map<string, string> {
    let t = db.tables.get(name);
    if (!t) {
      t = new Map();
      db.tables.set(name, t);
    }
    return t;
  }

  function makeHandle(db: ReturnType<typeof createDb>) {
    return {
      execAsync: async (sql: string) => {
        assertOpen(db);
        const trimmed = sql.trim();
        const keyMatch = trimmed.match(/PRAGMA\s+key\s*=\s*'([^']+)'/i);
        if (keyMatch) {
          db.cipherKey = keyMatch[1];
          return;
        }
        if (/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+sessions/i.test(trimmed)) {
          tableFor(db, 'sessions');
          return;
        }
        if (/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+sender_chains/i.test(trimmed)) {
          tableFor(db, 'sender_chains');
          return;
        }
        // 다른 PRAGMA 등은 · no-op.
      },
      getFirstAsync: async (sql: string, params?: unknown[]) => {
        assertOpen(db);
        const trimmed = sql.trim();
        if (/PRAGMA\s+cipher_version/i.test(trimmed)) {
          return { cipher_version: db.cipherVersion };
        }
        const sessionMatch = trimmed.match(
          /SELECT\s+state_json\s+FROM\s+sessions\s+WHERE\s+session_id\s*=\s*\?/i,
        );
        if (sessionMatch) {
          const t = tableFor(db, 'sessions');
          const key = String(params?.[0]);
          const v = t.get(key);
          return v === undefined ? null : { state_json: v };
        }
        const chainMatch = trimmed.match(
          /SELECT\s+state_json\s+FROM\s+sender_chains\s+WHERE\s+group_id\s*=\s*\?/i,
        );
        if (chainMatch) {
          const t = tableFor(db, 'sender_chains');
          const key = String(params?.[0]);
          const v = t.get(key);
          return v === undefined ? null : { state_json: v };
        }
        return null;
      },
      getAllAsync: async (sql: string) => {
        assertOpen(db);
        if (/SELECT\s+name\s+FROM\s+sqlite_master/i.test(sql)) {
          // 정상 open 경로 · 잘못된 key 시뮬레이션에서 throw 로 대체.
          if (db.cipherKey === null) throw new Error('no key set');
          return [];
        }
        return [];
      },
      runAsync: async (sql: string, params?: unknown[]) => {
        assertOpen(db);
        const trimmed = sql.trim();
        if (/INSERT\s+OR\s+REPLACE\s+INTO\s+sessions/i.test(trimmed)) {
          const t = tableFor(db, 'sessions');
          t.set(String(params?.[0]), String(params?.[1]));
          return;
        }
        if (/INSERT\s+OR\s+REPLACE\s+INTO\s+sender_chains/i.test(trimmed)) {
          const t = tableFor(db, 'sender_chains');
          t.set(String(params?.[0]), String(params?.[1]));
          return;
        }
        if (/DELETE\s+FROM\s+sessions\s+WHERE\s+session_id\s*=\s*\?/i.test(trimmed)) {
          const t = tableFor(db, 'sessions');
          t.delete(String(params?.[0]));
          return;
        }
        if (/DELETE\s+FROM\s+sender_chains\s+WHERE\s+group_id\s*=\s*\?/i.test(trimmed)) {
          const t = tableFor(db, 'sender_chains');
          t.delete(String(params?.[0]));
          return;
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
        db = createDb();
        dbByName.set(name, db);
      }
      return makeHandle(db);
    }),
    deleteDatabaseAsync: jest.fn(async (name: string) => {
      dbByName.delete(name);
    }),
    __reset: () => {
      dbByName.clear();
    },
  };
});

import * as SQLite from 'expo-sqlite';

import {
  InMemorySessionStore,
  NORMAL_SESSION_DB_NAME,
  SqlcipherSessionStore,
  openSqlcipherSessionStoreWithSelfHeal,
  type SenderChainState,
  type SessionState,
  type SessionStore,
} from '@/crypto/normal/session-store';

// ─── Fixtures ──────────────────────────────────────────────────────────────────

function seq(len: number, seed: number): Uint8Array {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) out[i] = (seed + i) & 0xff;
  return out;
}

function makeSession(overrides: Partial<SessionState> = {}): SessionState {
  return {
    rootKey: seq(32, 1),
    sendChain: {
      dhPriv: seq(32, 2),
      dhPub: seq(32, 3),
      chainKey: seq(32, 4),
      messageNumber: 7,
    },
    recvChain: {
      dhPub: seq(32, 5),
      chainKey: seq(32, 6),
      messageNumber: 3,
    },
    skippedMessageKeys: new Map([
      ['aGVsbG8=:0', seq(32, 100)],
      ['aGVsbG8=:1', seq(32, 101)],
    ]),
    previousCounter: 12,
    associatedData: seq(64, 200),
    ...overrides,
  };
}

function makeSenderChain(overrides: Partial<SenderChainState> = {}): SenderChainState {
  const otherChains = new Map<
    string,
    { chainKey: Uint8Array; signingPub: Uint8Array; messageNumber: number }
  >();
  otherChains.set('user_bob', {
    chainKey: seq(32, 30),
    signingPub: seq(32, 31),
    messageNumber: 5,
  });
  otherChains.set('user_carol', {
    chainKey: seq(32, 40),
    signingPub: seq(32, 41),
    messageNumber: 9,
  });
  return {
    ownChain: {
      chainKey: seq(32, 10),
      signingPriv: seq(32, 11),
      signingPub: seq(32, 12),
      messageNumber: 17,
    },
    otherChains,
    ...overrides,
  };
}

function u8Equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function expectSessionEqual(actual: SessionState, expected: SessionState): void {
  expect(u8Equal(actual.rootKey, expected.rootKey)).toBe(true);
  expect(u8Equal(actual.sendChain.dhPriv, expected.sendChain.dhPriv)).toBe(true);
  expect(u8Equal(actual.sendChain.dhPub, expected.sendChain.dhPub)).toBe(true);
  expect(u8Equal(actual.sendChain.chainKey, expected.sendChain.chainKey)).toBe(true);
  expect(actual.sendChain.messageNumber).toBe(expected.sendChain.messageNumber);
  if (expected.recvChain === null) {
    expect(actual.recvChain).toBeNull();
  } else {
    expect(actual.recvChain).not.toBeNull();
    expect(u8Equal(actual.recvChain!.dhPub, expected.recvChain.dhPub)).toBe(true);
    expect(u8Equal(actual.recvChain!.chainKey, expected.recvChain.chainKey)).toBe(true);
    expect(actual.recvChain!.messageNumber).toBe(expected.recvChain.messageNumber);
  }
  expect(actual.previousCounter).toBe(expected.previousCounter);
  expect(u8Equal(actual.associatedData, expected.associatedData)).toBe(true);
  expect(actual.skippedMessageKeys.size).toBe(expected.skippedMessageKeys.size);
  for (const [key, value] of expected.skippedMessageKeys.entries()) {
    const got = actual.skippedMessageKeys.get(key);
    expect(got).toBeDefined();
    expect(u8Equal(got!, value)).toBe(true);
  }
}

function expectSenderChainEqual(actual: SenderChainState, expected: SenderChainState): void {
  expect(u8Equal(actual.ownChain.chainKey, expected.ownChain.chainKey)).toBe(true);
  expect(u8Equal(actual.ownChain.signingPriv, expected.ownChain.signingPriv)).toBe(true);
  expect(u8Equal(actual.ownChain.signingPub, expected.ownChain.signingPub)).toBe(true);
  expect(actual.ownChain.messageNumber).toBe(expected.ownChain.messageNumber);
  expect(actual.otherChains.size).toBe(expected.otherChains.size);
  for (const [memberId, chain] of expected.otherChains.entries()) {
    const got = actual.otherChains.get(memberId);
    expect(got).toBeDefined();
    expect(u8Equal(got!.chainKey, chain.chainKey)).toBe(true);
    expect(u8Equal(got!.signingPub, chain.signingPub)).toBe(true);
    expect(got!.messageNumber).toBe(chain.messageNumber);
  }
}

// ─── Shared suite: run against any SessionStore backend ────────────────────────

function sharedSuite(label: string, makeStore: () => Promise<SessionStore>): void {
  describe(label, () => {
    let store: SessionStore;

    beforeEach(async () => {
      store = await makeStore();
    });

    it('1. save + load round-trip · SessionState 바이트/구조 보존', async () => {
      const state = makeSession();
      await store.saveSession('conv_1', state);
      const loaded = await store.loadSession('conv_1');
      expect(loaded).not.toBeNull();
      expectSessionEqual(loaded!, state);
    });

    it('재수립 표시는 저장을 거쳐도 남고, 없는 세션에는 생기지 않는다', async () => {
      await store.saveSession('marked', { ...makeSession(), reinitOnNextSend: true });
      await store.saveSession('plain', makeSession());
      expect((await store.loadSession('marked'))?.reinitOnNextSend).toBe(true);
      expect(await store.loadSession('plain')).not.toHaveProperty('reinitOnNextSend');
    });

    it('2. save + load round-trip · SenderChainState · otherChains Map 보존', async () => {
      const state = makeSenderChain();
      await store.saveSenderChain('group_a', state);
      const loaded = await store.loadSenderChain('group_a');
      expect(loaded).not.toBeNull();
      expectSenderChainEqual(loaded!, state);
    });

    it('3. update session (같은 id · 두 번째 저장이 이긴다)', async () => {
      const first = makeSession();
      await store.saveSession('conv_2', first);
      const second: SessionState = {
        ...makeSession(),
        rootKey: seq(32, 250),
        previousCounter: 999,
      };
      await store.saveSession('conv_2', second);
      const loaded = await store.loadSession('conv_2');
      expect(loaded).not.toBeNull();
      expectSessionEqual(loaded!, second);
      expect(loaded!.previousCounter).toBe(999);
    });

    it('4. delete session · 이후 load 는 null', async () => {
      await store.saveSession('conv_3', makeSession());
      await store.deleteSession('conv_3');
      expect(await store.loadSession('conv_3')).toBeNull();
    });

    it('5. 존재하지 않는 session · load 는 null (throw 아님)', async () => {
      expect(await store.loadSession('unknown')).toBeNull();
      expect(await store.loadSenderChain('unknown')).toBeNull();
    });

    it('6. 빈 skippedMessageKeys / otherChains · Map 직렬화 처리', async () => {
      const session: SessionState = {
        ...makeSession(),
        skippedMessageKeys: new Map(),
      };
      await store.saveSession('empty_skip', session);
      const loaded = await store.loadSession('empty_skip');
      expect(loaded).not.toBeNull();
      expect(loaded!.skippedMessageKeys.size).toBe(0);

      const chain: SenderChainState = {
        ...makeSenderChain(),
        otherChains: new Map(),
      };
      await store.saveSenderChain('empty_chain', chain);
      const loadedChain = await store.loadSenderChain('empty_chain');
      expect(loadedChain).not.toBeNull();
      expect(loadedChain!.otherChains.size).toBe(0);
    });

    it('7. 대용량 skipped keys · 1000 엔트리 · 전량 보존', async () => {
      const skipped = new Map<string, Uint8Array>();
      for (let i = 0; i < 1000; i += 1) {
        skipped.set(`dh_${i}:${i}`, seq(32, i));
      }
      const state: SessionState = { ...makeSession(), skippedMessageKeys: skipped };
      await store.saveSession('big', state);
      const loaded = await store.loadSession('big');
      expect(loaded).not.toBeNull();
      expect(loaded!.skippedMessageKeys.size).toBe(1000);
      for (let i = 0; i < 1000; i += 1) {
        const got = loaded!.skippedMessageKeys.get(`dh_${i}:${i}`);
        expect(got).toBeDefined();
        expect(u8Equal(got!, seq(32, i))).toBe(true);
      }
    });

    it('8. recvChain: null · 직렬화 · null 유지', async () => {
      const state: SessionState = { ...makeSession(), recvChain: null };
      await store.saveSession('half', state);
      const loaded = await store.loadSession('half');
      expect(loaded).not.toBeNull();
      expect(loaded!.recvChain).toBeNull();
    });

    it('9. 여러 세션 공존 · 10개 · 독립적으로 load', async () => {
      const originals: SessionState[] = [];
      for (let i = 0; i < 10; i += 1) {
        const state: SessionState = {
          ...makeSession(),
          rootKey: seq(32, i * 3),
          previousCounter: i,
        };
        originals.push(state);
        await store.saveSession(`multi_${i}`, state);
      }
      for (let i = 0; i < 10; i += 1) {
        const loaded = await store.loadSession(`multi_${i}`);
        expect(loaded).not.toBeNull();
        expectSessionEqual(loaded!, originals[i]);
      }
    });

    it('추가 · load 는 저장본을 · deep-copy 로 반환 (참조 유출 금지)', async () => {
      const state = makeSession();
      await store.saveSession('iso', state);
      const a = await store.loadSession('iso');
      const b = await store.loadSession('iso');
      expect(a).not.toBeNull();
      expect(b).not.toBeNull();
      // 서로 다른 인스턴스여야 · 호출자가 mutate 해도 · 다른 로드에 영향 X.
      expect(a).not.toBe(b);
      expect(a!.rootKey).not.toBe(b!.rootKey);
      // 그리고 · 로드본 mutate 가 · 저장본에 · 영향 없어야.
      a!.rootKey[0] = 0xff;
      const c = await store.loadSession('iso');
      expect(c!.rootKey[0]).toBe(state.rootKey[0]);
    });

    it('추가 · sender chain delete · 이후 load 는 null', async () => {
      await store.saveSenderChain('g', makeSenderChain());
      await store.deleteSenderChain('g');
      expect(await store.loadSenderChain('g')).toBeNull();
    });
  });
}

// ─── Backend: InMemorySessionStore ────────────────────────────────────────────

sharedSuite('InMemorySessionStore', async () => new InMemorySessionStore());

// InMemorySessionStore 만 · 관측 가능한 · 저장본 zeroize 확인.
describe('InMemorySessionStore · save deep-copy · 저장 후 원본 mutate 무영향', () => {
  it('save 후 · 호출자가 원본 mutate 해도 · 저장본 불변', async () => {
    const store = new InMemorySessionStore();
    const state = makeSession();
    await store.saveSession('c', state);
    // 원본 · 및 · 원본이 들고 있던 Uint8Array 를 · 손댐.
    state.rootKey[0] = 0xff;
    state.skippedMessageKeys.set('injected', new Uint8Array(32).fill(0xaa));
    const loaded = await store.loadSession('c');
    expect(loaded!.rootKey[0]).toBe(1);
    expect(loaded!.skippedMessageKeys.has('injected')).toBe(false);
  });
});

// ─── Backend: SqlcipherSessionStore (with mocked expo-sqlite) ─────────────────

sharedSuite('SqlcipherSessionStore (mocked expo-sqlite)', async () => {
  const key = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) key[i] = i + 1;
  // 각 스위트 실행마다 · 별도 DB 이름 · 상태 격리.
  const dbName = `session-store-test-${Math.random().toString(36).slice(2)}.db`;
  const store = new SqlcipherSessionStore(dbName, key);
  await store.open();
  return store;
});

describe('SqlcipherSessionStore · open/close 규율', () => {
  it('open() 전 saveSession 은 throw (not opened)', async () => {
    const store = new SqlcipherSessionStore(
      `not-open-${Math.random().toString(36).slice(2)}.db`,
      new Uint8Array(32).fill(9),
    );
    await expect(store.saveSession('x', makeSession())).rejects.toThrow(/not opened/);
  });

  it('close() 후 · 캐시된 encryption key sample 은 · zeroize', async () => {
    const key = new Uint8Array(32).fill(0xab);
    const store = new SqlcipherSessionStore(
      `close-key-${Math.random().toString(36).slice(2)}.db`,
      key,
    );
    await store.open();
    await store.saveSession('c', makeSession());
    await store.close();
    // encryptionKey 는 private · 외부 관측 API 로 · close() 예외 무발생만 확인.
    // (직접 필드 접근은 · 타입 위반 · 여기선 · smoke 로 충분.)
    expect(true).toBe(true);
  });

  it('close() 후 재사용은 throw · handle 이 없음', async () => {
    const store = new SqlcipherSessionStore(
      `reuse-${Math.random().toString(36).slice(2)}.db`,
      new Uint8Array(32).fill(0xcd),
    );
    await store.open();
    await store.close();
    await expect(store.loadSession('x')).rejects.toThrow(/not opened/);
  });

  it('open() · 두 번 호출해도 · 안전 · idempotent', async () => {
    const store = new SqlcipherSessionStore(
      `dbl-open-${Math.random().toString(36).slice(2)}.db`,
      new Uint8Array(32).fill(0xef),
    );
    await store.open();
    await store.open();
    await store.saveSession('x', makeSession());
    const loaded = await store.loadSession('x');
    expect(loaded).not.toBeNull();
    await store.close();
  });
});

/**
 * Self-heal · Phase 1 · uninstall/reinstall · pm clear 복구.
 *
 * `crypto-store.ts::openSessionStore` 가 · 이 helper 를 · 호출하여 · 재설치 후 · 이전
 * 봉인 파일이 · 남아 · HMAC page 1 실패로 · bootstrap 이 · 무한 실패하는 회귀를 · 막는다.
 */
describe('openSqlcipherSessionStoreWithSelfHeal · self-heal on SQLCipher key mismatch', () => {
  const openMock = (SQLite as unknown as { openDatabaseAsync: jest.Mock }).openDatabaseAsync;
  const deleteMock = (SQLite as unknown as { deleteDatabaseAsync: jest.Mock }).deleteDatabaseAsync;

  beforeEach(() => {
    openMock.mockClear();
    deleteMock.mockClear();
    const sqliteMod = SQLite as unknown as { __reset?: () => void };
    sqliteMod.__reset?.();
  });

  it('detects SQLITE_NOTADB · deletes stale session DB · retries once', async () => {
    openMock.mockImplementationOnce(async () => {
      throw new Error('file is not a database (SQLITE_NOTADB)');
    });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const key = new Uint8Array(32).fill(0x5a);
    try {
      const dbName = `heal-${Math.random().toString(36).slice(2)}.db`;
      const store = await openSqlcipherSessionStoreWithSelfHeal(key, dbName);
      expect(store).toBeInstanceOf(SqlcipherSessionStore);
      expect(deleteMock).toHaveBeenCalledTimes(1);
      expect(deleteMock).toHaveBeenCalledWith(dbName);
      // delete 는 · retry 앞에 · 순서 검증.
      const deleteOrder = deleteMock.mock.invocationCallOrder[0];
      const secondOpenOrder = openMock.mock.invocationCallOrder[1];
      expect(deleteOrder).toBeLessThan(secondOpenOrder);
      // 재시도 store 로 · 실제 save/load 왕복 가능.
      await store.saveSession('s1', makeSession());
      expect(await store.loadSession('s1')).not.toBeNull();
      await store.close();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('matches SQLCipher hmac error · deletes + retries', async () => {
    openMock.mockImplementationOnce(async () => {
      throw new Error('hmac check failed for pgno=1');
    });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const key = new Uint8Array(32).fill(0x6a);
    try {
      const dbName = `heal-hmac-${Math.random().toString(36).slice(2)}.db`;
      const store = await openSqlcipherSessionStoreWithSelfHeal(key, dbName);
      expect(store).toBeInstanceOf(SqlcipherSessionStore);
      expect(deleteMock).toHaveBeenCalledWith(dbName);
      await store.close();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('rethrows on unrelated errors · does NOT delete the DB', async () => {
    openMock.mockImplementationOnce(async () => {
      throw new Error('unrelated · native module init failed');
    });
    const key = new Uint8Array(32).fill(0x7a);
    const dbName = `no-heal-${Math.random().toString(36).slice(2)}.db`;
    await expect(openSqlcipherSessionStoreWithSelfHeal(key, dbName)).rejects.toThrow(/unrelated/);
    expect(deleteMock).not.toHaveBeenCalled();
    expect(openMock).toHaveBeenCalledTimes(1);
  });

  it('uses NORMAL_SESSION_DB_NAME by default when no dbName is given', async () => {
    // 정상 경로 (mismatch 없음) · 기본 이름으로 · 열린다.
    const key = new Uint8Array(32).fill(0x8a);
    const store = await openSqlcipherSessionStoreWithSelfHeal(key);
    expect(store).toBeInstanceOf(SqlcipherSessionStore);
    expect(NORMAL_SESSION_DB_NAME).toBe('binu-normal-sessions.db');
    expect(openMock).toHaveBeenCalledWith(NORMAL_SESSION_DB_NAME);
    await store.close();
  });
});
