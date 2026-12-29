/**
 * NormalGroupMessageDao · Phase 1 M9 · B3 · DB layer tests
 *
 * InMemory 백엔드 · SQLCipher (모킹된 expo-sqlite) 백엔드를 · 동일한 · 스위트로
 * 검증한다. `normal-message-db.test.ts` 와 · 동일한 · fake DB 패턴을 · 그대로
 * 재사용 · 스키마만 · 그룹 shape 으로.
 */

import { encodeEditBodyText } from '@/features/chats/message-edit';

// ─── expo-secure-store fake
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
}));

jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(32) }));

// ─── expo-sqlite fake ──────────────────────────────────────────────────────────
jest.mock('expo-sqlite', () => {
  const dbByName = new Map();

  function createDb() {
    return {
      cipherKey: null,
      cipherVersion: '4.5.0',
      closed: false,
      messages: new Map(),
      summaries: new Map(),
      tablesCreated: new Set(),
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
          db.cipherKey = keyMatch[1];
          return;
        }
        if (/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+normal_group_messages/i.test(trimmed)) {
          db.tablesCreated.add('normal_group_messages');
          return;
        }
        if (/CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_normal_group_messages/i.test(trimmed)) {
          db.tablesCreated.add('idx_normal_group_messages');
          return;
        }
        if (/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+normal_group_summaries/i.test(trimmed)) {
          db.tablesCreated.add('normal_group_summaries');
          return;
        }
      },
      getFirstAsync: async (sql: string, _params?: unknown[]) => {
        assertOpen(db);
        if (/PRAGMA\s+cipher_version/i.test(sql)) {
          return { cipher_version: db.cipherVersion };
        }
        return null;
      },
      getAllAsync: async (sql: string, params?: unknown[]) => {
        assertOpen(db);
        const trimmed = sql.trim();
        if (/SELECT\s+name\s+FROM\s+sqlite_master/i.test(trimmed)) {
          if (db.cipherKey === null) throw new Error('no key set');
          return [];
        }
        // loadAllGroupSummaries · aggregation SELECT ... FROM normal_group_summaries g ORDER BY last_message_at DESC
        if (/FROM\s+normal_group_summaries\s+g\s*/i.test(trimmed)) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const out: any[] = [];
          for (const [gid] of db.summaries.entries()) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const msgs = (Array.from(db.messages.values()) as any[]).filter(
              (m) => m.group_id === gid,
            );
            const sorted = msgs.slice().sort((a, b) => Number(b.timestamp) - Number(a.timestamp));
            const last = sorted[0];
            const s = db.summaries.get(gid);
            const lastReadAt = s.last_read_at ?? 0;
            const unread = msgs.filter((m) => Number(m.timestamp) > lastReadAt).length;
            out.push({
              group_id: gid,
              last_message_at: last ? Number(last.timestamp) : null,
              last_message_preview: last ? last.body_text : null,
              unread_count: unread,
            });
          }
          out.sort((a, b) => Number(b.last_message_at ?? 0) - Number(a.last_message_at ?? 0));
          return out;
        }
        // Meta list SELECT ... FROM normal_group_summaries;
        if (/FROM\s+normal_group_summaries\s*;/i.test(trimmed)) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const out: any[] = [];
          for (const [, s] of db.summaries.entries()) {
            out.push({
              group_id: s.group_id,
              group_name: s.group_name,
              owner_id: s.owner_id,
              member_ids_json: s.member_ids_json,
              last_read_at: s.last_read_at,
            });
          }
          return out;
        }
        // loadByGroup
        if (/FROM\s+normal_group_messages\s+WHERE\s+group_id/i.test(trimmed)) {
          const groupId = String(params?.[0]);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const rows = (Array.from(db.messages.values()) as any[]).filter(
            (r) => r.group_id === groupId,
          );
          const isDesc = /ORDER\s+BY\s+timestamp\s+DESC/i.test(trimmed);
          rows.sort((a, b) => {
            const ta = Number(a.timestamp);
            const tb = Number(b.timestamp);
            if (ta !== tb) return isDesc ? tb - ta : ta - tb;
            const ma = String(a.message_id);
            const mb = String(b.message_id);
            if (ma === mb) return 0;
            return (ma < mb ? -1 : 1) * (isDesc ? -1 : 1);
          });
          const limitMatch = trimmed.match(/LIMIT\s+\?/i);
          if (limitMatch) {
            const limit = Number(params?.[1]);
            return rows.slice(0, limit);
          }
          return rows;
        }
        return [];
      },
      runAsync: async (sql: string, params?: unknown[]) => {
        assertOpen(db);
        const trimmed = sql.trim();
        if (/INSERT\s+OR\s+REPLACE\s+INTO\s+normal_group_messages/i.test(trimmed)) {
          const p = params ?? [];
          const row = {
            message_id: String(p[0]),
            group_id: String(p[1]),
            sender_id: String(p[2]),
            body_text: p[3] === null ? null : String(p[3]),
            timestamp: Number(p[4]),
            status: String(p[5]),
            error_message: p[6] === null ? null : String(p[6]),
            sender_chain_message_number: p[7] === null ? null : Number(p[7]),
            media_attachment_id: p[8] === null ? null : String(p[8]),
            media_content_type: p[9] === null ? null : String(p[9]),
            media_original_size: p[10] === null ? null : Number(p[10]),
          };
          db.messages.set(String(row.message_id), row);
          return;
        }
        if (/UPDATE\s+normal_group_messages\s+SET\s+status/i.test(trimmed)) {
          const status = String(params?.[0]);
          const err = params?.[1] === null ? null : String(params?.[1]);
          const messageId = String(params?.[2]);
          const existing = db.messages.get(messageId);
          if (existing !== undefined) {
            existing.status = status;
            existing.error_message = err;
          }
          return;
        }
        if (/INSERT\s+INTO\s+normal_group_summaries/i.test(trimmed)) {
          const p = params ?? [];
          const groupId = String(p[0]);
          const existing = db.summaries.get(groupId);
          const row = {
            group_id: groupId,
            group_name: p[1] === null ? null : String(p[1]),
            owner_id: String(p[2]),
            member_ids_json: String(p[3]),
            last_read_at: existing?.last_read_at ?? null,
          };
          db.summaries.set(groupId, row);
          return;
        }
        if (/UPDATE\s+normal_group_summaries\s+SET\s+last_read_at/i.test(trimmed)) {
          const now = Number(params?.[0]);
          const groupId = String(params?.[1]);
          const existing = db.summaries.get(groupId);
          if (existing !== undefined) existing.last_read_at = now;
          return;
        }
        if (/DELETE\s+FROM\s+normal_group_messages\s+WHERE\s+group_id\s*=\s*\?/i.test(trimmed)) {
          const gid = String(params?.[0]);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          for (const [id, r] of Array.from(db.messages.entries()) as [string, any][]) {
            if (r.group_id === gid) db.messages.delete(id);
          }
          return;
        }
        if (/DELETE\s+FROM\s+normal_group_summaries\s+WHERE\s+group_id\s*=\s*\?/i.test(trimmed)) {
          db.summaries.delete(String(params?.[0]));
          return;
        }
        if (/DELETE\s+FROM\s+normal_group_messages\s*;/i.test(trimmed)) {
          db.messages.clear();
          return;
        }
        if (/DELETE\s+FROM\s+normal_group_summaries\s*;/i.test(trimmed)) {
          db.summaries.clear();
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
    __reset: () => dbByName.clear(),
    __getDb: (name: string) => dbByName.get(name),
  };
});

import * as SQLite from 'expo-sqlite';

import {
  InMemoryNormalGroupMessageDao,
  NORMAL_GROUP_DB_NAME,
  SqliteNormalGroupMessageDao,
  sqliteNormalGroupMessageDaoIfEncrypted,
  type NormalGroupMessage,
  type NormalGroupMessageDao,
} from '@/features/chats/normal-group-message-db';

const FIXED_KEY = new Uint8Array(32).fill(9);

function makeMessage(overrides: Partial<NormalGroupMessage> = {}): NormalGroupMessage {
  return {
    messageId: 'gmsg-1',
    groupId: 'grp-a',
    senderId: 'alice',
    bodyText: 'hello group',
    timestamp: 1_700_000_000_000,
    status: 'sent',
    ...overrides,
  };
}

async function makeOpenedInMemory(): Promise<NormalGroupMessageDao> {
  const dao = new InMemoryNormalGroupMessageDao();
  await dao.open();
  return dao;
}

async function makeOpenedSqlite(): Promise<NormalGroupMessageDao> {
  const dao = new SqliteNormalGroupMessageDao('normal-group-test.db', FIXED_KEY);
  await dao.open();
  return dao;
}

interface DaoFlavor {
  label: string;
  make: () => Promise<NormalGroupMessageDao>;
}

const flavors: DaoFlavor[] = [
  { label: 'InMemoryNormalGroupMessageDao', make: makeOpenedInMemory },
  { label: 'SqliteNormalGroupMessageDao (mocked SQLCipher)', make: makeOpenedSqlite },
];

beforeEach(() => {
  const sqliteMod = SQLite as unknown as { __reset?: () => void };
  sqliteMod.__reset?.();
});

describe.each(flavors)('$label', ({ make }) => {
  it('insert + load round-trip preserves all fields', async () => {
    const dao = await make();
    const original: NormalGroupMessage = {
      messageId: 'gmsg-full',
      groupId: 'grp-b',
      senderId: 'bob',
      bodyText: 'plaintext body · 한글',
      timestamp: 1_700_000_100_000,
      status: 'delivered',
      senderChainMessageNumber: 5,
      mediaAttachmentId: 'att-9',
      mediaContentType: 'image/png',
      mediaOriginalSize: 1234,
    };
    await dao.insertMessage(original);
    const loaded = await dao.loadByGroup('grp-b');
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toEqual(original);
  });

  it('loadByGroup returns messages sorted by timestamp asc', async () => {
    const dao = await make();
    await dao.insertMessage(makeMessage({ messageId: 'a', timestamp: 200 }));
    await dao.insertMessage(makeMessage({ messageId: 'b', timestamp: 100 }));
    await dao.insertMessage(makeMessage({ messageId: 'c', timestamp: 150 }));
    const loaded = await dao.loadByGroup('grp-a');
    expect(loaded.map((m) => m.messageId)).toEqual(['b', 'c', 'a']);
  });

  it('updateStatus reflects new status + error', async () => {
    const dao = await make();
    await dao.insertMessage(makeMessage({ messageId: 'a', status: 'sending' }));
    await dao.updateStatus('a', 'failed', 'network');
    const [row] = await dao.loadByGroup('grp-a');
    expect(row.status).toBe('failed');
    expect(row.errorMessage).toBe('network');
  });

  it('upsertGroupMeta persists group meta; loadAllGroupSummaries returns it', async () => {
    const dao = await make();
    await dao.upsertGroupMeta({
      groupId: 'grp-x',
      groupName: 'Team X',
      ownerId: 'alice',
      memberIds: ['alice', 'bob', 'carol'],
    });
    const summaries = await dao.loadAllGroupSummaries();
    expect(summaries).toHaveLength(1);
    expect(summaries[0].groupId).toBe('grp-x');
    expect(summaries[0].groupName).toBe('Team X');
    expect(summaries[0].ownerId).toBe('alice');
    expect(summaries[0].memberIds).toEqual(['alice', 'bob', 'carol']);
    expect(summaries[0].lastMessagePreview).toBeNull();
    expect(summaries[0].unreadCount).toBe(0);
  });

  it('summaries reflect last message + unread count', async () => {
    const dao = await make();
    await dao.upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice', 'bob'],
    });
    await dao.insertMessage(makeMessage({ messageId: 'a', timestamp: 100, bodyText: 'v1' }));
    await dao.insertMessage(makeMessage({ messageId: 'b', timestamp: 200, bodyText: 'v2' }));
    const summaries = await dao.loadAllGroupSummaries();
    expect(summaries[0].lastMessagePreview).toBe('v2');
    expect(summaries[0].lastMessageAt).toBe(200);
    expect(summaries[0].unreadCount).toBe(2);
    await dao.markGroupRead('grp-a', 500);
    const s2 = await dao.loadAllGroupSummaries();
    expect(s2[0].unreadCount).toBe(0);
  });

  it('deleteGroup removes messages + summary', async () => {
    const dao = await make();
    await dao.upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice'],
    });
    await dao.insertMessage(makeMessage({ messageId: 'a' }));
    await dao.deleteGroup('grp-a');
    expect(await dao.loadByGroup('grp-a')).toEqual([]);
    expect(await dao.loadAllGroupSummaries()).toEqual([]);
  });

  it('wipeAll clears everything', async () => {
    const dao = await make();
    await dao.upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice'],
    });
    await dao.insertMessage(makeMessage({ messageId: 'a' }));
    await dao.wipeAll();
    expect(await dao.loadByGroup('grp-a')).toEqual([]);
    expect(await dao.loadAllGroupSummaries()).toEqual([]);
  });
});

/**
 * Self-heal · Phase 1 · uninstall/reinstall · pm clear 복구 규율.
 * 1:1 DAO 와 · 완전히 동일한 · 감지 조건 · 파일 삭제 · 1회 재오픈.
 */
describe('sqliteNormalGroupMessageDaoIfEncrypted · self-heal on SQLCipher key mismatch', () => {
  const openMock = (SQLite as unknown as { openDatabaseAsync: jest.Mock }).openDatabaseAsync;
  const deleteMock = (SQLite as unknown as { deleteDatabaseAsync: jest.Mock }).deleteDatabaseAsync;

  beforeEach(() => {
    openMock.mockClear();
    deleteMock.mockClear();
    const sqliteMod = SQLite as unknown as { __reset?: () => void };
    sqliteMod.__reset?.();
  });

  it('detects SQLITE_NOTADB · deletes stale DB · retries once · returns a real DAO', async () => {
    openMock.mockImplementationOnce(async () => {
      throw new Error('file is not a database (SQLITE_NOTADB)');
    });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const dao = await sqliteNormalGroupMessageDaoIfEncrypted();
      expect(dao).not.toBeNull();
      expect(deleteMock).toHaveBeenCalledTimes(1);
      expect(deleteMock).toHaveBeenCalledWith(NORMAL_GROUP_DB_NAME);
      const deleteOrder = deleteMock.mock.invocationCallOrder[0];
      const secondOpenOrder = openMock.mock.invocationCallOrder[1];
      expect(deleteOrder).toBeLessThan(secondOpenOrder);
      // 재시도 DAO 로 · 실제 write · load 가능함을 · 확인.
      await dao!.upsertGroupMeta({
        groupId: 'grp-heal',
        groupName: 'g',
        ownerId: 'alice',
        memberIds: ['alice'],
      });
      await dao!.insertMessage(makeMessage({ messageId: 'h1', groupId: 'grp-heal' }));
      const summaries = await dao!.loadAllGroupSummaries();
      expect(summaries.map((s) => s.groupId)).toContain('grp-heal');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('matches SQLCipher hmac error · deletes + retries', async () => {
    openMock.mockImplementationOnce(async () => {
      throw new Error('hmac check failed for pgno=1');
    });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const dao = await sqliteNormalGroupMessageDaoIfEncrypted();
      expect(dao).not.toBeNull();
      expect(deleteMock).toHaveBeenCalledWith(NORMAL_GROUP_DB_NAME);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('does NOT delete the DB on unrelated open failures', async () => {
    openMock.mockImplementationOnce(async () => {
      throw new Error('native module not linked');
    });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const dao = await sqliteNormalGroupMessageDaoIfEncrypted();
      expect(dao).toBeNull();
      expect(deleteMock).not.toHaveBeenCalled();
      expect(openMock).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('메시지 수정본은 그룹 목록 요약에 넣지 않는다 (2026-10-30)', () => {
  // 2026-10-31: 미리보기는 고친 글이다(`editedPreviewBody`) — 시각 · 안읽음은 여전히 원본 기준.
  it('마지막 메시지 · 안읽음 수가 수정본을 세지 않는다 — 미리보기만 고친 글', async () => {
    const dao = await makeOpenedInMemory();
    await dao.upsertGroupMeta({
      groupId: 'g1',
      groupName: 'G',
      ownerId: 'a',
      memberIds: ['a', 'b'],
    });
    await dao.insertMessage(
      makeMessage({
        messageId: 'm1',
        groupId: 'g1',
        senderId: 'b',
        bodyText: '7시',
        timestamp: 100,
      }),
    );
    await dao.insertMessage(
      makeMessage({
        messageId: 'e1',
        groupId: 'g1',
        senderId: 'b',
        bodyText: encodeEditBodyText({ messageId: 'm1', senderId: 'b' }, '7시', '8시'),
        timestamp: 900,
      }),
    );
    const [summary] = await dao.loadAllGroupSummaries();
    expect(summary).toMatchObject({
      lastMessagePreview: '8시',
      lastMessageAt: 100,
      unreadCount: 1,
    });
  });
});

describe('그룹 목록 미리보기는 고친 글 · 수정본 줄 찾기 (2026-10-31)', () => {
  // 이 파일의 expo-sqlite 가짜는 SQL 을 실행하지 않는다(`mocked SQLCipher` 갈래도 정규식으로 흉내만
  // 낸다). 수정본 찾기 · 미리보기 하위 쿼리의 진짜 SQL 은 `normal-message-db-real-sql.test.ts` 가
  // Node 내장 SQLite 로 돌린다(Node 22.13+ · 23.4+).
  const edit = (
    id: string,
    by: string,
    target: string,
    before: string,
    after: string,
    ts: number,
  ) =>
    makeMessage({
      messageId: id,
      groupId: 'g1',
      senderId: by,
      bodyText: encodeEditBodyText({ messageId: target, senderId: by }, before, after),
      timestamp: ts,
    });

  it('작성자가 고친 마지막 메시지만 미리보기에 반영한다', async () => {
    const dao = await makeOpenedInMemory();
    await dao.upsertGroupMeta({ groupId: 'g1', groupName: 'G', ownerId: 'a', memberIds: ['a'] });
    await dao.insertMessage(
      makeMessage({
        messageId: 'm1',
        groupId: 'g1',
        senderId: 'b',
        bodyText: 'helo',
        timestamp: 100,
      }),
    );
    await dao.insertMessage(edit('e-forged', 'c', 'm1', 'helo', '조작', 150));
    let [summary] = await dao.loadAllGroupSummaries();
    expect(summary?.lastMessagePreview).toBe('helo');
    await dao.insertMessage(edit('e1', 'b', 'm1', 'helo', 'hello', 200));
    [summary] = await dao.loadAllGroupSummaries();
    expect(summary?.lastMessagePreview).toBe('hello');
  });

  it.each(flavors)(
    '$label · findEditRowIds 는 작성자가 그 원본을 고친 줄만 찾는다',
    async ({ make }) => {
      const dao = await make();
      await dao.insertMessage(
        makeMessage({
          messageId: 'm1',
          groupId: 'g1',
          senderId: 'b',
          bodyText: '7시',
          timestamp: 100,
        }),
      );
      await dao.insertMessage(edit('e1', 'b', 'm1', '7시', '8시', 200));
      await dao.insertMessage(edit('e-other', 'c', 'm1', '7시', '조작', 300));
      await dao.insertMessage({ ...edit('e-room', 'b', 'm1', '7시', '딴 방', 310), groupId: 'g2' });
      expect(await dao.findEditRowIds?.('g1', 'm1', 'b')).toEqual(['e1']);
    },
  );
});
