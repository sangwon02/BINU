/**
 * SqlcipherSessionStore · Phase 1 실장 (PROTOCOL_SPEC § 12.1 · § 14.2)
 *
 * Double Ratchet 세션 · Sender Keys chain 상태를 · SQLCipher 로 봉인된
 * SQLite DB 에 · 평문 JSON 으로 저장. 파일 층 암호화 (SQLCipher) 가 · 유일한
 * confidentiality 계층. Phase 2 는 · 이 위에 · module_seal 봉인을 얹을 예정
 * (SealedSessionStore · 별도 백엔드).
 *
 * ⚠️ 이 저장소는 · 일반 채팅 전용. 비밀 채팅 · 비밀 그룹은 · 지금 규율 유지.
 * ⚠️ 이 파일은 · 프로젝트에서 · expo-sqlite 를 직접 import 하는 유일한 crypto 코드.
 * ⚠️ 스키마 · 저장 wire 는 · 첫 실장 후 · migration 없인 · 변경 금지.
 *
 * Passphrase 관리(PIN · 생체 파생)는 · 상위 계층 몫. 이 store 는 · 이미 파생된
 * 32B key bytes 만 받는다 · 절대 · 하드코딩 · 로그 · 유출 금지.
 */

import type * as SQLite from 'expo-sqlite';
import * as SQLiteModule from 'expo-sqlite';

import { toBase64 } from '@/crypto/encoding';

import {
  decodeSenderChainState,
  decodeSessionState,
  encodeSenderChainState,
  encodeSessionState,
} from './serialization';
import type { SenderChainState, SessionState, SessionStore } from './session-store';

/** 일반 채팅 세션 저장 DB · 파일 이름 · logout wipe · self-heal 이 · 참조. */
export const NORMAL_SESSION_DB_NAME = 'binu-normal-sessions.db';

/**
 * SQLCipher 스키마 · Phase 1.
 * updated_at 은 조회 목적 · TTL/청소 결정을 · 상위 계층이 · 나중에 · 활용 가능.
 * PK 는 · sessionId · groupId 문자열 · 상위 계층이 · 명명 규율 관리.
 */
const CREATE_SESSIONS = `CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  state_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);`;

const CREATE_SENDER_CHAINS = `CREATE TABLE IF NOT EXISTS sender_chains (
  group_id TEXT PRIMARY KEY,
  state_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);`;

/**
 * PRAGMA key literal 은 · base64 문자열 · '=' 패딩 포함 · 따옴표 안전.
 * (base64 알파벳은 A-Z a-z 0-9 + / · 는 SQL literal 에서 · escape 불필요.)
 */
function pragmaKeyLiteral(encryptionKey: Uint8Array): string {
  if (encryptionKey.length === 0) {
    throw new Error('SqlcipherSessionStore: empty encryption key');
  }
  const b64 = toBase64(encryptionKey);
  // toBase64 알파벳: A-Z a-z 0-9 + / = · quote/backslash 없음 · 안전.
  return `'${b64}'`;
}

export class SqlcipherSessionStore implements SessionStore {
  private db: SQLite.SQLiteDatabase | null = null;
  private readonly encryptionKey: Uint8Array;

  constructor(
    private readonly dbName: string,
    encryptionKey: Uint8Array,
  ) {
    // 내부 사본 · 호출자가 · 원본 zeroize 해도 · store 는 살아있게.
    // 반대로 close() 시 · 이 사본은 · 우리가 · 지운다.
    this.encryptionKey = new Uint8Array(encryptionKey);
  }

  /**
   * SQLCipher DB 열기 · PRAGMA key 세팅 · fail-closed 검증 · 테이블 CREATE.
   * SQLCipher 비활성 빌드 (vanilla SQLite) 에선 · 여기서 · throw · 상위가 fallback 결정.
   */
  async open(): Promise<void> {
    if (this.db !== null) return;
    const database = await SQLiteModule.openDatabaseAsync(this.dbName);
    try {
      // PRAGMA key MUST precede any file access · SQLCipher 규율.
      await database.execAsync(`PRAGMA key = ${pragmaKeyLiteral(this.encryptionKey)};`);
      // FAIL-CLOSED: 평문 파일 (SQLCipher 미활성 빌드) 에 절대 쓰지 않는다.
      const cipher = await database.getFirstAsync<{ cipher_version: string | null }>(
        'PRAGMA cipher_version;',
      );
      if (!cipher || !cipher.cipher_version) {
        throw new Error(
          'SqlcipherSessionStore: SQLCipher inactive — refusing to persist to plaintext DB',
        );
      }
      // 잘못된 key 라도 PRAGMA key · cipher_version 만은 성공 · 실제 page 읽기로 검증.
      try {
        await database.getAllAsync('SELECT name FROM sqlite_master WHERE type = ?', ['table']);
      } catch (error) {
        throw new Error(
          `SqlcipherSessionStore: key verification failed — ${(error as Error).message}`,
        );
      }
      await database.execAsync(CREATE_SESSIONS);
      await database.execAsync(CREATE_SENDER_CHAINS);
      this.db = database;
    } catch (error) {
      // open 도중 실패 · handle 을 · 안 남긴다.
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
    }
  }

  async close(): Promise<void> {
    if (this.db === null) {
      // handle 은 없어도 · 캐시된 key sample 은 · 지운다.
      this.encryptionKey.fill(0);
      return;
    }
    try {
      await this.db.closeAsync();
    } finally {
      this.db = null;
      this.encryptionKey.fill(0);
    }
  }

  private requireDb(): SQLite.SQLiteDatabase {
    if (this.db === null) {
      throw new Error('SqlcipherSessionStore: not opened — call open() first');
    }
    return this.db;
  }

  async saveSession(sessionId: string, state: SessionState): Promise<void> {
    const database = this.requireDb();
    const stateJson = encodeSessionState(state);
    // REPLACE upsert · sessionId 로 · 항상 최신 상태만 남긴다 (JSON round-trip 자체가 deep-copy).
    await database.runAsync(
      `INSERT OR REPLACE INTO sessions (session_id, state_json, updated_at)
        VALUES (?, ?, strftime('%s', 'now'));`,
      [sessionId, stateJson],
    );
  }

  async loadSession(sessionId: string): Promise<SessionState | null> {
    const database = this.requireDb();
    const row = await database.getFirstAsync<{ state_json: string }>(
      `SELECT state_json FROM sessions WHERE session_id = ?;`,
      [sessionId],
    );
    if (row === null || row === undefined) return null;
    return decodeSessionState(row.state_json);
  }

  async deleteSession(sessionId: string): Promise<void> {
    const database = this.requireDb();
    // NOTE: JSON in SQLCipher pages is · SQLCipher 가 페이지 재사용 시 · overwrite.
    // 즉시 zeroize 는 · 파일 층에선 · SQLCipher 특성상 · 불가 · vacuum 로 청소 필요.
    // Phase 1 은 · 논리 삭제만 · 물리 wipe 는 · logout wipe 경로에서 · 전체 파일 삭제로 대응.
    await database.runAsync(`DELETE FROM sessions WHERE session_id = ?;`, [sessionId]);
  }

  async saveSenderChain(groupId: string, state: SenderChainState): Promise<void> {
    const database = this.requireDb();
    const stateJson = encodeSenderChainState(state);
    await database.runAsync(
      `INSERT OR REPLACE INTO sender_chains (group_id, state_json, updated_at)
        VALUES (?, ?, strftime('%s', 'now'));`,
      [groupId, stateJson],
    );
  }

  async loadSenderChain(groupId: string): Promise<SenderChainState | null> {
    const database = this.requireDb();
    const row = await database.getFirstAsync<{ state_json: string }>(
      `SELECT state_json FROM sender_chains WHERE group_id = ?;`,
      [groupId],
    );
    if (row === null || row === undefined) return null;
    return decodeSenderChainState(row.state_json);
  }

  async deleteSenderChain(groupId: string): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM sender_chains WHERE group_id = ?;`, [groupId]);
  }

  async listSessionIds(): Promise<string[]> {
    const rows = await this.requireDb().getAllAsync<{ session_id: string }>(
      `SELECT session_id FROM sessions;`,
    );
    return rows.map((row) => row.session_id);
  }

  async listSenderChainGroupIds(): Promise<string[]> {
    const rows = await this.requireDb().getAllAsync<{ group_id: string }>(
      `SELECT group_id FROM sender_chains;`,
    );
    return rows.map((row) => row.group_id);
  }
}

/**
 * open() 실패 · error 가 · SQLCipher · **key mismatch** 인지 · 판정.
 * `features/chats/normal-message-db.ts::isSqlcipherKeyMismatch` 와 · 완전히 동일한
 * error class 목록 · 세 저장소가 · 하나의 재설치 이벤트를 · 동일 규율로 · 처리한다.
 */
function isSqlcipherKeyMismatch(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /file is not a database|not a database|SQLITE_NOTADB|hmac check failed|error decrypting|key verification failed/i.test(
    msg,
  );
}

/**
 * `SqlcipherSessionStore` 를 · open 시도 · **재설치/pm clear** 로 · 이전 봉인 파일이
 * 남은 경우엔 · 파일 삭제 후 · 새 store 로 · 1회 재오픈. 그 외 error 는 · 위로 rethrow
 * (SQLCipher 비활성 빌드는 · 상위 factory 가 · null 로 · 낮춰 · fail-close).
 *
 * ⚠️ key mismatch **이외** 의 · open 실패는 · 파일을 · 절대 삭제하지 않는다. 데이터
 * 조용한 파괴를 · 막기 위한 · 명시 규율.
 *
 * @param encryptionKey - 32B derived master key · 내부에서 · 사본을 · 만들어 사용.
 * @param dbName        - 파일 이름 · 기본 = `NORMAL_SESSION_DB_NAME`.
 */
export async function openSqlcipherSessionStoreWithSelfHeal(
  encryptionKey: Uint8Array,
  dbName: string = NORMAL_SESSION_DB_NAME,
): Promise<SqlcipherSessionStore> {
  const store = new SqlcipherSessionStore(dbName, encryptionKey);
  try {
    await store.open();
    return store;
  } catch (err) {
    if (!isSqlcipherKeyMismatch(err)) {
      throw err;
    }
    // ⚠️ **절대 __DEV__ 로 감싸지 말 것** (2026-08-16).
    // 이 한 줄이 "암호화 DB 를 통째로 지웠다" 는 유일한 흔적이다. release 에서
    // 침묵하면 사용자는 "상대 메시지가 안 보인다" 만 겪고 로그에는 아무것도 안 남아
    // 원인 추적이 불가능하다 — 실제로 2026-08-16 에 비밀 vault 가 이 경로로 삭제됐는데
    // 실기기(release) 로그에는 흔적이 없어 에뮬(dev) 로그로만 밝혀냈다.
    // (normal-message-subscription.ts 의 onError 주석이 같은 규율을 이미 선언한다.)
    console.warn(
      '[sqlcipher-session-store] SQLCipher HMAC mismatch · deleting stale DB · retrying',
      (err as Error).message ?? String(err),
    );
    try {
      await SQLiteModule.deleteDatabaseAsync(dbName);
    } catch (deleteErr) {
      // 파일 삭제 자체가 실패하면 · retry 도 · 같은 이유로 · 다시 실패할 것이므로
      // · 원 error 를 · 그대로 · 전파.
      console.warn(
        '[sqlcipher-session-store] delete of stale DB failed:',
        (deleteErr as Error).message ?? String(deleteErr),
      );
      throw err;
    }
    const fresh = new SqlcipherSessionStore(dbName, encryptionKey);
    await fresh.open();
    return fresh;
  }
}

/** Logout: close the handle first, then remove the encrypted session file. */
export async function deleteSqlcipherSessionDatabase(
  dbName: string = NORMAL_SESSION_DB_NAME,
): Promise<void> {
  await SQLiteModule.deleteDatabaseAsync(dbName);
}
