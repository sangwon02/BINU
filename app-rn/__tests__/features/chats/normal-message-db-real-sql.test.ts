/**
 * 일반 1:1 · 일반 단톡 DAO 의 **진짜 SQL** 을 진짜 SQLite 로 돌린다 (2026-10-31).
 *
 * `normal-message-db.test.ts` · `normal-group-message-db.test.ts` 의 expo-sqlite 가짜는 SQL 을 실행하지
 * 않고 정규식으로 갈래만 골라 JS 로 흉내 낸다 — 수정본 줄 찾기(`findEditRowIds`)와 목록 미리보기의
 * 수정본 하위 쿼리(`last_edit_body`)는 그 가짜에서 한 번도 돈 적이 없다. 여기서는 expo-sqlite 를 Node
 * 내장 SQLite(`node:sqlite`)로 바꿔, DAO 가 만드는 표(`CREATE TABLE`)와 쿼리 문자열을 그대로 돌린다.
 * SQLCipher 전용 PRAGMA(key · cipher_version)만 가짜가 받아 준다.
 *
 * 지키는 것: `_` · `%` 가 든 id 도 글자 그대로 찾는다(LIKE 와일드카드로 번지지 않는다) · 같은 방의
 * 다른 사람이 작성자라고 적은 수정본은 SQL 단계에서 빠진다 · 못 보낸 수정본은 미리보기에 안 쓰지만
 * 지울 때는 찾는다 · 수정본은 마지막 시각 · 안읽음 수를 움직이지 않는다 · 메시지 없는 단톡도 목록에 선다 ·
 * 라임이가 옛 줄의 수정본을 찾을 때(`since`)는 (방, 시각) 색인의 범위로 — 방 전체를 훑지 않는다.
 *
 * ⚠️ `node:sqlite` 는 Node 22.13+ · 23.4+ 에만 있다. CI(Node 20)에서는 이 파일을 건너뛴다 — 로컬(Node 24)에서 돈다.
 */

import * as SQLite from 'expo-sqlite';

import { encodeCommentBodyText } from '@/features/chats/message-comment';
import { encodeEditBodyText } from '@/features/chats/message-edit';
import {
  SqliteNormalGroupMessageDao,
  type NormalGroupMessage,
} from '@/features/chats/normal-group-message-db';
import { SqliteNormalMessageDao, type NormalMessage } from '@/features/chats/normal-message-db';
import { encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { sealNormalBody } from '@/features/chats/normal-sealed-envelope';
import { presentSummaryPreview } from '@/features/chats/normal-sealed-present';

// passphrase.ts 를 거치지 않는다(키를 직접 넣는다) — 다른 DAO 테스트와 같은 표면만 비운다.
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(32) }));

/** DAO 가 돌린 SELECT 와 그 인자 · 결과 — SQL 이 스스로 걸렀는지(JS 뒷거름 전) 본다. */
const mockSqlLog: { sql: string; params: unknown[]; rows: Record<string, unknown>[] }[] = [];

jest.mock('expo-sqlite', () => {
  // Node 20 에는 없다 — 그때는 여는 순간 던지고, 아래 스위트는 건너뛴다.
  let DatabaseSync: (typeof import('node:sqlite'))['DatabaseSync'] | null = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    DatabaseSync = (require('node:sqlite') as typeof import('node:sqlite')).DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  const dbs = new Map<string, InstanceType<(typeof import('node:sqlite'))['DatabaseSync']>>();
  const bind = (params?: unknown[]) => (params ?? []) as (string | number | null)[];
  return {
    openDatabaseAsync: async (name: string) => {
      if (DatabaseSync === null) throw new Error('node:sqlite is not available');
      let db = dbs.get(name);
      if (db === undefined) {
        db = new DatabaseSync(':memory:');
        dbs.set(name, db);
      }
      const handle = db;
      return {
        execAsync: async (sql: string) => {
          // SQLCipher 전용 — 평범한 SQLite 에는 키가 없다.
          if (/^\s*PRAGMA\s+key\s*=/i.test(sql)) return;
          handle.exec(sql);
        },
        getFirstAsync: async (sql: string, params?: unknown[]) => {
          if (/PRAGMA\s+cipher_version/i.test(sql)) return { cipher_version: 'node:sqlite' };
          return handle.prepare(sql).get(...bind(params)) ?? null;
        },
        getAllAsync: async (sql: string, params?: unknown[]) => {
          const rows = handle.prepare(sql).all(...bind(params)) as Record<string, unknown>[];
          mockSqlLog.push({ sql, params: params ?? [], rows });
          return rows;
        },
        runAsync: async (sql: string, params?: unknown[]) => {
          handle.prepare(sql).run(...bind(params));
        },
        closeAsync: async () => undefined,
      };
    },
    deleteDatabaseAsync: async (name: string) => {
      dbs.get(name)?.close();
      dbs.delete(name);
    },
    __reset: () => {
      for (const db of dbs.values()) db.close();
      dbs.clear();
    },
    /** 열린 DB 에서 그 쿼리의 실행 계획(`EXPLAIN QUERY PLAN` 의 detail). */
    __plan: (sql: string, params?: unknown[]) => {
      const db = dbs.values().next().value;
      if (db === undefined) throw new Error('no open database');
      return (
        db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...bind(params)) as { detail: string }[]
      ).map((r) => r.detail);
    },
  };
});

function nodeSqliteAvailable(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('node:sqlite');
    return true;
  } catch {
    return false;
  }
}

const describeRealSql = nodeSqliteAvailable() ? describe : describe.skip;

const KEY = new Uint8Array(32).fill(7);

beforeEach(() => {
  (SQLite as unknown as { __reset: () => void }).__reset();
  mockSqlLog.length = 0;
});

/** `findEditRowIds` 의 SQL 이 돌려준 후보 줄 id — JS 확인(`isOwnEditOf`) 전이다. */
function editCandidateIds(): string[] {
  const call = mockSqlLog.find((c) => /^\s*SELECT message_id, sender_id, body_text\s/.test(c.sql));
  if (call === undefined) throw new Error('findEditRowIds 쿼리가 돌지 않았다');
  return call.rows.map((r) => String(r.message_id)).sort();
}

/** 마지막 `findEditRowIds` 쿼리의 실행 계획 — 색인을 어디까지 쓰는지 본다. */
function lastEditQueryPlan(): string[] {
  const call = mockSqlLog
    .filter((c) => /^\s*SELECT message_id, sender_id, body_text\s/.test(c.sql))
    .at(-1);
  if (call === undefined) throw new Error('findEditRowIds 쿼리가 돌지 않았다');
  return (SQLite as unknown as { __plan: (sql: string, params: unknown[]) => string[] }).__plan(
    call.sql,
    call.params,
  );
}

describeRealSql('SqliteNormalMessageDao · 진짜 SQL (node:sqlite)', () => {
  // 방 id · 메시지 id 에 LIKE 와일드카드 글자(`_` `%`)를 일부러 넣는다.
  const PEER = 'peer_%a';
  let dao: SqliteNormalMessageDao;

  beforeEach(async () => {
    dao = new SqliteNormalMessageDao('real-sql-normal.db', KEY);
    await dao.open();
  });

  afterEach(async () => {
    await dao.close();
  });

  function msg(over: Partial<NormalMessage> & { messageId: string }): NormalMessage {
    return {
      conversationId: PEER,
      senderId: PEER,
      recipientId: 'self',
      bodyText: 'x',
      timestamp: 100,
      status: 'delivered',
      ...over,
    };
  }

  /** `by` 가 보낸 줄 — 본문에는 작성자가 `author` 라고 적혀 있다(보통은 같다). */
  function edit(
    messageId: string,
    target: string,
    after: string,
    timestamp: number,
    over: Partial<NormalMessage> & { author?: string } = {},
  ): NormalMessage {
    const { author, ...rest } = over;
    const by = rest.senderId ?? PEER;
    return msg({
      messageId,
      senderId: by,
      bodyText: encodeEditBodyText({ messageId: target, senderId: author ?? by }, '전', after),
      timestamp,
      ...rest,
    });
  }

  it('advanceConversationRead — 내 PC 에서 읽은 곳까지 읽음, 더 앞선 값은 되돌리지 않는다(2026-11-27)', async () => {
    await dao.insertMessage(msg({ messageId: 'a', timestamp: 100 }));
    await dao.insertMessage(msg({ messageId: 'b', timestamp: 200 }));
    await dao.insertMessage(msg({ messageId: 'c', timestamp: 300 }));
    const unread = async () =>
      (await dao.loadAllConversationSummaries()).find((x) => x.conversationId === PEER)!
        .unreadCount;
    expect(await unread()).toBe(3);
    await dao.advanceConversationRead(PEER, 200); // 처음(기록 없음)
    expect(await unread()).toBe(1);
    await dao.advanceConversationRead(PEER, 150); // 늦게 온 작은 값
    expect(await unread()).toBe(1);
    await dao.markConversationRead(PEER, 250); // 휴대폰에서 방을 엶(기존 경로)
    await dao.advanceConversationRead(PEER, 220);
    expect(await unread()).toBe(1);
    await dao.advanceConversationRead(PEER, 300);
    expect(await unread()).toBe(0);
  });

  it('findEditRowIds — 작성자가 그 원본을 고친 줄만, id 글자 그대로', async () => {
    await dao.insertMessage(msg({ messageId: 'm_1%', bodyText: '7시' }));
    await dao.insertMessage(edit('e1', 'm_1%', '8시', 200));
    // 못 보낸 수정본도 지울 때는 찾는다(남기면 그 줄에 고치기 전 글이 남는다).
    await dao.insertMessage(edit('e2', 'm_1%', '9시', 210, { status: 'failed' }));
    // `_` 가 와일드카드였다면 걸렸을 다른 원본 · 원본 id 로 시작하는 다른 원본.
    await dao.insertMessage(edit('e-wild', 'mx1%', '딴 글', 220));
    await dao.insertMessage(edit('e-prefix', 'm_1%%', '딴 글', 230));
    // 같은 방의 다른 사람이 작성자라고 적은 줄.
    await dao.insertMessage(
      edit('e-forged', 'm_1%', '조작', 240, { senderId: 'self', author: PEER }),
    );
    // 다른 방의 같은 원본 id.
    await dao.insertMessage(edit('e-room', 'm_1%', '딴 방', 250, { conversationId: 'peer_b' }));
    // 같은 원본에 단 댓글 · 보통 답장은 수정본이 아니다.
    await dao.insertMessage(
      msg({
        messageId: 'c1',
        bodyText: encodeCommentBodyText({ messageId: 'm_1%', senderId: PEER }, '7시', '좋아'),
        timestamp: 260,
      }),
    );
    await dao.insertMessage(
      msg({
        messageId: 'r1',
        bodyText: encodeReplyBodyText({ messageId: 'm_1%', senderId: PEER, snippet: '7시' }, '응'),
        timestamp: 270,
      }),
    );

    // 작성자 대소문자는 가리지 않는다.
    const ids = await dao.findEditRowIds(PEER, 'm_1%', 'PEER_%A');
    expect([...ids].sort()).toEqual(['e1', 'e2']);
    // SQL 이 스스로 거른다 — 뒤의 JS 확인에 기대지 않는다.
    expect(editCandidateIds()).toEqual(['e1', 'e2']);
  });

  it('findEditRowIds(since) — 그 시각 뒤 줄만, (방, 시각) 색인의 범위로 찾는다(라임이 옛 줄 · 2026-11-13)', async () => {
    await dao.insertMessage(msg({ messageId: 'm_1%', bodyText: '7시', timestamp: 150 }));
    await dao.insertMessage(edit('e1', 'm_1%', '8시', 200));
    // 원본보다 앞선 줄 — 범위 밖이라 SQL 이 보지 않는다.
    await dao.insertMessage(edit('e-old', 'm_1%', '딴 글', 120));

    expect(await dao.findEditRowIds(PEER, 'm_1%', PEER, 150)).toEqual(['e1']);
    expect(editCandidateIds()).toEqual(['e1']);
    // 방만 좁히고 방 전체를 훑지 않는다 — 시각까지 색인으로 자른다.
    expect(lastEditQueryPlan().join(' ')).toMatch(/\(conversation_id=\? AND timestamp>\?\)/);
    // 지울 때(since 없음)는 예전 그대로 방 전체에서 찾는다.
    expect([...(await dao.findEditRowIds(PEER, 'm_1%', PEER))].sort()).toEqual(['e-old', 'e1']);
  });

  it('목록 미리보기는 고친 글 — 남이 적은 · 못 보낸 · 다른 원본을 고친 줄은 쓰지 않는다', async () => {
    await dao.insertMessage(
      msg({ messageId: 'm0', senderId: 'self', bodyText: '처음', timestamp: 50 }),
    );
    await dao.insertMessage(msg({ messageId: 'm_1%', bodyText: 'helo', timestamp: 100 }));
    await dao.insertMessage(edit('e1', 'm_1%', 'hello', 200));
    await dao.insertMessage(edit('e-failed', 'm_1%', '실패', 300, { status: 'failed' }));
    // 가장 늦은 두 줄 — SQL 이 거르지 못하면 LIMIT 1 이 이 줄을 골라 미리보기가 틀린다.
    await dao.insertMessage(
      edit('e-forged', 'm_1%', '조작', 400, { senderId: 'self', author: PEER }),
    );
    await dao.insertMessage(edit('e-wild', 'mx1%', '딴 글', 500));
    await dao.insertMessage(
      msg({
        messageId: 'b1',
        conversationId: 'peer_b',
        senderId: 'peer_b',
        bodyText: 'b',
        timestamp: 300,
      }),
    );

    const summaries = await dao.loadAllConversationSummaries();
    expect(summaries.map((s) => s.conversationId)).toEqual(['peer_b', PEER]);
    const mine = summaries.find((s) => s.conversationId === PEER);
    expect(mine).toMatchObject({ lastMessagePreview: 'hello', lastMessageAt: 100, unreadCount: 1 });
    expect(summaries.find((s) => s.conversationId === 'peer_b')).toMatchObject({
      lastMessagePreview: 'b',
      unreadCount: 1,
    });
  });

  describe('일반 채팅 모듈 보호 · 봉인된 미리보기 (2026-11-01)', () => {
    const seal = (inner: string, kind: 'msg' | 'edit' = 'msg', target = '') =>
      sealNormalBody({ authorId: PEER, kind, targetId: target, quoteSenderId: PEER, inner });
    const shown = () => true;
    const hidden = () => false;

    it('봉인된 마지막 메시지는 원문 + 여는 데 필요한 id 를 넘기고, 키로 열면 미리보기가 된다', async () => {
      await dao.insertMessage(msg({ messageId: 's_1%', bodyText: seal('보호된 마지막 말') }));
      const [summary] = await dao.loadAllConversationSummaries();
      expect(summary?.lastMessagePreview).toContain('"pg"');
      expect(summary?.sealedPreview).toEqual({
        last: {
          messageId: 's_1%',
          senderId: PEER,
          recipientId: 'self',
          bodyText: expect.any(String),
        },
        edit: null,
      });
      expect(presentSummaryPreview(summary!, shown)).toBe('보호된 마지막 말');
      expect(presentSummaryPreview(summary!, hidden)).toBe(summary?.lastMessagePreview);
    });

    it('평문 마지막 메시지에 봉인 수정본이 있으면 그 수정본 id 까지 넘긴다 — 봉투에 글을 얹지 않는다', async () => {
      await dao.insertMessage(msg({ messageId: 'p1', bodyText: '평문 원본', timestamp: 100 }));
      await dao.insertMessage(
        msg({
          messageId: 'se1',
          bodyText: seal('보호된 수정', 'edit', 'p1'),
          timestamp: 200,
        }),
      );
      const [summary] = await dao.loadAllConversationSummaries();
      expect(summary?.lastMessagePreview).toBe('평문 원본');
      expect(summary?.sealedPreview?.edit).toEqual({
        messageId: 'se1',
        senderId: PEER,
        recipientId: 'self',
        bodyText: expect.any(String),
      });
      expect(presentSummaryPreview(summary!, shown)).toBe('보호된 수정');
      // 수정본을 못 열면 옛 글 대신 잠금(원문 그대로 넘겨 목록이 🔒 로 그린다).
      expect(presentSummaryPreview(summary!, hidden)).toBe(summary?.sealedPreview?.edit?.bodyText);
    });

    it('봉인이 없으면 예전 그대로 (sealedPreview 없음)', async () => {
      await dao.insertMessage(msg({ messageId: 'n1', bodyText: '그냥' }));
      const [summary] = await dao.loadAllConversationSummaries();
      expect(summary?.sealedPreview).toBeUndefined();
      expect(summary?.lastMessagePreview).toBe('그냥');
    });
  });

  it('고친 적 없는 마지막 메시지는 그대로 · 이전 메시지를 고친 줄은 상관없다', async () => {
    await dao.insertMessage(msg({ messageId: 'm0', bodyText: '처음', timestamp: 50 }));
    await dao.insertMessage(msg({ messageId: 'm1', bodyText: '7시', timestamp: 100 }));
    await dao.insertMessage(edit('e0', 'm0', '처음!', 200));
    const [summary] = await dao.loadAllConversationSummaries();
    expect(summary).toMatchObject({ lastMessagePreview: '7시', lastMessageAt: 100 });
  });
});

describeRealSql('SqliteNormalGroupMessageDao · 진짜 SQL (node:sqlite)', () => {
  const GROUP = 'g_%1';
  let dao: SqliteNormalGroupMessageDao;

  beforeEach(async () => {
    dao = new SqliteNormalGroupMessageDao('real-sql-group.db', KEY);
    await dao.open();
    await dao.upsertGroupMeta({
      groupId: GROUP,
      groupName: '점심팟',
      ownerId: 'alice',
      memberIds: ['alice', 'bob'],
    });
  });

  afterEach(async () => {
    await dao.close();
  });

  function gmsg(over: Partial<NormalGroupMessage> & { messageId: string }): NormalGroupMessage {
    return {
      groupId: GROUP,
      senderId: 'alice',
      bodyText: 'x',
      timestamp: 100,
      status: 'delivered',
      ...over,
    };
  }

  function gedit(
    messageId: string,
    target: string,
    after: string,
    timestamp: number,
    over: Partial<NormalGroupMessage> & { author?: string } = {},
  ): NormalGroupMessage {
    const { author, ...rest } = over;
    const by = rest.senderId ?? 'alice';
    return gmsg({
      messageId,
      senderId: by,
      bodyText: encodeEditBodyText({ messageId: target, senderId: author ?? by }, '전', after),
      timestamp,
      ...rest,
    });
  }

  it('findEditRowIds — 같은 단톡의 다른 멤버가 끼워 넣은 줄 · 와일드카드로 번진 줄은 SQL 이 거른다', async () => {
    await dao.insertMessage(gmsg({ messageId: 'g_m%', bodyText: '7시' }));
    await dao.insertMessage(gedit('e1', 'g_m%', '8시', 200));
    await dao.insertMessage(gedit('e-fail', 'g_m%', '9시', 210, { status: 'failed' }));
    await dao.insertMessage(
      gedit('e-forged', 'g_m%', '조작', 220, { senderId: 'bob', author: 'alice' }),
    );
    await dao.insertMessage(gedit('e-wild', 'gxm%', '딴 글', 230));
    await dao.insertMessage(gedit('e-room', 'g_m%', '딴 방', 240, { groupId: 'g_other' }));

    const ids = await dao.findEditRowIds(GROUP, 'g_m%', 'ALICE');
    expect([...ids].sort()).toEqual(['e-fail', 'e1']);
    expect(editCandidateIds()).toEqual(['e-fail', 'e1']);
  });

  it('findEditRowIds(since) — 그 시각 뒤 줄만, (방, 시각) 색인의 범위로 찾는다(라임이 옛 줄 · 2026-11-13)', async () => {
    await dao.insertMessage(gmsg({ messageId: 'g_m%', bodyText: '7시', timestamp: 150 }));
    await dao.insertMessage(gedit('e1', 'g_m%', '8시', 200));
    await dao.insertMessage(gedit('e-old', 'g_m%', '딴 글', 120));

    expect(await dao.findEditRowIds(GROUP, 'g_m%', 'alice', 150)).toEqual(['e1']);
    expect(editCandidateIds()).toEqual(['e1']);
    expect(lastEditQueryPlan().join(' ')).toMatch(/\(group_id=\? AND timestamp>\?\)/);
    expect([...(await dao.findEditRowIds(GROUP, 'g_m%', 'alice'))].sort()).toEqual(['e-old', 'e1']);
  });

  it('목록 미리보기는 고친 글 · 메시지 없는 단톡도 빈 미리보기로 선다', async () => {
    await dao.upsertGroupMeta({
      groupId: 'g_empty',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice'],
    });
    await dao.insertMessage(gmsg({ messageId: 'g_m%', bodyText: '7시', timestamp: 100 }));
    await dao.insertMessage(gedit('e1', 'g_m%', '8시', 200));
    await dao.insertMessage(gedit('e-fail', 'g_m%', '9시', 300, { status: 'failed' }));
    await dao.insertMessage(
      gedit('e-forged', 'g_m%', '조작', 400, { senderId: 'bob', author: 'alice' }),
    );
    await dao.insertMessage(gedit('e-wild', 'gxm%', '딴 글', 500));

    const summaries = await dao.loadAllGroupSummaries();
    expect(summaries.map((s) => s.groupId)).toEqual([GROUP, 'g_empty']);
    expect(summaries[0]).toMatchObject({
      lastMessagePreview: '8시',
      lastMessageAt: 100,
      unreadCount: 1,
      memberIds: ['alice', 'bob'],
    });
    expect(summaries[1]).toMatchObject({
      groupId: 'g_empty',
      lastMessagePreview: null,
      lastMessageAt: null,
      unreadCount: 0,
    });
  });
});
