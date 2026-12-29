/**
 * 메시지 리액션 (공감 · 하트/체크) · 4 스레드 공용 SQLCipher DAO.
 *
 * 스코프: 4개 message DB 스키마를 · 각각 확장하는 대신 · 공용 store 하나로 · 4
 * 스레드가 공유. 리액션은 body 봉인 밖 메타이지만 · secret 채팅 UX 상 "누가 어떤
 * 이모지" 자체도 로컬 파일에서는 보호할 가치 · SQLCipher (별도 도메인 키) 로 봉인.
 *
 * 스키마 (단일 테이블):
 *   message_reactions (
 *     message_id TEXT PRIMARY KEY,
 *     conversation_id TEXT NOT NULL,   -- room-scoped 삭제/정리용
 *     reactions_json TEXT NOT NULL,    -- {"user_a":"heart","user_b":"check"}
 *     updated_at INTEGER NOT NULL
 *   )
 *
 * 서버는 이 테이블을 · 저장하지 않는다. 각 클라가 · 자기 로컬 · 서버는 signal
 * (`type: 'reaction'`) · 순수 relay. 앱 재시작 시 · 자기 리액션은 로컬에서 · 상대
 * 리액션은 · 상대가 signal 로 재전송하지 않는 이상 · 유지 (내가 last-seen 로 알던
 * 상태 그대로). 새 리액션 · 도착하면 · 그때 update.
 */

import * as SQLite from 'expo-sqlite';

import { toBase64 } from '@/crypto/encoding';
import { getMessageReactionsDbKey } from '@/crypto/normal/keys/passphrase';

import {
  applyReaction,
  emptyReactionMap,
  reactionsFromJson,
  reactionsToJson,
  type ReactionEmoji,
  type ReactionMap,
} from './reactions';

export const MESSAGE_REACTIONS_DB_NAME = 'binu-message-reactions.db';

export interface MessageReactionsDao {
  open(): Promise<void>;
  close(): Promise<void>;
  /** 전체 로드 · 부팅 시 · 스토어 hydrate 용. Map<messageId, ReactionMap>. */
  loadAll(): Promise<Map<string, ReactionMap>>;
  /**
   * 한 유저의 리액션을 · 반영. emoji=null 이면 취소 (해당 유저 항목 제거).
   * 최종 map 을 · 리턴 (스토어가 in-memory 미러 갱신용).
   */
  setReaction(
    conversationId: string,
    messageId: string,
    reactor: string,
    emoji: ReactionEmoji | null,
  ): Promise<ReactionMap>;
  /** 특정 방의 리액션 전부 · 삭제 (방 폭파 · 방 나가기). */
  deleteConversation(conversationId: string): Promise<void>;
  /** 특정 메시지의 리액션 · 삭제 (메시지 삭제와 동조). */
  deleteMessage(messageId: string): Promise<void>;
  wipeAll(): Promise<void>;
}

const CREATE_REACTIONS = `CREATE TABLE IF NOT EXISTS message_reactions (
  message_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  reactions_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);`;

const CREATE_REACTIONS_CONV_INDEX = `CREATE INDEX IF NOT EXISTS idx_message_reactions_conv
  ON message_reactions(conversation_id);`;

interface ReactionRow {
  message_id: string;
  conversation_id: string;
  reactions_json: string;
  updated_at: number;
}

function pragmaKeyLiteral(encryptionKey: Uint8Array): string {
  if (encryptionKey.length === 0) {
    throw new Error('MessageReactionsDao: empty encryption key');
  }
  return `'${toBase64(encryptionKey)}'`;
}

export class SqliteMessageReactionsDao implements MessageReactionsDao {
  private db: SQLite.SQLiteDatabase | null = null;
  private readonly encryptionKey: Uint8Array | null;
  private readonly ownKey: boolean;

  constructor(params?: { dbName?: string; encryptionKey?: Uint8Array }) {
    this.dbName = params?.dbName ?? MESSAGE_REACTIONS_DB_NAME;
    if (params?.encryptionKey !== undefined) {
      this.encryptionKey = new Uint8Array(params.encryptionKey);
      this.ownKey = false;
    } else {
      this.encryptionKey = null;
      this.ownKey = true;
    }
  }

  private readonly dbName: string;

  async open(): Promise<void> {
    if (this.db !== null) return;
    const key = this.encryptionKey ?? (await getMessageReactionsDbKey());
    const database = await SQLite.openDatabaseAsync(this.dbName);
    try {
      await database.execAsync(`PRAGMA key = ${pragmaKeyLiteral(key)};`);
      const cipher = await database.getFirstAsync<{ cipher_version: string | null }>(
        'PRAGMA cipher_version;',
      );
      if (!cipher || !cipher.cipher_version) {
        throw new Error(
          'MessageReactionsDao: SQLCipher inactive — refusing to persist to plaintext DB',
        );
      }
      try {
        await database.getAllAsync('SELECT name FROM sqlite_master WHERE type = ?', ['table']);
      } catch (error) {
        throw new Error(
          `MessageReactionsDao: key verification failed — ${(error as Error).message}`,
        );
      }
      await database.execAsync(CREATE_REACTIONS);
      await database.execAsync(CREATE_REACTIONS_CONV_INDEX);
      this.db = database;
    } catch (error) {
      // 닫기는 **여기서 한 번만.** expo-sqlite 는 같은 파일을 두 번 열면 네이티브 연결
      // 하나를 참조 카운트로 공유한다. 예전엔 위 검사 실패 지점에서도 닫고 여기서 또
      // 닫아 카운트가 두 번 줄었고, 같은 파일을 먼저 열어 둔 다른 인스턴스의 연결까지
      // 닫혀 그 인스턴스로 쓰는 순간 터졌다(일반채팅 전송 실패 · 2026-09-28).
      try {
        await database.closeAsync();
      } catch {
        // best-effort
      }
      throw error;
    } finally {
      if (this.ownKey) key.fill(0);
    }
  }

  async close(): Promise<void> {
    if (this.encryptionKey !== null) this.encryptionKey.fill(0);
    if (this.db === null) return;
    try {
      await this.db.closeAsync();
    } finally {
      this.db = null;
    }
  }

  private requireDb(): SQLite.SQLiteDatabase {
    if (this.db === null) {
      throw new Error('MessageReactionsDao: not opened — call open() first');
    }
    return this.db;
  }

  async loadAll(): Promise<Map<string, ReactionMap>> {
    const database = this.requireDb();
    const rows = await database.getAllAsync<ReactionRow>(
      `SELECT message_id, conversation_id, reactions_json, updated_at FROM message_reactions;`,
    );
    const out = new Map<string, ReactionMap>();
    for (const row of rows) {
      const map = reactionsFromJson(row.reactions_json);
      if (Object.keys(map).length > 0) out.set(row.message_id, map);
    }
    return out;
  }

  async setReaction(
    conversationId: string,
    messageId: string,
    reactor: string,
    emoji: ReactionEmoji | null,
  ): Promise<ReactionMap> {
    const database = this.requireDb();
    const row = await database.getFirstAsync<{ reactions_json: string }>(
      `SELECT reactions_json FROM message_reactions WHERE message_id = ?;`,
      [messageId],
    );
    const current = row === null ? emptyReactionMap() : reactionsFromJson(row.reactions_json);
    const next = applyReaction(current, reactor, emoji);
    const json = reactionsToJson(next);
    if (json === null) {
      // 아무도 안 눌렀으면 row 자체 · 삭제 · DB 깔끔.
      await database.runAsync(`DELETE FROM message_reactions WHERE message_id = ?;`, [messageId]);
    } else {
      await database.runAsync(
        `INSERT OR REPLACE INTO message_reactions
          (message_id, conversation_id, reactions_json, updated_at)
          VALUES (?, ?, ?, ?);`,
        [messageId, conversationId, json, Date.now()],
      );
    }
    return next;
  }

  async deleteConversation(conversationId: string): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM message_reactions WHERE conversation_id = ?;`, [
      conversationId,
    ]);
  }

  async deleteMessage(messageId: string): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM message_reactions WHERE message_id = ?;`, [messageId]);
  }

  async wipeAll(): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM message_reactions;`);
  }
}

/** SQLCipher 미활성 · 테스트용 in-memory backend. 계약 동일. */
export class InMemoryMessageReactionsDao implements MessageReactionsDao {
  private readonly byMessageId = new Map<string, { conversationId: string; map: ReactionMap }>();

  async open(): Promise<void> {}
  async close(): Promise<void> {}

  async loadAll(): Promise<Map<string, ReactionMap>> {
    const out = new Map<string, ReactionMap>();
    for (const [messageId, entry] of this.byMessageId.entries()) {
      if (Object.keys(entry.map).length > 0) out.set(messageId, { ...entry.map });
    }
    return out;
  }

  async setReaction(
    conversationId: string,
    messageId: string,
    reactor: string,
    emoji: ReactionEmoji | null,
  ): Promise<ReactionMap> {
    const existing = this.byMessageId.get(messageId)?.map ?? emptyReactionMap();
    const next = applyReaction(existing, reactor, emoji);
    if (Object.keys(next).length === 0) {
      this.byMessageId.delete(messageId);
    } else {
      this.byMessageId.set(messageId, { conversationId, map: next });
    }
    return next;
  }

  async deleteConversation(conversationId: string): Promise<void> {
    for (const [messageId, entry] of Array.from(this.byMessageId.entries())) {
      if (entry.conversationId === conversationId) this.byMessageId.delete(messageId);
    }
  }

  async deleteMessage(messageId: string): Promise<void> {
    this.byMessageId.delete(messageId);
  }

  async wipeAll(): Promise<void> {
    this.byMessageId.clear();
  }
}

function isSqlcipherKeyMismatch(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /file is not a database|not a database|SQLITE_NOTADB|hmac check failed|error decrypting|key verification failed/i.test(
    msg,
  );
}

/**
 * SQLCipher DAO open · 실패 시 · key mismatch 만 자동 파일 삭제 · 재시도. 그 외
 * 는 · null → in-memory fallback.
 */
export async function sqliteMessageReactionsDaoIfEncrypted(): Promise<MessageReactionsDao | null> {
  const dao = new SqliteMessageReactionsDao();
  try {
    await dao.open();
    return dao;
  } catch (err) {
    if (!isSqlcipherKeyMismatch(err)) return null;
    console.warn(
      '[message-reactions-db] SQLCipher mismatch · deleting stale DB · retrying',
      (err as Error).message ?? String(err),
    );
    try {
      await SQLite.deleteDatabaseAsync(MESSAGE_REACTIONS_DB_NAME);
    } catch {
      return null;
    }
    try {
      const fresh = new SqliteMessageReactionsDao();
      await fresh.open();
      return fresh;
    } catch {
      return null;
    }
  }
}

export async function deleteMessageReactionsDatabase(): Promise<void> {
  try {
    await SQLite.deleteDatabaseAsync(MESSAGE_REACTIONS_DB_NAME);
  } catch {
    // best-effort
  }
}
