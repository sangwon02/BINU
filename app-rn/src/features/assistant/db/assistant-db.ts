import * as SQLite from 'expo-sqlite';

import { toBase64 } from '@/crypto/encoding';
import { getAssistantDbKey } from '@/crypto/normal/keys/passphrase';

import type { RoomMemoryJSON } from '../memory/room-memory';
import type { EpisodeStateJSON } from '../session/episode-session';
import type { SuggestionStatus } from '../suggestion';

/**
 * 라임이 저장소 — 방별 기억 · 판정 결과 · 제안 · 기록. 기기 안에만 두고 서버로 보내지 않는다. 예외는 하나, 사용자가
 * 직접 보내기로 한 제보다 — 제안 값(제안이 있을 때)과 판정이 대화와 함께 나간다(`report/report-api.ts`).
 *
 * 메시지 DB 와 같은 master 에서 HKDF info 만 달리 뽑은 키로 SQLCipher 봉인한 별도 파일이다
 * (`binu-assistant.db`). SQLCipher 가 없는 빌드면 열지 않고 메모리 구현으로 돈다(평문 디스크 금지 —
 * `message-reactions-db.ts` 와 같은 규율).
 *
 * 테이블:
 *   rooms         방마다 기억(JSON) · 다음 메시지 번호 · 워터마크(여기까지 순서대로 분석했다)
 *   room_messages 앱 메시지 id ↔ 방 안 번호(`m<번호>`) · 전송 시각 — 슬롯 풀이 기준 시각과 삭제 연동
 *   analyses      메시지 id 당 판정 한 번 — 다시 열 때 다시 돌리지 않는다
 *   suggestions   라임이 제안(대기 · 보임 · 닫음 · 저장됨) — 방 설정 ‘라임이가 찾은 약속’
 *   logs          app1 출력 · 실행기 폐기 · 판정 기록(개발자 화면). 종류마다 개수 상한
 */

export const ASSISTANT_DB_NAME = 'binu-assistant.db';

export interface RoomRecord {
  roomId: string;
  memory: RoomMemoryJSON;
  /**
   * 약속 에피소드 형식의 상태(열린 에피소드의 줄 번호 · 방 안 번호, 원문 없음). 고정 창 모델이면 없다. SQLCipher 에는
   * 기억 JSON 안에 같이 둔다 — 표를 바꾸지 않게.
   */
  episode?: EpisodeStateJSON | null;
  /** 다음 메시지에 줄 방 안 번호. */
  nextSeq: number;
  /** 여기(전송 시각)까지 순서대로 반영했다 — 이보다 오래된 메시지는 다시 반영하지 않는다. */
  watermarkTs: number | null;
  updatedAt: number;
}

export interface MessageRef {
  roomId: string;
  messageId: string;
  seq: number;
  ts: number | null;
}

export interface AnalysisRecord {
  messageId: string;
  roomId: string;
  engineId: string;
  contractVersion: string;
  route: string | null;
  /** 판정 · 폐기 사유 · 이동 연계 출력 · 원문 출력 — 화면이 그대로 다시 쓴다. */
  result: unknown;
  createdAt: number;
}

export type { SuggestionStatus } from '../suggestion';

export interface SuggestionRecord {
  id: string;
  roomId: string;
  messageId: string;
  kind: string;
  status: SuggestionStatus;
  payload: unknown;
  createdAt: number;
  updatedAt: number;
}

export type LogKind = 'app1' | 'reject' | 'judge';

export interface LogRecord {
  kind: LogKind;
  roomId: string;
  data: unknown;
  createdAt: number;
}

/** 일반 기기의 기록 상한(설계 v1.8 3절 — app1 기록은 최근 50건). */
export const LOG_LIMIT: Record<LogKind, number> = { app1: 50, reject: 200, judge: 200 };

export interface AssistantDao {
  open(): Promise<void>;
  close(): Promise<void>;
  wipeAll(): Promise<void>;
  loadRoom(roomId: string): Promise<RoomRecord | null>;
  saveRoom(record: RoomRecord): Promise<void>;
  /** 방 안 번호 순. */
  loadMessageRefs(roomId: string): Promise<MessageRef[]>;
  putMessageRefs(refs: MessageRef[]): Promise<void>;
  /**
   * 메시지 하나를 반영한 결과를 한 번에 — 번호 대응과 방 기록(기억 · 다음 번호 · 워터마크)이 같이 남거나 같이
   * 안 남는다. 중간에 앱이 죽어도 같은 번호를 두 번 쓰지 않는다.
   */
  commitMessage(room: RoomRecord, refs: MessageRef[]): Promise<void>;
  getAnalyses(messageIds: string[]): Promise<Map<string, AnalysisRecord>>;
  putAnalysis(record: AnalysisRecord): Promise<void>;
  /** 방을 주면 그 방만. 최근 것부터. */
  listSuggestions(roomId?: string): Promise<SuggestionRecord[]>;
  putSuggestion(record: SuggestionRecord): Promise<void>;
  appendLog(record: LogRecord): Promise<void>;
  /** 최근 것부터. */
  listLogs(kind: LogKind, limit?: number): Promise<LogRecord[]>;
  /** 방 삭제 · 나가기 — 그 방의 모든 것. */
  deleteRoom(roomId: string): Promise<void>;
  /**
   * 메시지 삭제 — 판정 · 번호 대응 · 그 메시지의 제안, 그리고 그 방의 판정 기록 전부(입력에 직전 메시지 원문이 들어
   * 가므로 뒤 메시지의 기록에도 이 원문이 있다). (기억 항목은 서비스가 `RoomMemory.forget` 으로.)
   */
  deleteMessage(messageId: string): Promise<void>;
  /** 이 시각보다 오래된 판정 · 번호 대응을 지운다(7일 지난 메시지는 다시 분석하지 않는다). */
  prune(before: number): Promise<void>;
}

// ─── 메모리 구현 — 테스트 · SQLCipher 가 없는 빌드 ─────────────────────────────

export class InMemoryAssistantDao implements AssistantDao {
  private rooms = new Map<string, RoomRecord>();
  private refs = new Map<string, MessageRef>();
  private analyses = new Map<string, AnalysisRecord>();
  private suggestions = new Map<string, SuggestionRecord>();
  private logs: LogRecord[] = [];

  async open(): Promise<void> {}
  async close(): Promise<void> {}

  async wipeAll(): Promise<void> {
    this.rooms.clear();
    this.refs.clear();
    this.analyses.clear();
    this.suggestions.clear();
    this.logs = [];
  }

  async loadRoom(roomId: string): Promise<RoomRecord | null> {
    const r = this.rooms.get(roomId);
    return r ? clone(r) : null;
  }

  async saveRoom(record: RoomRecord): Promise<void> {
    this.rooms.set(record.roomId, clone(record));
  }

  async loadMessageRefs(roomId: string): Promise<MessageRef[]> {
    return [...this.refs.values()].filter((r) => r.roomId === roomId).sort((a, b) => a.seq - b.seq);
  }

  async putMessageRefs(refs: MessageRef[]): Promise<void> {
    for (const r of refs) this.refs.set(r.messageId, { ...r });
  }

  async commitMessage(room: RoomRecord, refs: MessageRef[]): Promise<void> {
    for (const r of refs) this.refs.set(r.messageId, { ...r });
    this.rooms.set(room.roomId, clone(room));
  }

  async getAnalyses(messageIds: string[]): Promise<Map<string, AnalysisRecord>> {
    const out = new Map<string, AnalysisRecord>();
    for (const id of messageIds) {
      const a = this.analyses.get(id);
      if (a) out.set(id, clone(a));
    }
    return out;
  }

  async putAnalysis(record: AnalysisRecord): Promise<void> {
    this.analyses.set(record.messageId, clone(record));
  }

  async listSuggestions(roomId?: string): Promise<SuggestionRecord[]> {
    return [...this.suggestions.values()]
      .filter((s) => roomId === undefined || s.roomId === roomId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(clone);
  }

  async putSuggestion(record: SuggestionRecord): Promise<void> {
    this.suggestions.set(record.id, clone(record));
  }

  async appendLog(record: LogRecord): Promise<void> {
    this.logs.push(clone(record));
    const ofKind = this.logs.filter((l) => l.kind === record.kind);
    const excess = ofKind.length - LOG_LIMIT[record.kind];
    if (excess > 0) {
      const drop = new Set(ofKind.slice(0, excess));
      this.logs = this.logs.filter((l) => !drop.has(l));
    }
  }

  async listLogs(kind: LogKind, limit = LOG_LIMIT[kind]): Promise<LogRecord[]> {
    return this.logs
      .filter((l) => l.kind === kind)
      .reverse()
      .slice(0, limit)
      .map(clone);
  }

  async deleteRoom(roomId: string): Promise<void> {
    this.rooms.delete(roomId);
    for (const [k, r] of this.refs) if (r.roomId === roomId) this.refs.delete(k);
    for (const [k, a] of this.analyses) if (a.roomId === roomId) this.analyses.delete(k);
    for (const [k, s] of this.suggestions) if (s.roomId === roomId) this.suggestions.delete(k);
    this.logs = this.logs.filter((l) => l.roomId !== roomId);
  }

  async deleteMessage(messageId: string): Promise<void> {
    const rooms = new Set<string>();
    const ref = this.refs.get(messageId);
    if (ref) rooms.add(ref.roomId);
    const analysis = this.analyses.get(messageId);
    if (analysis) rooms.add(analysis.roomId);
    for (const s of this.suggestions.values()) if (s.messageId === messageId) rooms.add(s.roomId);
    this.logs = this.logs.filter((l) => !(l.kind === 'judge' && rooms.has(l.roomId)));
    this.refs.delete(messageId);
    this.analyses.delete(messageId);
    for (const [k, s] of this.suggestions)
      if (s.messageId === messageId) this.suggestions.delete(k);
  }

  async prune(before: number): Promise<void> {
    for (const [k, a] of this.analyses) if (a.createdAt < before) this.analyses.delete(k);
    for (const [k, r] of this.refs) if (r.ts !== null && r.ts < before) this.refs.delete(k);
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// ─── SQLCipher 구현 ─────────────────────────────────────────────────────────

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS rooms (
    room_id TEXT PRIMARY KEY,
    memory_json TEXT NOT NULL,
    next_seq INTEGER NOT NULL,
    watermark_ts INTEGER,
    updated_at INTEGER NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS room_messages (
    message_id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    ts INTEGER
  );`,
  `CREATE INDEX IF NOT EXISTS idx_room_messages_room ON room_messages(room_id, seq);`,
  `CREATE TABLE IF NOT EXISTS analyses (
    message_id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    engine_id TEXT NOT NULL,
    contract_version TEXT NOT NULL,
    route TEXT,
    result_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_analyses_room ON analyses(room_id);`,
  `CREATE TABLE IF NOT EXISTS suggestions (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_suggestions_room ON suggestions(room_id, created_at);`,
  `CREATE TABLE IF NOT EXISTS logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    room_id TEXT NOT NULL,
    data_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_logs_kind ON logs(kind, id);`,
];

interface RoomRow {
  room_id: string;
  memory_json: string;
  next_seq: number;
  watermark_ts: number | null;
  updated_at: number;
}
interface RefRow {
  message_id: string;
  room_id: string;
  seq: number;
  ts: number | null;
}
interface AnalysisRow {
  message_id: string;
  room_id: string;
  engine_id: string;
  contract_version: string;
  route: string | null;
  result_json: string;
  created_at: number;
}
interface SuggestionRow {
  id: string;
  room_id: string;
  message_id: string;
  kind: string;
  status: string;
  payload_json: string;
  created_at: number;
  updated_at: number;
}
interface LogRow {
  kind: string;
  room_id: string;
  data_json: string;
  created_at: number;
}

function upsertRoom(db: SQLite.SQLiteDatabase, r: RoomRecord) {
  return db.runAsync(
    `INSERT INTO rooms (room_id, memory_json, next_seq, watermark_ts, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(room_id) DO UPDATE SET memory_json = excluded.memory_json, next_seq = excluded.next_seq,
       watermark_ts = excluded.watermark_ts, updated_at = excluded.updated_at;`,
    [
      r.roomId,
      JSON.stringify(r.episode ? { ...r.memory, episode: r.episode } : r.memory),
      r.nextSeq,
      r.watermarkTs,
      r.updatedAt,
    ],
  );
}

function upsertRef(db: SQLite.SQLiteDatabase, r: MessageRef) {
  return db.runAsync(
    `INSERT INTO room_messages (message_id, room_id, seq, ts) VALUES (?, ?, ?, ?)
     ON CONFLICT(message_id) DO UPDATE SET room_id = excluded.room_id, seq = excluded.seq, ts = excluded.ts;`,
    [r.messageId, r.roomId, r.seq, r.ts],
  );
}

export class SqliteAssistantDao implements AssistantDao {
  private db: SQLite.SQLiteDatabase | null = null;
  private readonly encryptionKey: Uint8Array | null;
  /**
   * 연결 하나를 같이 쓰므로 모든 문장을 한 줄로 세운다 — 한 트랜잭션이 열려 있는 사이 다른 작업의 문장이 끼어들면
   * 그 트랜잭션에 섞이고, 롤백이 남의 쓰기까지 지운다.
   */
  private queue: Promise<unknown> = Promise.resolve();

  private exclusive<T>(work: (db: SQLite.SQLiteDatabase) => Promise<T>): Promise<T> {
    const next = this.queue.then(() => work(this.database));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private transaction(work: (db: SQLite.SQLiteDatabase) => Promise<void>): Promise<void> {
    return this.exclusive((db) => db.withTransactionAsync(() => work(db)));
  }

  constructor(
    private readonly dbName: string = ASSISTANT_DB_NAME,
    encryptionKey?: Uint8Array,
  ) {
    this.encryptionKey = encryptionKey ? new Uint8Array(encryptionKey) : null;
  }

  async open(): Promise<void> {
    if (this.db !== null) return;
    const ownKey = this.encryptionKey === null;
    const key = this.encryptionKey ?? (await getAssistantDbKey());
    const database = await SQLite.openDatabaseAsync(this.dbName);
    try {
      if (key.length === 0) throw new Error('AssistantDao: empty encryption key');
      await database.execAsync(`PRAGMA key = '${toBase64(key)}';`);
      const cipher = await database.getFirstAsync<{ cipher_version: string | null }>(
        'PRAGMA cipher_version;',
      );
      if (!cipher || !cipher.cipher_version) {
        throw new Error('AssistantDao: SQLCipher inactive — refusing to persist to plaintext DB');
      }
      // 키가 틀리면 여기서 ‘file is not a database’ 가 난다 — 원래 오류를 그대로 올려야 잠김(locked) 같은
      // 일시 오류를 키 불일치로 오해해 파일을 지우지 않는다.
      await database.getAllAsync('SELECT name FROM sqlite_master WHERE type = ?', ['table']);
      for (const sql of SCHEMA) await database.execAsync(sql);
      this.db = database;
    } catch (error) {
      try {
        await database.closeAsync();
      } catch {
        // best-effort — 닫기는 여기서 한 번만(같은 파일 연결을 공유하는 expo-sqlite 참조 카운트).
      }
      throw error;
    } finally {
      if (ownKey) key.fill(0);
    }
  }

  async close(): Promise<void> {
    this.encryptionKey?.fill(0);
    await this.queue;
    if (this.db === null) return;
    try {
      await this.db.closeAsync();
    } finally {
      this.db = null;
    }
  }

  private get database(): SQLite.SQLiteDatabase {
    if (this.db === null) throw new Error('AssistantDao: not opened — call open() first');
    return this.db;
  }

  async wipeAll(): Promise<void> {
    await this.exclusive((db) =>
      db.execAsync(
        'DELETE FROM rooms; DELETE FROM room_messages; DELETE FROM analyses; DELETE FROM suggestions; DELETE FROM logs;',
      ),
    );
  }

  async loadRoom(roomId: string): Promise<RoomRecord | null> {
    const row = await this.exclusive((db) =>
      db.getFirstAsync<RoomRow>('SELECT * FROM rooms WHERE room_id = ?;', [roomId]),
    );
    if (!row) return null;
    const { episode, ...memory } = JSON.parse(row.memory_json) as RoomMemoryJSON & {
      episode?: EpisodeStateJSON | null;
    };
    return {
      roomId: row.room_id,
      memory,
      ...(episode && { episode }),
      nextSeq: row.next_seq,
      watermarkTs: row.watermark_ts,
      updatedAt: row.updated_at,
    };
  }

  async saveRoom(r: RoomRecord): Promise<void> {
    await this.exclusive((db) => upsertRoom(db, r));
  }

  async loadMessageRefs(roomId: string): Promise<MessageRef[]> {
    const rows = await this.exclusive((db) =>
      db.getAllAsync<RefRow>('SELECT * FROM room_messages WHERE room_id = ? ORDER BY seq;', [
        roomId,
      ]),
    );
    return rows.map((r) => ({ roomId: r.room_id, messageId: r.message_id, seq: r.seq, ts: r.ts }));
  }

  async putMessageRefs(refs: MessageRef[]): Promise<void> {
    if (refs.length === 0) return;
    await this.transaction(async (db) => {
      for (const r of refs) await upsertRef(db, r);
    });
  }

  async commitMessage(room: RoomRecord, refs: MessageRef[]): Promise<void> {
    await this.transaction(async (db) => {
      for (const r of refs) await upsertRef(db, r);
      await upsertRoom(db, room);
    });
  }

  async getAnalyses(messageIds: string[]): Promise<Map<string, AnalysisRecord>> {
    const out = new Map<string, AnalysisRecord>();
    // SQLite 변수 상한(999)을 넘지 않게 나눠 묻는다.
    for (let i = 0; i < messageIds.length; i += 500) {
      const chunk = messageIds.slice(i, i + 500);
      const rows = await this.exclusive((db) =>
        db.getAllAsync<AnalysisRow>(
          `SELECT * FROM analyses WHERE message_id IN (${chunk.map(() => '?').join(',')});`,
          chunk,
        ),
      );
      for (const r of rows) {
        out.set(r.message_id, {
          messageId: r.message_id,
          roomId: r.room_id,
          engineId: r.engine_id,
          contractVersion: r.contract_version,
          route: r.route,
          result: JSON.parse(r.result_json) as unknown,
          createdAt: r.created_at,
        });
      }
    }
    return out;
  }

  async putAnalysis(a: AnalysisRecord): Promise<void> {
    await this.exclusive((db) =>
      db.runAsync(
        `INSERT OR REPLACE INTO analyses
           (message_id, room_id, engine_id, contract_version, route, result_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?);`,
        [
          a.messageId,
          a.roomId,
          a.engineId,
          a.contractVersion,
          a.route,
          JSON.stringify(a.result),
          a.createdAt,
        ],
      ),
    );
  }

  async listSuggestions(roomId?: string): Promise<SuggestionRecord[]> {
    const rows = await this.exclusive((db) =>
      roomId === undefined
        ? db.getAllAsync<SuggestionRow>('SELECT * FROM suggestions ORDER BY created_at DESC;')
        : db.getAllAsync<SuggestionRow>(
            'SELECT * FROM suggestions WHERE room_id = ? ORDER BY created_at DESC;',
            [roomId],
          ),
    );
    return rows.map((r) => ({
      id: r.id,
      roomId: r.room_id,
      messageId: r.message_id,
      kind: r.kind,
      status: r.status as SuggestionStatus,
      payload: JSON.parse(r.payload_json) as unknown,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  async putSuggestion(s: SuggestionRecord): Promise<void> {
    await this.exclusive((db) =>
      db.runAsync(
        `INSERT OR REPLACE INTO suggestions
           (id, room_id, message_id, kind, status, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          s.id,
          s.roomId,
          s.messageId,
          s.kind,
          s.status,
          JSON.stringify(s.payload),
          s.createdAt,
          s.updatedAt,
        ],
      ),
    );
  }

  async appendLog(l: LogRecord): Promise<void> {
    await this.transaction(async (db) => {
      await db.runAsync(
        'INSERT INTO logs (kind, room_id, data_json, created_at) VALUES (?, ?, ?, ?);',
        [l.kind, l.roomId, JSON.stringify(l.data), l.createdAt],
      );
      await db.runAsync(
        `DELETE FROM logs WHERE kind = ? AND id NOT IN
           (SELECT id FROM logs WHERE kind = ? ORDER BY id DESC LIMIT ?);`,
        [l.kind, l.kind, LOG_LIMIT[l.kind]],
      );
    });
  }

  async listLogs(kind: LogKind, limit = LOG_LIMIT[kind]): Promise<LogRecord[]> {
    const rows = await this.exclusive((db) =>
      db.getAllAsync<LogRow>(
        'SELECT kind, room_id, data_json, created_at FROM logs WHERE kind = ? ORDER BY id DESC LIMIT ?;',
        [kind, limit],
      ),
    );
    return rows.map((r) => ({
      kind: r.kind as LogKind,
      roomId: r.room_id,
      data: JSON.parse(r.data_json) as unknown,
      createdAt: r.created_at,
    }));
  }

  async deleteRoom(roomId: string): Promise<void> {
    await this.transaction(async (db) => {
      for (const table of ['rooms', 'room_messages', 'analyses', 'suggestions', 'logs']) {
        await db.runAsync(`DELETE FROM ${table} WHERE room_id = ?;`, [roomId]);
      }
    });
  }

  async deleteMessage(messageId: string): Promise<void> {
    await this.transaction(async (db) => {
      // 판정 기록은 메시지 id 가 아니라 방으로 지운다 — 뒤 메시지 기록의 직전 메시지 칸에도 이 원문이 있다.
      const rooms = await db.getAllAsync<{ room_id: string }>(
        `SELECT room_id FROM room_messages WHERE message_id = ?
         UNION SELECT room_id FROM analyses WHERE message_id = ?
         UNION SELECT room_id FROM suggestions WHERE message_id = ?;`,
        [messageId, messageId, messageId],
      );
      for (const r of rooms) {
        await db.runAsync(`DELETE FROM logs WHERE kind = 'judge' AND room_id = ?;`, [r.room_id]);
      }
      for (const table of ['room_messages', 'analyses', 'suggestions']) {
        await db.runAsync(`DELETE FROM ${table} WHERE message_id = ?;`, [messageId]);
      }
    });
  }

  async prune(before: number): Promise<void> {
    await this.transaction(async (db) => {
      await db.runAsync('DELETE FROM analyses WHERE created_at < ?;', [before]);
      await db.runAsync('DELETE FROM room_messages WHERE ts IS NOT NULL AND ts < ?;', [before]);
    });
  }
}

function isKeyMismatch(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /file is not a database|not a database|SQLITE_NOTADB|hmac check failed|error decrypting/i.test(
    msg,
  );
}

/**
 * 연다 — SQLCipher 를 쓸 수 있으면 봉인 파일, 키가 안 맞으면(재설치 등) 파일을 지우고 한 번 더, 그래도 안 되면
 * 메모리 구현(앱을 끄면 사라진다).
 */
export async function openAssistantDao(): Promise<AssistantDao> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const dao = new SqliteAssistantDao();
    try {
      await dao.open();
      return dao;
    } catch (err) {
      if (attempt > 0 || !isKeyMismatch(err)) break;
      await SQLite.deleteDatabaseAsync(ASSISTANT_DB_NAME).catch(() => undefined);
    }
  }
  const memory = new InMemoryAssistantDao();
  await memory.open();
  return memory;
}

/** 로그아웃 · 계정 전환 — 파일째 지운다. */
export async function deleteAssistantDatabase(): Promise<void> {
  await SQLite.deleteDatabaseAsync(ASSISTANT_DB_NAME).catch(() => undefined);
}
