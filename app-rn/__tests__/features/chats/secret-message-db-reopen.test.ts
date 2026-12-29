/**
 * 공유 SQLCipher DB(`binu-secret.db` · 일반 채팅 캐시 · 대화 목록 캐시) — 지운 뒤 다시 열기.
 *
 * ## 무엇을 고정하는가 (2026-10-23 · 가입 직후 대화가 로그아웃 → 로그인에 사라짐)
 *
 * 가입 · 다른 계정 로그인 때 이전 계정 정리가 이 DB 를 지운다. 예전에는 캐시된 핸들을
 * 닫지 않고 놓기만 해서:
 *   - 열린 파일이라 `deleteDatabaseAsync` 가 실패해 파일은 남고 키만 지워졌고
 *   - 다음 열기가 expo-sqlite 가 캐시한 옛 네이티브 커넥션을 받아 옛 키로 계속 썼고
 *   - 그 커넥션이 닫히자 모든 쿼리가 `prepareAsync → NullPointerException` 이었다
 *     (대화 목록 캐시 저장 · 읽기 전부 실패 → 로그아웃 → 로그인에 목록이 비었다).
 * 아래 fake 는 expo-sqlite 의 "같은 이름이면 열린 커넥션을 돌려준다" ·
 * "열린 파일은 못 지운다" 를 그대로 흉내낸다.
 */

interface FakeDb {
  id: number;
  closed: boolean;
  execAsync: (sql: string) => Promise<void>;
  getFirstAsync: (sql: string) => Promise<unknown>;
  getAllAsync: (sql: string, args?: unknown[]) => Promise<unknown[]>;
  runAsync: (sql: string, args?: unknown[]) => Promise<{ changes: number }>;
  closeAsync: () => Promise<void>;
}

const mockOpen = new Map<string, FakeDb>();
const mockEvents: string[] = [];
let mockNextId = 1;

function mockMakeDb(name: string): FakeDb {
  const id = mockNextId++;
  const guard = (): void => {
    if (db.closed) throw new Error('NativeDatabase.prepareAsync has been rejected');
  };
  const db: FakeDb = {
    id,
    closed: false,
    async execAsync() {
      guard();
    },
    async getFirstAsync(sql: string) {
      guard();
      if (sql.includes('cipher_version')) return { cipher_version: '4.5.6' };
      if (sql.includes('user_version')) return { user_version: 0 };
      return null;
    },
    async getAllAsync() {
      guard();
      return [];
    },
    async runAsync() {
      guard();
      return { changes: 0 };
    },
    async closeAsync() {
      db.closed = true;
      mockEvents.push(`close#${id}`);
      if (mockOpen.get(name) === db) mockOpen.delete(name);
    },
  };
  return db;
}

jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(async (name: string) => {
    const existing = mockOpen.get(name);
    if (existing !== undefined) {
      mockEvents.push(`reuse#${existing.id}`);
      return existing;
    }
    const created = mockMakeDb(name);
    mockOpen.set(name, created);
    mockEvents.push(`open#${created.id}`);
    return created;
  }),
  deleteDatabaseAsync: jest.fn(async (name: string) => {
    if (mockOpen.has(name)) {
      mockEvents.push('delete-failed:open');
      throw new Error('Unable to delete database that is currently open');
    }
    mockEvents.push('delete');
  }),
}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(32).fill(7) }));
jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    getItemAsync: jest.fn(async (k: string) => store.get(k) ?? null),
    setItemAsync: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    deleteItemAsync: jest.fn(async (k: string) => {
      store.delete(k);
    }),
  };
});

import { deleteSecretDatabase, getSecretDatabase } from '@/features/chats/secret-message-db';

afterEach(async () => {
  await deleteSecretDatabase();
  mockEvents.length = 0;
});

describe('deleteSecretDatabase → getSecretDatabase (가입 · 계정 전환 직후)', () => {
  it('closes the open handle first, so the file is really deleted and the next open is fresh', async () => {
    const before = (await getSecretDatabase()) as unknown as FakeDb;

    await deleteSecretDatabase();

    expect(before.closed).toBe(true);
    expect(mockEvents).toContain('delete');
    expect(mockEvents).not.toContain('delete-failed:open');

    const after = (await getSecretDatabase()) as unknown as FakeDb;
    expect(after).not.toBe(before);
    expect(after.closed).toBe(false);
    // 새 핸들로 읽기 · 쓰기가 된다 — 예전엔 여기서 NullPointerException 이었다.
    await expect(after.getAllAsync('SELECT 1')).resolves.toEqual([]);
    await expect(after.runAsync('INSERT 1')).resolves.toEqual({ changes: 0 });
  });

  it('an open requested while the wipe runs waits for it and gets a fresh file', async () => {
    await getSecretDatabase();
    const wiping = deleteSecretDatabase();
    const opening = getSecretDatabase();
    await wiping;
    const db = (await opening) as unknown as FakeDb;

    expect(db.closed).toBe(false);
    const deleted = mockEvents.indexOf('delete');
    const reopened = mockEvents.lastIndexOf(`open#${db.id}`);
    expect(deleted).toBeGreaterThanOrEqual(0);
    expect(reopened).toBeGreaterThan(deleted);
  });

  it('back-to-back wipes (the account-switch cleanup calls it twice) both finish cleanly', async () => {
    await getSecretDatabase();
    await Promise.all([deleteSecretDatabase(), deleteSecretDatabase()]);

    expect(mockEvents).not.toContain('delete-failed:open');
    const db = (await getSecretDatabase()) as unknown as FakeDb;
    await expect(db.getAllAsync('SELECT 1')).resolves.toEqual([]);
  });
});
