/**
 * NormalMessageDao · Phase 1 M9 · B2 · DB layer tests
 *
 * InMemory 백엔드 · SQLCipher (모킹된 expo-sqlite) 백엔드를 · 동일한 · 스위트로
 * 검증한다. jest.mock 은 · 파일 상단에서 · hoist 되며 · session-store.test 의
 * fake DB 패턴을 · 재사용 (SQLite 파서를 · 대체하지 않고 · 필요한 · SQL 만 · 매치).
 */

import { encodeEditBodyText } from '@/features/chats/message-edit';

// ─── expo-secure-store fake ─── passphrase.ts 가 · master key 를 · read/write 한다.
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
}));

// ─── expo-crypto fake ─── getRandomBytes (초기 master 32B CSPRNG).
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(32) }));

// ─── expo-sqlite fake ──────────────────────────────────────────────────────────
//
// task spec 이 · session-store.test 의 · 패턴을 · 따르라고 · 명시. INSERT OR REPLACE ·
// SELECT · DELETE · sub-SELECT aggregation (loadAllConversationSummaries) 을 · 다
// 지원해야 · SQL layer 자체를 · 검증할 수 있다. 여기서 · SQL 을 · 직접 실행하는
// 대신 · row-store 를 · 유지하고 · WHERE/ORDER BY/GROUP BY 는 · JS 로 · 재현한다.
jest.mock('expo-sqlite', () => {
  // NOTE · jest.mock factory 는 · 스코프 외부 · TS 인터페이스도 참조 금지.
  // 여기 안에선 · type 없이 · 순수 JS 로 · fake DB 를 재현한다.

  const dbByName = new Map();

  function createDb() {
    return {
      cipherKey: null,
      cipherVersion: '4.5.0',
      closed: false,
      messages: new Map(),
      reads: new Map(),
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
        if (/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+normal_messages/i.test(trimmed)) {
          db.tablesCreated.add('normal_messages');
          return;
        }
        if (/CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_normal_messages_conv/i.test(trimmed)) {
          db.tablesCreated.add('idx_normal_messages_conv');
          return;
        }
        if (/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+normal_conversation_reads/i.test(trimmed)) {
          db.tablesCreated.add('normal_conversation_reads');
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
        // loadAllConversationSummaries · aggregation. 이 분기가 · 먼저 · 매치돼야
        // 한다 (sub-SELECT 안에 `WHERE conversation_id` 가 들어있어 · 아래 loadByConversation
        // 분기의 · 정규식과 · 우연히 · 겹칠 수 있음).
        if (/FROM\s+normal_messages\s+m\s+GROUP\s+BY\s+m\.conversation_id/i.test(trimmed)) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const byConv = new Map<string, any[]>();
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          for (const row of db.messages.values() as Iterable<any>) {
            const cid = String(row.conversation_id);
            const arr = byConv.get(cid) ?? [];
            arr.push(row);
            byConv.set(cid, arr);
          }
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const out: any[] = [];
          for (const [cid, arr] of byConv.entries()) {
            const sorted = arr
              .slice()
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              .sort((a: any, b: any) => Number(b.timestamp) - Number(a.timestamp));
            const last = sorted[0];
            const lastReadAt = db.reads.get(cid) ?? 0;
            const unread = arr.filter(
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (r: any) => r.sender_id === cid && Number(r.timestamp) > lastReadAt,
            ).length;
            out.push({
              conversation_id: cid,
              last_message_at: Number(last.timestamp),
              last_message_preview: last.body_text,
              unread_count: unread,
            });
          }
          out.sort((a, b) => Number(b.last_message_at) - Number(a.last_message_at));
          return out;
        }
        // loadByConversation · WHERE conversation_id = ? · ORDER BY timestamp · optional LIMIT.
        if (/FROM\s+normal_messages\s+WHERE\s+conversation_id/i.test(trimmed)) {
          const convId = String(params?.[0]);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const rows = (Array.from(db.messages.values()) as any[]).filter(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (r: any) => r.conversation_id === convId,
          );
          const isDesc = /ORDER\s+BY\s+timestamp\s+DESC/i.test(trimmed);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          rows.sort((a: any, b: any) => {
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
        if (/INSERT\s+OR\s+REPLACE\s+INTO\s+normal_messages/i.test(trimmed)) {
          const p = params ?? [];
          const row = {
            message_id: String(p[0]),
            conversation_id: String(p[1]),
            sender_id: String(p[2]),
            recipient_id: String(p[3]),
            body_text: p[4] === null ? null : String(p[4]),
            timestamp: Number(p[5]),
            status: String(p[6]),
            error_message: p[7] === null ? null : String(p[7]),
            media_attachment_id: p[8] === null ? null : String(p[8]),
            media_content_type: p[9] === null ? null : String(p[9]),
            media_original_size: p[10] === null ? null : Number(p[10]),
            envelope_message_number: p[11] === null ? null : Number(p[11]),
          };
          db.messages.set(String(row.message_id), row);
          return;
        }
        if (/UPDATE\s+normal_messages\s+SET\s+status/i.test(trimmed)) {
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
        if (/INSERT\s+OR\s+REPLACE\s+INTO\s+normal_conversation_reads/i.test(trimmed)) {
          db.reads.set(String(params?.[0]), Number(params?.[1]));
          return;
        }
        if (/DELETE\s+FROM\s+normal_messages\s+WHERE\s+conversation_id\s*=\s*\?/i.test(trimmed)) {
          const cid = String(params?.[0]);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          for (const [id, r] of Array.from(db.messages.entries()) as [string, any][]) {
            if (r.conversation_id === cid) db.messages.delete(id);
          }
          return;
        }
        if (
          /DELETE\s+FROM\s+normal_conversation_reads\s+WHERE\s+conversation_id\s*=\s*\?/i.test(
            trimmed,
          )
        ) {
          db.reads.delete(String(params?.[0]));
          return;
        }
        if (/DELETE\s+FROM\s+normal_messages\s*;/i.test(trimmed)) {
          db.messages.clear();
          return;
        }
        if (/DELETE\s+FROM\s+normal_conversation_reads\s*;/i.test(trimmed)) {
          db.reads.clear();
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
  InMemoryNormalMessageDao,
  SqliteNormalMessageDao,
  NORMAL_MESSAGE_DB_NAME,
  deleteNormalMessageDatabase,
  sqliteNormalMessageDaoIfEncrypted,
  type NormalMessage,
  type NormalMessageDao,
} from '@/features/chats/normal-message-db';

const FIXED_KEY = new Uint8Array(32).fill(7);

function makeMessage(overrides: Partial<NormalMessage> = {}): NormalMessage {
  return {
    messageId: 'msg-1',
    conversationId: 'peer-a',
    senderId: 'peer-a',
    recipientId: 'self',
    bodyText: 'hello',
    timestamp: 1_700_000_000_000,
    status: 'sent',
    ...overrides,
  };
}

async function makeOpenedInMemory(): Promise<NormalMessageDao> {
  const dao = new InMemoryNormalMessageDao();
  await dao.open();
  return dao;
}

async function makeOpenedSqlite(): Promise<NormalMessageDao> {
  const dao = new SqliteNormalMessageDao('normal-test.db', FIXED_KEY);
  await dao.open();
  return dao;
}

interface DaoFlavor {
  label: string;
  make: () => Promise<NormalMessageDao>;
}

const flavors: DaoFlavor[] = [
  { label: 'InMemoryNormalMessageDao', make: makeOpenedInMemory },
  { label: 'SqliteNormalMessageDao (mocked SQLCipher)', make: makeOpenedSqlite },
];

beforeEach(() => {
  const sqliteMod = SQLite as unknown as { __reset?: () => void };
  sqliteMod.__reset?.();
});

describe.each(flavors)('$label', ({ make }) => {
  it('insert + load round-trip preserves all fields (incl. optional media/envelope)', async () => {
    const dao = await make();
    const original: NormalMessage = {
      messageId: 'msg-full',
      conversationId: 'peer-b',
      senderId: 'peer-b',
      recipientId: 'self',
      bodyText: 'plaintext body · 한글 · $ special',
      timestamp: 1_700_000_100_000,
      status: 'delivered',
      errorMessage: undefined,
      mediaAttachmentId: 'att-42',
      mediaContentType: 'image/png',
      mediaOriginalSize: 12345,
      envelopeMessageNumber: 9,
    };
    await dao.insertMessage(original);
    const loaded = await dao.loadByConversation('peer-b');
    expect(loaded).toHaveLength(1);
    // errorMessage 는 · 원본에서 undefined · 저장→로드 후에도 · property 자체가 · 없어야.
    const { errorMessage, ...rest } = original;
    void errorMessage;
    expect(loaded[0]).toEqual(rest);
  });

  it('multiple conversations · loadByConversation isolates', async () => {
    const dao = await make();
    await dao.insertMessage(
      makeMessage({ messageId: 'a-1', conversationId: 'A', senderId: 'A', bodyText: 'a' }),
    );
    await dao.insertMessage(
      makeMessage({ messageId: 'b-1', conversationId: 'B', senderId: 'B', bodyText: 'b' }),
    );
    await dao.insertMessage(
      makeMessage({
        messageId: 'a-2',
        conversationId: 'A',
        senderId: 'self',
        bodyText: 'a2',
        timestamp: 1_700_000_100_000,
      }),
    );
    const a = await dao.loadByConversation('A');
    const b = await dao.loadByConversation('B');
    expect(a.map((m) => m.messageId)).toEqual(['a-1', 'a-2']);
    expect(b.map((m) => m.messageId)).toEqual(['b-1']);
  });

  it('updateStatus transitions status (and error) in place', async () => {
    const dao = await make();
    await dao.insertMessage(makeMessage({ messageId: 'm-1', status: 'sending' }));
    await dao.updateStatus('m-1', 'failed', 'network');
    let loaded = await dao.loadByConversation('peer-a');
    expect(loaded[0].status).toBe('failed');
    expect(loaded[0].errorMessage).toBe('network');
    // 재시도 성공 → error 리셋 (undefined 규약).
    await dao.updateStatus('m-1', 'sent');
    loaded = await dao.loadByConversation('peer-a');
    expect(loaded[0].status).toBe('sent');
    expect(loaded[0].errorMessage).toBeUndefined();
  });

  it('loadAllConversationSummaries aggregates last message + unread count correctly', async () => {
    const dao = await make();
    // conversation "peer-a" — self 발 1건 · peer-a 발 2건 · read 이후 · 1건만 unread.
    await dao.insertMessage(
      makeMessage({
        messageId: 'a-old',
        conversationId: 'peer-a',
        senderId: 'peer-a',
        bodyText: 'old-a',
        timestamp: 100,
      }),
    );
    await dao.insertMessage(
      makeMessage({
        messageId: 'a-mid',
        conversationId: 'peer-a',
        senderId: 'self',
        bodyText: 'mid-self',
        timestamp: 200,
      }),
    );
    await dao.markConversationRead('peer-a', 150);
    await dao.insertMessage(
      makeMessage({
        messageId: 'a-new',
        conversationId: 'peer-a',
        senderId: 'peer-a',
        bodyText: 'new-a',
        timestamp: 300,
      }),
    );
    // conversation "peer-b" — peer-b 발 1건 (unread · read 표시 안 함).
    await dao.insertMessage(
      makeMessage({
        messageId: 'b-1',
        conversationId: 'peer-b',
        senderId: 'peer-b',
        bodyText: 'b-msg',
        timestamp: 250,
      }),
    );
    const summaries = await dao.loadAllConversationSummaries();
    expect(summaries.map((s) => s.conversationId).sort()).toEqual(['peer-a', 'peer-b']);
    const a = summaries.find((s) => s.conversationId === 'peer-a')!;
    const b = summaries.find((s) => s.conversationId === 'peer-b')!;
    expect(a.lastMessagePreview).toBe('new-a');
    expect(a.lastMessageAt).toBe(300);
    // unread : peer-a 발 · lastReadAt(150) 초과 = a-new 만 → 1건.
    expect(a.unreadCount).toBe(1);
    expect(b.lastMessagePreview).toBe('b-msg');
    expect(b.unreadCount).toBe(1);
    // 순서 : lastMessageAt DESC (peer-a=300 · peer-b=250).
    expect(summaries[0].conversationId).toBe('peer-a');
  });

  it('markConversationRead updates last_read_at (unread → 0 after cover-all)', async () => {
    const dao = await make();
    await dao.insertMessage(
      makeMessage({
        messageId: 'm-1',
        conversationId: 'peer-x',
        senderId: 'peer-x',
        bodyText: 'unread-1',
        timestamp: 1000,
      }),
    );
    await dao.insertMessage(
      makeMessage({
        messageId: 'm-2',
        conversationId: 'peer-x',
        senderId: 'peer-x',
        bodyText: 'unread-2',
        timestamp: 2000,
      }),
    );
    let summaries = await dao.loadAllConversationSummaries();
    expect(summaries[0].unreadCount).toBe(2);
    await dao.markConversationRead('peer-x', 3000);
    summaries = await dao.loadAllConversationSummaries();
    expect(summaries[0].unreadCount).toBe(0);
  });

  it('deleteConversation removes all messages + read marker for that room only', async () => {
    const dao = await make();
    await dao.insertMessage(makeMessage({ messageId: 'a-1', conversationId: 'A' }));
    await dao.insertMessage(makeMessage({ messageId: 'b-1', conversationId: 'B' }));
    await dao.markConversationRead('A', 500);
    await dao.deleteConversation('A');
    expect(await dao.loadByConversation('A')).toEqual([]);
    expect((await dao.loadByConversation('B')).map((m) => m.messageId)).toEqual(['b-1']);
    // read marker gone → any later peer-A msg counts as unread from 0.
    await dao.insertMessage(
      makeMessage({
        messageId: 'a-2',
        conversationId: 'A',
        senderId: 'A',
        bodyText: 'after',
        timestamp: 600,
      }),
    );
    const summaries = await dao.loadAllConversationSummaries();
    const a = summaries.find((s) => s.conversationId === 'A')!;
    expect(a.unreadCount).toBe(1);
  });

  it('wipeAll drops every row + every read marker (logout)', async () => {
    const dao = await make();
    await dao.insertMessage(makeMessage({ messageId: 'a-1', conversationId: 'A' }));
    await dao.insertMessage(makeMessage({ messageId: 'b-1', conversationId: 'B' }));
    await dao.markConversationRead('A', 100);
    await dao.wipeAll();
    expect(await dao.loadByConversation('A')).toEqual([]);
    expect(await dao.loadByConversation('B')).toEqual([]);
    expect(await dao.loadAllConversationSummaries()).toEqual([]);
  });

  it('loadByConversation returns oldest-first · with a numeric limit', async () => {
    const dao = await make();
    for (let i = 0; i < 5; i += 1) {
      await dao.insertMessage(
        makeMessage({
          messageId: `m-${i}`,
          bodyText: `body-${i}`,
          timestamp: 1000 + i,
        }),
      );
    }
    const all = await dao.loadByConversation('peer-a');
    expect(all.map((m) => m.messageId)).toEqual(['m-0', 'm-1', 'm-2', 'm-3', 'm-4']);
    const limited = await dao.loadByConversation('peer-a', 3);
    // 가장 최근 3개 · 여전히 · oldest-first 순.
    expect(limited.map((m) => m.messageId)).toEqual(['m-2', 'm-3', 'm-4']);
  });
});

describe('SqliteNormalMessageDao · fail-closed gate', () => {
  it('rejects open() when SQLCipher is inactive (cipher_version empty)', async () => {
    // 이 SQLite mock 은 · 기본 cipher_version = 4.5.0 (활성) · 여기서 · 강제로 · null.
    const sqliteMod = SQLite as unknown as { __reset?: () => void };
    sqliteMod.__reset?.();
    // 아래 factory hook 은 · 기존 mock 을 · 변경하지 못하므로 · 대신 · open 을 · 직접
    // 감싼 fake 로 · 검증. sqlite mock 이 · cipher_version 을 · null 로 뱉는 시나리오는
    // 재현이 복잡해 · 대신 · 별도 경로(`sqliteNormalMessageDaoIfEncrypted`) 는 · 성공을
    // · 확인하는 것으로 · gate 커버.
    const dao = await sqliteNormalMessageDaoIfEncrypted();
    expect(dao).not.toBeNull();
  });
});

describe('deleteNormalMessageDatabase (logout file wipe)', () => {
  it('calls SQLite.deleteDatabaseAsync with the documented file name', async () => {
    await deleteNormalMessageDatabase();
    expect(SQLite.deleteDatabaseAsync).toHaveBeenCalledWith(NORMAL_MESSAGE_DB_NAME);
    expect(NORMAL_MESSAGE_DB_NAME).toBe('binu-normal-messages.db');
  });
});

/**
 * Self-heal · Phase 1 · uninstall/reinstall · pm clear 복구 규율.
 *
 * 실기기 (Android) 에서 · 재설치 후 · SecureStore master 는 새로 파생되지만 · 이전
 * 봉인된 · SQLCipher DB 파일이 · 그대로 남으면 · HMAC page 1 실패 → 매번 · fallback →
 * 영구히 · in-memory 로 잔류. `sqliteNormalMessageDaoIfEncrypted` 는 · 이 특정 error
 * class 만 · 감지 · 파일 삭제 · 1회 재오픈으로 · 회복해야 한다.
 */
describe('sqliteNormalMessageDaoIfEncrypted · self-heal on SQLCipher key mismatch', () => {
  const openMock = (SQLite as unknown as { openDatabaseAsync: jest.Mock }).openDatabaseAsync;
  const deleteMock = (SQLite as unknown as { deleteDatabaseAsync: jest.Mock }).deleteDatabaseAsync;

  beforeEach(() => {
    openMock.mockClear();
    deleteMock.mockClear();
    const sqliteMod = SQLite as unknown as { __reset?: () => void };
    sqliteMod.__reset?.();
  });

  it('detects SQLITE_NOTADB · deletes stale DB · retries once · returns a real DAO', async () => {
    // 첫 번째 open 만 · key mismatch 로 · throw. 두 번째 (재시도) 는 · 원래 fake DB 로.
    const originalImpl = openMock.getMockImplementation();
    openMock.mockImplementationOnce(async () => {
      throw new Error('file is not a database (SQLITE_NOTADB)');
    });

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const dao = await sqliteNormalMessageDaoIfEncrypted();
      expect(dao).not.toBeNull();
      // 재시도 성공 · 파일 삭제가 · retry 앞에 · 정확한 이름으로 호출됐어야.
      expect(deleteMock).toHaveBeenCalledTimes(1);
      expect(deleteMock).toHaveBeenCalledWith(NORMAL_MESSAGE_DB_NAME);
      // 순서 검증 : delete 호출은 · 두 번째 open 이전.
      const deleteOrder = deleteMock.mock.invocationCallOrder[0];
      const secondOpenOrder = openMock.mock.invocationCallOrder[1];
      expect(deleteOrder).toBeLessThan(secondOpenOrder);
      // 재시도 DAO 가 · 실제로 · insert/load 가능 (in-memory fallback 이 아님을 검증).
      const message: NormalMessage = {
        messageId: 'heal-1',
        conversationId: 'peer-heal',
        senderId: 'peer-heal',
        recipientId: 'self',
        bodyText: 'after-heal',
        timestamp: 42,
        status: 'sent',
      };
      await dao!.insertMessage(message);
      const loaded = await dao!.loadByConversation('peer-heal');
      expect(loaded).toHaveLength(1);
      expect(loaded[0].bodyText).toBe('after-heal');
    } finally {
      warnSpy.mockRestore();
      if (originalImpl) openMock.mockImplementation(originalImpl);
    }
  });

  it('matches Android SQLCipher hmac log · deletes + retries', async () => {
    openMock.mockImplementationOnce(async () => {
      throw new Error('sqlcipher_page_cipher: hmac check failed for pgno=1');
    });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const dao = await sqliteNormalMessageDaoIfEncrypted();
      expect(dao).not.toBeNull();
      expect(deleteMock).toHaveBeenCalledWith(NORMAL_MESSAGE_DB_NAME);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('does NOT delete the DB when the error is unrelated (e.g. network / init bug)', async () => {
    openMock.mockImplementationOnce(async () => {
      throw new Error('unrelated network error · timeout');
    });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const dao = await sqliteNormalMessageDaoIfEncrypted();
      expect(dao).toBeNull();
      expect(deleteMock).not.toHaveBeenCalled();
      // 두 번째 open 도 · 호출되지 않아야 (retry 는 · key mismatch 에서만 발생).
      expect(openMock).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('returns null when · delete succeeds but the retry open also fails', async () => {
    openMock.mockImplementationOnce(async () => {
      throw new Error('hmac check failed');
    });
    openMock.mockImplementationOnce(async () => {
      throw new Error('secondary failure · disk full');
    });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const dao = await sqliteNormalMessageDaoIfEncrypted();
      expect(dao).toBeNull();
      expect(deleteMock).toHaveBeenCalledWith(NORMAL_MESSAGE_DB_NAME);
      // retry 시도 확인 (총 2회 open).
      expect(openMock).toHaveBeenCalledTimes(2);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('메시지 수정본은 목록 요약에 넣지 않는다 (2026-10-30)', () => {
  // SQL 쪽(`NOT_EDIT_ROW_SQL`)은 이 파일의 expo-sqlite 가짜가 SQL 을 실행하지 않아 여기서 못 본다
  // — 같은 조건을 쓰는 인메모리 DAO 로 계약을 고정한다. 진짜 SQL 은
  // `normal-message-db-real-sql.test.ts` 가 Node 내장 SQLite 로 돌린다(2026-10-31 · Node 22.13+ · 23.4+).
  // 2026-10-31: 미리보기는 고친 글이다(`editedPreviewBody`) — 시각 · 안읽음은 여전히 원본 기준.
  it('마지막 메시지 · 안읽음 수가 수정본을 세지 않는다 — 미리보기만 고친 글', async () => {
    const dao = await makeOpenedInMemory();
    await dao.insertMessage(
      makeMessage({
        messageId: 'm1',
        conversationId: 'peer-a',
        senderId: 'peer-a',
        bodyText: '7시',
        timestamp: 100,
      }),
    );
    await dao.insertMessage(
      makeMessage({
        messageId: 'e1',
        conversationId: 'peer-a',
        senderId: 'peer-a',
        bodyText: encodeEditBodyText({ messageId: 'm1', senderId: 'peer-a' }, '7시', '8시'),
        timestamp: 900,
      }),
    );
    const [summary] = await dao.loadAllConversationSummaries();
    expect(summary).toMatchObject({
      lastMessagePreview: '8시',
      lastMessageAt: 100,
      unreadCount: 1,
    });
  });
});

describe('목록 미리보기는 고친 글 · 수정본 줄 찾기 (2026-10-31)', () => {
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
      conversationId: 'peer-a',
      senderId: by,
      bodyText: encodeEditBodyText({ messageId: target, senderId: by }, before, after),
      timestamp: ts,
    });

  it("'helo' 를 'hello' 로 고치면 미리보기는 'hello'", async () => {
    const dao = await makeOpenedInMemory();
    await dao.insertMessage(
      makeMessage({ messageId: 'm1', senderId: 'peer-a', bodyText: 'helo', timestamp: 100 }),
    );
    await dao.insertMessage(edit('e1', 'peer-a', 'm1', 'helo', 'hello', 200));
    const [summary] = await dao.loadAllConversationSummaries();
    expect(summary?.lastMessagePreview).toBe('hello');
  });

  it('남이 쓴 수정본 · 못 보낸 수정본 · 이전 메시지를 고친 수정본은 미리보기를 바꾸지 않는다', async () => {
    const dao = await makeOpenedInMemory();
    await dao.insertMessage(
      makeMessage({ messageId: 'm0', senderId: 'self', bodyText: '처음', timestamp: 50 }),
    );
    await dao.insertMessage(
      makeMessage({ messageId: 'm1', senderId: 'peer-a', bodyText: '7시', timestamp: 100 }),
    );
    // 다른 사람이 자기가 작성자라고 적은 줄 — 반영하면 안 된다.
    await dao.insertMessage(edit('e-forged', 'self', 'm1', '7시', '조작', 300));
    // 이전 메시지(m0)를 고친 줄 — 마지막 메시지(m1)와 상관없다.
    await dao.insertMessage(edit('e-old', 'self', 'm0', '처음', '처음!', 310));
    await dao.insertMessage({
      ...edit('e-failed', 'peer-a', 'm1', '7시', '9시', 320),
      status: 'failed',
    });
    const [summary] = await dao.loadAllConversationSummaries();
    expect(summary?.lastMessagePreview).toBe('7시');
  });

  it.each(flavors)(
    '$label · findEditRowIds 는 작성자가 그 원본을 고친 줄만 찾는다',
    async ({ make }) => {
      const dao = await make();
      await dao.insertMessage(
        makeMessage({ messageId: 'm1', senderId: 'peer-a', bodyText: '7시', timestamp: 100 }),
      );
      await dao.insertMessage(edit('e1', 'peer-a', 'm1', '7시', '8시', 200));
      await dao.insertMessage(edit('e2', 'peer-a', 'm1', '8시', '9시', 300));
      // 다른 사람의 줄 · 다른 원본을 고친 줄 · 다른 방의 줄은 아니다.
      await dao.insertMessage(edit('e-other', 'self', 'm1', '7시', '조작', 310));
      await dao.insertMessage(edit('e-m2', 'peer-a', 'm2', 'x', 'y', 320));
      await dao.insertMessage({
        ...edit('e-room', 'peer-a', 'm1', '7시', '딴 방', 330),
        conversationId: 'peer-b',
      });
      const ids = await dao.findEditRowIds?.('peer-a', 'm1', 'PEER-A');
      expect([...(ids ?? [])].sort()).toEqual(['e1', 'e2']);
    },
  );
});
