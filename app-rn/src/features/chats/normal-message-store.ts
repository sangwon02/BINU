import type * as SQLite from 'expo-sqlite';

import { messageResponseSchema, type MessageResponse } from '@/api/schemas/messages';

import { getSecretDatabase, withSecretDbTransaction } from './secret-message-db';

/**
 * Local persistence for **일반 채팅** history — 서버가 SoT 인 메시지의 읽기 캐시.
 *
 * 비밀채팅 store 와 목적이 다르다: 비밀방은 서버 무저장이라 로컬이 유일한
 * 히스토리지만, 일반방은 서버 REST 가 정본이고 이 캐시는 재진입 즉시 표시와
 * 오프라인 열람용이다. 따라서 row 는 검증된 REST `MessageResponse` JSON 을
 * 통째로 담고(스키마 진화에 유연), 로드 시 per-item zod 재검증으로 깨진 row 를
 * 걸러낸다 (`parseMessageList` 와 같은 규율).
 *
 * 평문 body 가 포함되지만:
 *   • 저장 파일은 SQLCipher 로 암호화된 `binu-secret.db` (테이블만 별도)
 *   • fail-closed 게이트를 그대로 상속 — SQLCipher 비활성 빌드에선 in-memory 로
 *     떨어져 평문이 비암호 디스크에 절대 닿지 않는다
 *   • 사라지는 메시지(disappear_mode != "none")는 캐시 대상에서 제외
 *   • logout 시 `purgeSecretPersistence` 가 rows + DB 파일 + 키를 전량 소거
 *
 * 쓰기 경로별 시맨틱:
 *   • REST 히스토리 → `replaceRoom` — 방 스냅샷 통째 교체. 서버에서 사라진
 *     메시지가 캐시에 부활하지 않는 유일한 방법 (upsert-only 는 삭제를 못 본다).
 *   • REST send echo → `upsertMany` (REPLACE) — echo 가 항상 최신·최다 필드.
 *   • 라이브 WS → `insertIfAbsent` (IGNORE) — WS 프레임은 receipt/보호 플래그가
 *     없는 재구성이라, 이미 있는 REST 정본 row 를 절대 덮어쓰면 안 된다.
 */
export interface NormalMessageRow {
  room_id: string;
  message_id: string;
  /** 서버 created_at ISO — 로드 정렬 키. */
  ts: string | null;
  /** 검증된 `MessageResponse` 의 JSON 직렬화 전문. */
  payload_json: string;
}

export function messageToRow(roomId: string, message: MessageResponse): NormalMessageRow {
  return {
    room_id: roomId,
    message_id: message.message_id,
    ts: message.created_at ?? null,
    payload_json: JSON.stringify(message),
  };
}

/** Row → wire 재파싱. 깨진 JSON / 스키마 불일치 row 는 null (로드에서 drop). */
export function rowToMessage(row: NormalMessageRow): MessageResponse | null {
  try {
    const parsed = messageResponseSchema.safeParse(JSON.parse(row.payload_json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * 캐시 대상 필터 — 사라지는 메시지(disappear_mode != "none")는 만료 후 서버에서도
 * 지워지는 계약이므로 로컬 히스토리에 남기지 않는다.
 */
export function persistableNormalMessages(messages: MessageResponse[]): MessageResponse[] {
  return messages.filter((m) => (m.disappear_mode ?? 'none') === 'none');
}

export interface NormalMessageStore {
  /** REPLACE upsert — REST 정본(히스토리/echo)이 항상 이긴다 (수정/삭제 tombstone 반영). */
  upsertMany(roomId: string, messages: MessageResponse[]): Promise<void>;
  /** IGNORE insert — 이미 캐시된 row 는 보존 (필드가 빈약한 WS 재구성용). */
  insertIfAbsent(roomId: string, messages: MessageResponse[]): Promise<void>;
  /** 방 스냅샷 통째 교체 — 서버 히스토리가 정본. 빈 배열이면 방 캐시가 비워진다. */
  replaceRoom(roomId: string, messages: MessageResponse[]): Promise<void>;
  /** 방의 캐시된 메시지 로드 (오래된 것 먼저). 깨진 row 는 조용히 drop. */
  loadRoom(roomId: string): Promise<MessageResponse[]>;
  /** 방 단위 캐시 제거 — 방 나가기. */
  clearRoom(roomId: string): Promise<void>;
  /** 전체 캐시 제거 — logout (파일 삭제는 deleteSecretDatabase 몫). */
  clearAll(): Promise<void>;
}

/** In-memory fallback — SQLCipher 비활성 빌드 · 테스트에서 사용. */
export class InMemoryNormalMessageStore implements NormalMessageStore {
  private rows: NormalMessageRow[] = [];

  async upsertMany(roomId: string, messages: MessageResponse[]): Promise<void> {
    for (const message of messages) {
      const row = messageToRow(roomId, message);
      const at = this.rows.findIndex(
        (r) => r.room_id === roomId && r.message_id === row.message_id,
      );
      if (at >= 0) this.rows[at] = row;
      else this.rows.push(row);
    }
  }

  async insertIfAbsent(roomId: string, messages: MessageResponse[]): Promise<void> {
    for (const message of messages) {
      const exists = this.rows.some(
        (r) => r.room_id === roomId && r.message_id === message.message_id,
      );
      if (!exists) this.rows.push(messageToRow(roomId, message));
    }
  }

  async replaceRoom(roomId: string, messages: MessageResponse[]): Promise<void> {
    this.rows = this.rows.filter((r) => r.room_id !== roomId);
    for (const message of messages) this.rows.push(messageToRow(roomId, message));
  }

  async loadRoom(roomId: string): Promise<MessageResponse[]> {
    return this.rows
      .filter((r) => r.room_id === roomId)
      .map(rowToMessage)
      .filter((m): m is MessageResponse => m !== null);
  }

  async clearRoom(roomId: string): Promise<void> {
    this.rows = this.rows.filter((r) => r.room_id !== roomId);
  }

  async clearAll(): Promise<void> {
    this.rows = [];
  }
}

/**
 * SQLCipher-backed 저장소. `getSecretDatabase()` 의 공유 handle 사용 (비밀 store
 * 들과 파일 공유, `normal_messages` 테이블만 별도). open 실패 시 factory 가
 * in-memory 로 fail-close 한다. 벌크 쓰기는 트랜잭션으로 묶어 auto-commit N번
 * (row 당 journal 커밋)을 1번으로 줄인다.
 */
export class SqliteNormalMessageStore implements NormalMessageStore {
  ensureReady(): Promise<SQLite.SQLiteDatabase> {
    return getSecretDatabase();
  }

  private db(): Promise<SQLite.SQLiteDatabase> {
    return getSecretDatabase();
  }

  private async writeMany(
    executor: Pick<SQLite.SQLiteDatabase, 'runAsync'>,
    verb: 'REPLACE' | 'IGNORE',
    roomId: string,
    messages: MessageResponse[],
  ): Promise<void> {
    for (const message of messages) {
      const row = messageToRow(roomId, message);
      await executor.runAsync(
        `INSERT OR ${verb} INTO normal_messages (room_id, message_id, ts, payload_json)
          VALUES (?, ?, ?, ?);`,
        [row.room_id, row.message_id, row.ts, row.payload_json],
      );
    }
  }

  async upsertMany(roomId: string, messages: MessageResponse[]): Promise<void> {
    if (messages.length === 0) return;
    // REPLACE (not IGNORE): 히스토리 refetch/echo 가 수정(edited_at)·삭제(deleted_at)
    // tombstone 을 같은 message_id 로 실어오므로 최신 payload 가 이겨야 한다.
    // ⚠️ exclusive 트랜잭션은 쓰지 않는다 — 키 없는 새 커넥션이라 SQLCipher 파일에서
    // 통째로 실패한다(`withSecretDbTransaction` 주석). 직렬화는 그 헬퍼가 맡는다.
    await withSecretDbTransaction((txn) => this.writeMany(txn, 'REPLACE', roomId, messages));
  }

  async insertIfAbsent(roomId: string, messages: MessageResponse[]): Promise<void> {
    if (messages.length === 0) return;
    await withSecretDbTransaction((txn) => this.writeMany(txn, 'IGNORE', roomId, messages));
  }

  async replaceRoom(roomId: string, messages: MessageResponse[]): Promise<void> {
    // 스냅샷 교체는 원자적으로 — 중간 crash 로 반쯤 지워진 방이 남지 않게 한다.
    await withSecretDbTransaction(async (txn) => {
      await txn.runAsync(`DELETE FROM normal_messages WHERE room_id = ?;`, [roomId]);
      await this.writeMany(txn, 'REPLACE', roomId, messages);
    });
  }

  async loadRoom(roomId: string): Promise<MessageResponse[]> {
    const database = await this.db();
    // ts NULL 뒤로 밀기 — secret store 들과 동일한 CASE 정렬 (하위 호환).
    const rows = await database.getAllAsync<NormalMessageRow>(
      `SELECT room_id, message_id, ts, payload_json
        FROM normal_messages WHERE room_id = ?
        ORDER BY CASE WHEN ts IS NULL THEN 1 ELSE 0 END, ts ASC, message_id ASC;`,
      [roomId],
    );
    return rows.map(rowToMessage).filter((m): m is MessageResponse => m !== null);
  }

  async clearRoom(roomId: string): Promise<void> {
    const database = await this.db();
    await database.runAsync(`DELETE FROM normal_messages WHERE room_id = ?;`, [roomId]);
  }

  async clearAll(): Promise<void> {
    const database = await this.db();
    await database.runAsync(`DELETE FROM normal_messages;`);
  }
}

export type NormalStoreFactory = () => Promise<NormalMessageStore | null>;

/**
 * Fail-closed 선택기 — SQLCipher 가 살아있으면 그것으로, 아니면 in-memory.
 * 평문 캐시가 비암호 디스크 파일에 떨어지는 일은 없다.
 */
export class FailClosedNormalMessageStore implements NormalMessageStore {
  private resolved: Promise<NormalMessageStore> | null = null;

  constructor(
    private readonly tryEncrypted: NormalStoreFactory,
    private readonly fallback: NormalMessageStore = new InMemoryNormalMessageStore(),
  ) {}

  private resolve(): Promise<NormalMessageStore> {
    if (this.resolved === null) {
      this.resolved = this.tryEncrypted()
        .then((store) => store ?? this.fallback)
        .catch(() => this.fallback);
    }
    return this.resolved;
  }

  async upsertMany(roomId: string, messages: MessageResponse[]): Promise<void> {
    return (await this.resolve()).upsertMany(roomId, messages);
  }

  async insertIfAbsent(roomId: string, messages: MessageResponse[]): Promise<void> {
    return (await this.resolve()).insertIfAbsent(roomId, messages);
  }

  async replaceRoom(roomId: string, messages: MessageResponse[]): Promise<void> {
    return (await this.resolve()).replaceRoom(roomId, messages);
  }

  async loadRoom(roomId: string): Promise<MessageResponse[]> {
    return (await this.resolve()).loadRoom(roomId);
  }

  async clearRoom(roomId: string): Promise<void> {
    return (await this.resolve()).clearRoom(roomId);
  }

  async clearAll(): Promise<void> {
    return (await this.resolve()).clearAll();
  }
}

/** SQLCipher active 일 때만 실제 저장소, 아니면 null (fail-close 진입점). */
export async function sqliteNormalStoreIfEncrypted(): Promise<NormalMessageStore | null> {
  const store = new SqliteNormalMessageStore();
  try {
    await store.ensureReady();
    return store;
  } catch {
    return null;
  }
}

/** 앱 전역 싱글턴 — secret store 들과 동일 패턴. */
export const normalMessageStore: NormalMessageStore = new FailClosedNormalMessageStore(
  sqliteNormalStoreIfEncrypted,
);

/**
 * Fire-and-forget persist — 캐시 쓰기는 UI 흐름(전송/수신/refetch)을 절대 깨지
 * 않는다. 사라지는 메시지는 여기서 걸러진다. `mode`:
 *   • "upsert" (기본) — REST 정본(send echo). 기존 row 를 최신으로 교체.
 *   • "insert" — WS 재구성 프레임. 이미 캐시된 REST row 를 덮어쓰지 않는다.
 */
export function persistNormalMessages(
  roomId: string,
  messages: MessageResponse[],
  mode: 'upsert' | 'insert' = 'upsert',
): void {
  const rows = persistableNormalMessages(messages);
  if (rows.length === 0) return;
  const write =
    mode === 'insert'
      ? normalMessageStore.insertIfAbsent(roomId, rows)
      : normalMessageStore.upsertMany(roomId, rows);
  void write.catch(() => {});
}

/**
 * REST 히스토리 스냅샷의 fire-and-forget write-through — 방 캐시를 서버 응답으로
 * 통째로 교체한다(삭제된 메시지가 캐시에 부활하지 않는 유일한 시맨틱). 빈
 * 히스토리도 그대로 반영해 방 캐시를 비운다.
 */
export function persistNormalHistorySnapshot(roomId: string, messages: MessageResponse[]): void {
  void normalMessageStore.replaceRoom(roomId, persistableNormalMessages(messages)).catch(() => {});
}
