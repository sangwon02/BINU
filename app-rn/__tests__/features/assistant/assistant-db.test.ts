import {
  InMemoryAssistantDao,
  LOG_LIMIT,
  SqliteAssistantDao,
  openAssistantDao,
  type AssistantDao,
  type RoomRecord,
} from '@/features/assistant/db/assistant-db';
import type { EpisodeStateJSON } from '@/features/assistant/session/episode-session';

/**
 * 라임이 저장소 — 같은 시나리오를 메모리 구현과 SQLCipher 구현에 똑같이 돌린다.
 *
 * SQLite 구현은 expo-sqlite 를 Node 내장 SQLite(`node:sqlite`, Node 22.13+)로 바꿔 진짜 SQL 을 실행한다.
 * CI(Node 20)에는 없어서 그때는 건너뛰고, 같은 동작은 메모리 구현 쪽이 CI 에서 확인한다.
 */

const HAS_NODE_SQLITE = (() => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- node:sqlite 는 Node 22.13+ 에만 있어 조건부로 부른다
    require('node:sqlite');
    return true;
  } catch {
    return false;
  }
})();

jest.mock('@/crypto/normal/keys/passphrase', () => ({
  getAssistantDbKey: async () => new Uint8Array(32).fill(7),
}));

jest.mock('expo-sqlite', () => {
  const dbs = new Map();
  const state = {
    cipherVersion: '4.5.0',
    failMaster: null as string | null,
    failOnce: false,
    deleted: [] as string[],
  };
  function handle(db: { exec: (s: string) => void; prepare: (s: string) => any }) {
    const strip = (sql: string) => sql.trim();
    return {
      execAsync: async (sql: string) => {
        if (/^PRAGMA\s+key/i.test(strip(sql))) return;
        db.exec(sql);
      },
      getFirstAsync: async (sql: string, params: unknown[] = []) => {
        if (/^PRAGMA\s+cipher_version/i.test(strip(sql)))
          return { cipher_version: state.cipherVersion };
        return db.prepare(sql).get(...params) ?? null;
      },
      getAllAsync: async (sql: string, params: unknown[] = []) => {
        if (state.failMaster && /sqlite_master/.test(sql)) {
          const message = state.failMaster;
          if (state.failOnce) state.failMaster = null;
          throw new Error(message);
        }
        return db.prepare(sql).all(...params);
      },
      runAsync: async (sql: string, params: unknown[] = []) => db.prepare(sql).run(...params),
      withTransactionAsync: async (fn: () => Promise<void>) => {
        db.exec('BEGIN');
        try {
          await fn();
          db.exec('COMMIT');
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      },
      closeAsync: async () => undefined,
    };
  }
  return {
    __state: state,
    openDatabaseAsync: async (name: string) => {
      if (!dbs.has(name)) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- node:sqlite 는 Node 22.13+ 에만 있어 조건부로 부른다
        const { DatabaseSync } = require('node:sqlite');
        dbs.set(name, new DatabaseSync(':memory:'));
      }
      return handle(dbs.get(name));
    },
    deleteDatabaseAsync: async (name: string) => {
      state.deleted.push(name);
      dbs.delete(name);
    },
  };
});

const room = (roomId: string, nextSeq = 3): RoomRecord => ({
  roomId,
  memory: {
    plan: { id: 1, status: 'agreed', ts: 100, d: { v: '토요일', m: 1 } },
    places: [{ v: '을지로', m: 2, ts: 100 }],
    n_plans: 1,
  },
  nextSeq,
  watermarkTs: 100,
  updatedAt: 200,
});

let seq = 0;
const suites: [string, () => Promise<AssistantDao>][] = [
  ['InMemoryAssistantDao', async () => new InMemoryAssistantDao()],
];
if (HAS_NODE_SQLITE) {
  suites.push(['SqliteAssistantDao', async () => new SqliteAssistantDao(`t${(seq += 1)}.db`)]);
}

describe.each(suites)('%s', (_name, make) => {
  let dao: AssistantDao;
  beforeEach(async () => {
    dao = await make();
    await dao.open();
  });
  afterEach(async () => {
    await dao.close();
  });

  it('commitMessage — 번호 대응과 방 기록을 한 번에 남긴다', async () => {
    await dao.commitMessage(room('g1', 4), [{ roomId: 'g1', messageId: 'm3', seq: 3, ts: 30 }]);
    expect(await dao.loadRoom('g1')).toEqual(room('g1', 4));
    expect(await dao.loadMessageRefs('g1')).toEqual([
      { roomId: 'g1', messageId: 'm3', seq: 3, ts: 30 },
    ]);
  });

  it('동시에 쓰는 기록 · 트랜잭션이 서로 섞이지 않는다', async () => {
    await Promise.all([
      dao.appendLog({ kind: 'app1', roomId: 'g1', data: 1, createdAt: 1 }),
      dao.appendLog({ kind: 'app1', roomId: 'g1', data: 2, createdAt: 2 }),
      dao.commitMessage(room('g1'), [{ roomId: 'g1', messageId: 'm1', seq: 1, ts: 1 }]),
      dao.deleteMessage('nope'),
    ]);
    expect((await dao.listLogs('app1')).map((l) => l.data)).toEqual([2, 1]);
    expect(await dao.loadRoom('g1')).toEqual(room('g1'));
  });

  it('방 기억을 저장하고 그대로 읽는다', async () => {
    expect(await dao.loadRoom('g1')).toBeNull();
    await dao.saveRoom(room('g1'));
    await dao.saveRoom(room('g1', 9));
    expect(await dao.loadRoom('g1')).toEqual(room('g1', 9));
  });

  it('에피소드 상태를 기억과 함께 저장하고 그대로 읽는다 — 없으면 기억만', async () => {
    const episode: EpisodeStateJSON = {
      ep: {
        ep_id: 2,
        opened_by: 'O1',
        room: [['을지로', 2]],
        start: 3,
        lines: [
          { k: 1, mid: 2, sender: 'me', content: true },
          { k: 2, mid: 3, sender: 'peer', content: false },
        ],
        n_lines: 2,
        n_prev: 1,
        trimmed: 0,
        n_judged: 1,
        idle: 1,
        carried: 0,
        open_ts: 100,
        last_ts: 160,
      },
      n_ep: 2,
      closed: 1,
    };
    const withEpisode: RoomRecord = { ...room('g1'), episode };
    await dao.saveRoom(withEpisode);
    expect(await dao.loadRoom('g1')).toEqual(withEpisode);
    await dao.commitMessage({ ...withEpisode, episode: null, nextSeq: 5 }, []);
    const back = await dao.loadRoom('g1');
    expect(back?.episode ?? null).toBeNull();
    expect(back?.memory).toEqual(withEpisode.memory);
    expect(back?.nextSeq).toBe(5);
    await dao.saveRoom(room('g2'));
    expect(await dao.loadRoom('g2')).toEqual(room('g2'));
  });

  it('메시지 번호 대응은 방 안 번호 순 · 같은 메시지는 덮어쓴다', async () => {
    await dao.putMessageRefs([
      { roomId: 'g1', messageId: 'b', seq: 2, ts: 20 },
      { roomId: 'g1', messageId: 'a', seq: 1, ts: 10 },
      { roomId: 'g2', messageId: 'c', seq: 1, ts: 10 },
    ]);
    await dao.putMessageRefs([{ roomId: 'g1', messageId: 'a', seq: 1, ts: 11 }]);
    expect(await dao.loadMessageRefs('g1')).toEqual([
      { roomId: 'g1', messageId: 'a', seq: 1, ts: 11 },
      { roomId: 'g1', messageId: 'b', seq: 2, ts: 20 },
    ]);
  });

  it('판정은 메시지 id 로 찾는다(많아도 나눠 묻는다)', async () => {
    for (let i = 0; i < 600; i += 1) {
      await dao.putAnalysis({
        messageId: `m${i}`,
        roomId: 'g1',
        engineId: 'scripted',
        contractVersion: '0.2.1',
        route: i % 2 ? 'sched.open' : null,
        result: { label: { i: 0, r: 'casual_chat' }, rejects: [] },
        createdAt: i,
      });
    }
    const got = await dao.getAnalyses(Array.from({ length: 700 }, (_, i) => `m${i}`));
    expect(got.size).toBe(600);
    expect(got.get('m1')).toMatchObject({ route: 'sched.open', result: { rejects: [] } });
  });

  it('제안 — 방별 · 최근 것부터 · 상태 갱신', async () => {
    const s = (id: string, roomId: string, createdAt: number) => ({
      id,
      roomId,
      messageId: `msg-${id}`,
      kind: 'calendar',
      status: 'pending' as const,
      payload: { title: id },
      createdAt,
      updatedAt: createdAt,
    });
    await dao.putSuggestion(s('a', 'g1', 1));
    await dao.putSuggestion(s('b', 'g1', 2));
    await dao.putSuggestion(s('c', 'g2', 3));
    await dao.putSuggestion({ ...s('a', 'g1', 1), status: 'dismissed', updatedAt: 5 });
    expect((await dao.listSuggestions('g1')).map((x) => [x.id, x.status])).toEqual([
      ['b', 'pending'],
      ['a', 'dismissed'],
    ]);
    expect(await dao.listSuggestions()).toHaveLength(3);
  });

  it('기록은 종류마다 상한까지 · 최근 것부터', async () => {
    for (let i = 0; i < LOG_LIMIT.app1 + 5; i += 1) {
      await dao.appendLog({ kind: 'app1', roomId: 'g1', data: { i }, createdAt: i });
    }
    await dao.appendLog({
      kind: 'reject',
      roomId: 'g1',
      data: { reason: 'evidence:l' },
      createdAt: 1,
    });
    const logs = await dao.listLogs('app1');
    expect(logs).toHaveLength(LOG_LIMIT.app1);
    expect(logs[0].data).toEqual({ i: LOG_LIMIT.app1 + 4 });
    expect(await dao.listLogs('reject')).toHaveLength(1);
    expect(await dao.listLogs('app1', 3)).toHaveLength(3);
  });

  it('방 삭제 · 메시지 삭제 · 오래된 것 정리 · 모두 지우기', async () => {
    await dao.saveRoom(room('g1'));
    await dao.saveRoom(room('g2'));
    await dao.putMessageRefs([
      { roomId: 'g1', messageId: 'a', seq: 1, ts: 10 },
      { roomId: 'g2', messageId: 'b', seq: 1, ts: 500 },
      { roomId: 'g2', messageId: 'old', seq: 2, ts: 5 },
    ]);
    const analysis = (messageId: string, roomId: string, createdAt: number) => ({
      messageId,
      roomId,
      engineId: 'x',
      contractVersion: 'v',
      route: null,
      result: {},
      createdAt,
    });
    await dao.putAnalysis(analysis('a', 'g1', 10));
    await dao.putAnalysis(analysis('b', 'g2', 500));
    await dao.putAnalysis(analysis('old', 'g2', 5));
    await dao.putSuggestion({
      id: 's1',
      roomId: 'g2',
      messageId: 'b',
      kind: 'calendar',
      status: 'pending',
      payload: {},
      createdAt: 1,
      updatedAt: 1,
    });

    await dao.deleteRoom('g1');
    expect(await dao.loadRoom('g1')).toBeNull();
    expect((await dao.getAnalyses(['a'])).size).toBe(0);

    await dao.deleteMessage('b');
    expect((await dao.getAnalyses(['b'])).size).toBe(0);
    expect(await dao.listSuggestions('g2')).toEqual([]);

    await dao.prune(100);
    expect((await dao.getAnalyses(['old'])).size).toBe(0);
    expect(await dao.loadMessageRefs('g2')).toEqual([]);

    await dao.wipeAll();
    expect(await dao.loadRoom('g2')).toBeNull();
  });

  // 판정 기록의 입력에는 대상 메시지와 직전 메시지 원문이 들어 있다 — 지운 메시지의 원문이 뒤 메시지 기록에 남지 않게.
  it('메시지를 지우면 그 방의 판정 기록을 모두 지운다 — 다른 방 · 다른 종류 기록은 남는다', async () => {
    await dao.putMessageRefs([
      { roomId: 'g1', messageId: 'a', seq: 1, ts: 10 },
      { roomId: 'g1', messageId: 'b', seq: 2, ts: 20 },
      { roomId: 'g2', messageId: 'c', seq: 1, ts: 30 },
    ]);
    const judge = (roomId: string, messageId: string, input: string) =>
      dao.appendLog({ kind: 'judge', roomId, data: { messageId, input }, createdAt: 1 });
    await judge('g1', 'a', '[target] m1 me: 내일 7시 병원 앞');
    await judge('g1', 'b', '[recent] m1 me: 내일 7시 병원 앞\n[target] m2 peer: 좋아');
    await judge('g2', 'c', '[target] m1 peer: 토요일 어때');
    await dao.appendLog({
      kind: 'reject',
      roomId: 'g1',
      data: { messageId: 'a', reason: 'evidence:l' },
      createdAt: 1,
    });

    await dao.deleteMessage('a');

    expect((await dao.listLogs('judge')).map((l) => l.roomId)).toEqual(['g2']);
    expect(await dao.listLogs('reject')).toHaveLength(1);
    expect((await dao.loadMessageRefs('g1')).map((r) => r.messageId)).toEqual(['b']);
  });

  it('번호 대응 · 판정 · 제안이 없는 메시지는 판정 기록을 건드리지 않는다', async () => {
    await dao.appendLog({ kind: 'judge', roomId: 'g1', data: { messageId: 'a' }, createdAt: 1 });
    await dao.deleteMessage('unknown');
    expect(await dao.listLogs('judge')).toHaveLength(1);
  });
});

describe('openAssistantDao', () => {
  const sqliteState = () =>
    (
      jest.requireMock('expo-sqlite') as {
        __state: {
          cipherVersion: string;
          failMaster: string | null;
          failOnce: boolean;
          deleted: string[];
        };
      }
    ).__state;
  afterEach(() => {
    sqliteState().cipherVersion = '4.5.0';
    sqliteState().failMaster = null;
    sqliteState().failOnce = false;
    sqliteState().deleted = [];
  });

  it('일시 오류(잠김)는 키 불일치가 아니다 — 파일을 지우지 않는다', async () => {
    sqliteState().failMaster = 'database is locked';
    expect(await openAssistantDao()).toBeInstanceOf(InMemoryAssistantDao);
    expect(sqliteState().deleted).toEqual([]);
  });

  (HAS_NODE_SQLITE ? it : it.skip)('키가 안 맞으면(재설치) 지우고 다시 연다', async () => {
    sqliteState().failMaster = 'file is not a database';
    sqliteState().failOnce = true;
    expect(await openAssistantDao()).toBeInstanceOf(SqliteAssistantDao);
    expect(sqliteState().deleted).toHaveLength(1);
  });

  (HAS_NODE_SQLITE ? it : it.skip)('SQLCipher 가 있으면 봉인 파일', async () => {
    expect(await openAssistantDao()).toBeInstanceOf(SqliteAssistantDao);
  });

  it('SQLCipher 가 없는 빌드면 평문 파일 대신 메모리', async () => {
    sqliteState().cipherVersion = '';
    expect(await openAssistantDao()).toBeInstanceOf(InMemoryAssistantDao);
  });
});
