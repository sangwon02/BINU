/**
 * 비밀 메시지 DB · 단일 커넥션 · 참조 카운트.
 *
 * ## 무엇을 고정하는가 (2026-08-06 실기기 장애)
 *
 * 비밀 1:1 DAO 와 비밀 그룹 DAO 는 같은 파일을 쓴다. 예전에는 각자
 * `openDatabaseAsync` 를 불렀고 코드 주석은 "커넥션은 별도" 라고 적혀 있었지만,
 * expo-sqlite 는 같은 경로의 네이티브 커넥션을 캐시해 재사용한다. 그래서:
 *
 *   - 두 번째 열기가 이미 키가 걸린 커넥션에 `PRAGMA key` 를 다시 걸어 실패하고
 *   - 그 실패 처리가 `closeAsync()` 를 불러 **첫 번째 DAO 가 쓰던 핸들을 닫고**
 *   - 이후 모든 쿼리가 `prepareAsync → NullPointerException` 으로 죽었다 (영구)
 *
 * 두 폰에서 동시에 재현됐고 앱 재시작 전까지 비밀채팅이 통째로 불능이었다.
 * 아래 테스트는 그 세 가지를 각각 못 하게 못 박는다.
 */

import {
  acquireSecretMessageDb,
  forceCloseSecretMessageDb,
  releaseSecretMessageDb,
  resetSecretMessageDbHandles,
  secretMessageDbRefCount,
} from '@/features/chats/secret-message-db-handle';

const DB = 'test-secret.db';
const KEY = new Uint8Array(32).fill(9);

interface FakeDb {
  name: string;
  closed: boolean;
  statements: string[];
  execAsync: (sql: string) => Promise<void>;
  getFirstAsync: (sql: string) => Promise<unknown>;
  getAllAsync: (sql: string, args?: unknown[]) => Promise<unknown[]>;
  closeAsync: () => Promise<void>;
}

/** 열린 파일별 인스턴스 캐시 — expo-sqlite 의 실제 동작을 흉내낸다. */
const mockCache = new Map<string, FakeDb>();
let mockOpenCalls = 0;
/** user_version 을 파일 단위로 들고 있어야 두 번째 열기에서 게이트가 의미를 갖는다. */
const mockFileVersion = new Map<string, number>();

function mockMakeFakeDb(name: string): FakeDb {
  const db: FakeDb = {
    name,
    closed: false,
    statements: [],
    async execAsync(sql: string) {
      if (db.closed) throw new Error('NativeDatabase.prepareAsync has been rejected');
      db.statements.push(sql);
      const bump = /PRAGMA user_version = (\d+)/.exec(sql);
      if (bump !== null) mockFileVersion.set(name, Number(bump[1]));
    },
    async getFirstAsync(sql: string) {
      if (db.closed) throw new Error('NativeDatabase.prepareAsync has been rejected');
      if (sql.includes('cipher_version')) return { cipher_version: '4.5.0' };
      if (sql.includes('user_version')) return { user_version: mockFileVersion.get(name) ?? 0 };
      return null;
    },
    async getAllAsync() {
      if (db.closed) throw new Error('NativeDatabase.prepareAsync has been rejected');
      return [];
    },
    async closeAsync() {
      db.closed = true;
      mockCache.delete(name);
    },
  };
  return db;
}

jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(async (name: string) => {
    mockOpenCalls += 1;
    const existing = mockCache.get(name);
    if (existing !== undefined) return existing;
    const created = mockMakeFakeDb(name);
    mockCache.set(name, created);
    return created;
  }),
}));

function params(label: string, version = 2) {
  return {
    dbName: DB,
    encryptionKey: KEY,
    label,
    expectedVersion: version,
    createSchema: async (db: { execAsync: (sql: string) => Promise<void> }) => {
      await db.execAsync(`CREATE TABLE IF NOT EXISTS ${label};`);
    },
  };
}

beforeEach(() => {
  mockCache.clear();
  mockFileVersion.clear();
  mockOpenCalls = 0;
  resetSecretMessageDbHandles();
});

describe('단일 커넥션', () => {
  it('두 DAO 가 같은 파일을 열면 커넥션은 하나다', async () => {
    const a = await acquireSecretMessageDb(params('one_to_one'));
    const b = await acquireSecretMessageDb(params('group'));

    expect(b).toBe(a);
    expect(mockOpenCalls).toBe(1);
    expect(secretMessageDbRefCount(DB)).toBe(2);
  });

  it('이미 열린 커넥션에 PRAGMA key 를 다시 걸지 않는다', async () => {
    await acquireSecretMessageDb(params('one_to_one'));
    const db = mockCache.get(DB) as FakeDb;
    const keyed = db.statements.filter((s) => s.startsWith('PRAGMA key')).length;

    await acquireSecretMessageDb(params('group'));

    // 사용 중인 SQLCipher 커넥션에 재키잉하면 실패하고, 그 실패 처리가 남의
    // 핸들을 닫는다. 애초에 같은 키로 이미 열려 있으니 다시 걸 이유도 없다.
    expect(db.statements.filter((s) => s.startsWith('PRAGMA key')).length).toBe(keyed);
  });

  it('늦게 붙는 DAO 의 테이블은 그때 만들어진다', async () => {
    await acquireSecretMessageDb(params('one_to_one'));
    await acquireSecretMessageDb(params('group'));

    const db = mockCache.get(DB) as FakeDb;
    expect(db.statements).toContain('CREATE TABLE IF NOT EXISTS one_to_one;');
    expect(db.statements).toContain('CREATE TABLE IF NOT EXISTS group;');
  });
});

describe('참조 카운트 수명', () => {
  it('한쪽이 닫아도 다른 쪽 커넥션은 살아 있다', async () => {
    const shared = (await acquireSecretMessageDb(params('one_to_one'))) as unknown as FakeDb;
    await acquireSecretMessageDb(params('group'));

    await releaseSecretMessageDb(DB); // 그룹 DAO 가 닫음

    expect(shared.closed).toBe(false);
    // 이 단정이 바로 실기기에서 깨졌던 지점이다 — 여기서 닫히면 1:1 의 모든
    // 쿼리가 NPE 로 죽는다.
    await expect(shared.getAllAsync('SELECT 1')).resolves.toEqual([]);
    expect(secretMessageDbRefCount(DB)).toBe(1);
  });

  it('마지막 참조가 놓일 때만 실제로 닫는다', async () => {
    const shared = (await acquireSecretMessageDb(params('one_to_one'))) as unknown as FakeDb;
    await acquireSecretMessageDb(params('group'));

    await releaseSecretMessageDb(DB);
    await releaseSecretMessageDb(DB);

    expect(shared.closed).toBe(true);
    expect(secretMessageDbRefCount(DB)).toBe(0);
  });

  it('닫힌 뒤 다시 열면 새 커넥션을 만든다', async () => {
    await acquireSecretMessageDb(params('one_to_one'));
    await releaseSecretMessageDb(DB);
    expect(mockOpenCalls).toBe(1);

    await acquireSecretMessageDb(params('one_to_one'));
    expect(mockOpenCalls).toBe(2);
  });

  it('참조를 넘겨 반납해도 카운트가 음수로 새지 않는다', async () => {
    await acquireSecretMessageDb(params('one_to_one'));
    await releaseSecretMessageDb(DB);
    await releaseSecretMessageDb(DB);

    expect(secretMessageDbRefCount(DB)).toBe(0);
  });
});

describe('동시 열기', () => {
  it('두 DAO 가 동시에 열어도 한 번만 연다', async () => {
    const [a, b] = await Promise.all([
      acquireSecretMessageDb(params('one_to_one')),
      acquireSecretMessageDb(params('group')),
    ]);

    expect(b).toBe(a);
    expect(mockOpenCalls).toBe(1);
    expect(secretMessageDbRefCount(DB)).toBe(2);
  });
});

describe('보안 게이트', () => {
  it('스키마 버전이 다르면 열지 않고, 열려 있던 커넥션도 건드리지 않는다', async () => {
    const shared = (await acquireSecretMessageDb(params('one_to_one', 2))) as unknown as FakeDb;

    await expect(acquireSecretMessageDb(params('group', 3))).rejects.toThrow(
      /schema version mismatch/,
    );

    // 거절은 하되 남의 핸들은 닫지 않는다 — 이게 원래 장애의 핵심이었다.
    expect(shared.closed).toBe(false);
    expect(secretMessageDbRefCount(DB)).toBe(1);
  });

  it('SQLCipher 가 꺼져 있으면 평문 저장을 거부한다', async () => {
    const db = mockMakeFakeDb(DB);
    db.getFirstAsync = async (sql: string) => {
      if (sql.includes('cipher_version')) return { cipher_version: null };
      return { user_version: 0 };
    };
    mockCache.set(DB, db);

    await expect(acquireSecretMessageDb(params('one_to_one'))).rejects.toThrow(
      /SQLCipher inactive/,
    );
    expect(db.closed).toBe(true);
  });

  it('빈 키는 거부한다', async () => {
    await expect(
      acquireSecretMessageDb({ ...params('one_to_one'), encryptionKey: new Uint8Array(0) }),
    ).rejects.toThrow(/empty encryption key/);
  });
});

describe('강제 close', () => {
  it('참조가 남아 있어도 닫는다 (파일 삭제 직전 용도)', async () => {
    const shared = (await acquireSecretMessageDb(params('one_to_one'))) as unknown as FakeDb;
    await acquireSecretMessageDb(params('group'));

    await forceCloseSecretMessageDb(DB);

    expect(shared.closed).toBe(true);
    expect(secretMessageDbRefCount(DB)).toBe(0);
  });
});
