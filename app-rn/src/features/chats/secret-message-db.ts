import { getRandomBytes } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';

import { toBase64 } from '@/crypto/encoding';

import {
  frameToRow,
  rowToFrame,
  type SecretMessageRow,
  type SecretMessageStore,
} from './secret-message-store';
import type { SecretInboundFrame } from './secret-room-model';

const DB_NAME = 'binu-secret.db';
const DB_KEY_SLOT = 'binu.secret-db-key';

/** Per-install random SQLCipher key, kept in the Keychain/Keystore (never in JS storage). */
async function getOrCreateDbKey(): Promise<string> {
  const existing = await SecureStore.getItemAsync(DB_KEY_SLOT);
  if (existing) return existing;
  // 32 random bytes as Base64 — no quote chars, so safe to inline in PRAGMA key.
  const key = toBase64(getRandomBytes(32));
  await SecureStore.setItemAsync(DB_KEY_SLOT, key);
  return key;
}

/**
 * Shared handle to the SQLCipher-encrypted binu-secret.db file.
 *
 * 1:1 (`secret_messages`) · 그룹 (`secret_group_messages`) · 일반 채팅 캐시
 * (`normal_messages`) 테이블이 모두 이 DB 안에 있고, PRAGMA key 는 파일당 1회면
 * 충분하므로 커넥션도 하나로 공유한다. `getSecretDatabase()` 는 lazy 하게 open ·
 * fail-closed 검증 · 테이블 CREATE 를 다 처리하고 동일한 promise 를 반환한다.
 */
let sharedDbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
/** `deleteSecretDatabase` 가 도는 중이면 그 작업. 그동안의 열기는 끝난 뒤로 미룬다. */
let deleteInFlight: Promise<void> | null = null;

async function openSecretDatabase(): Promise<SQLite.SQLiteDatabase> {
  const database = await tryOpenWithKey();
  if (database !== null) return database;
  // 복구 경로: 저장된 SecureStore key 로 파일 decrypt 가 안 되면 (예: 이전
  // 설치의 DB 파일이 남아있고 새 key 는 못 맞추는 경우 → HMAC page 1 fail)
  // 파일 · key 둘 다 삭제하고 fresh 로 다시 시도한다. 데이터 손실이 있지만
  // 로컬 DB 잠금 상태에서 계속 실패하는 것보다 사용자 관점에서 회복 가능.
  console.warn('[secret-db] SQLCipher decrypt failed — wiping + regenerating fresh DB');
  try {
    await SecureStore.deleteItemAsync(DB_KEY_SLOT);
  } catch {
    // best-effort
  }
  try {
    await SQLite.deleteDatabaseAsync(DB_NAME);
  } catch {
    // best-effort
  }
  const recovered = await tryOpenWithKey();
  if (recovered === null) {
    throw new Error('SQLCipher recovery failed — persist path unavailable.');
  }
  return recovered;
}

/**
 * PRAGMA key 후 실제 SELECT 를 던져 decryption 검증. HMAC page 1 fail 등
 * 잠금 상태를 여기서 감지한다. 성공하면 tables 준비 완료된 handle 을,
 * decrypt 실패면 null 을 반환 (호출자가 wipe + retry).
 */
async function tryOpenWithKey(): Promise<SQLite.SQLiteDatabase | null> {
  const key = await getOrCreateDbKey();
  const database = await SQLite.openDatabaseAsync(DB_NAME);
  // PRAGMA key must precede any access for SQLCipher to take effect.
  await database.execAsync(`PRAGMA key = '${key}';`);
  // FAIL-CLOSED: on a vanilla-SQLite build (no useSQLCipher), `PRAGMA key` is a
  // silently-ignored no-op and `cipher_version` is empty. Refuse to write to
  // an unencrypted file — no ciphertext rows OR metadata (sender/ts/room) ever
  // land on a plaintext-on-disk database. The caller falls back to memory.
  const cipher = await database.getFirstAsync<{ cipher_version: string | null }>(
    'PRAGMA cipher_version;',
  );
  if (!cipher || !cipher.cipher_version) {
    await database.closeAsync();
    throw new Error('SQLCipher inactive — refusing to persist to an unencrypted database.');
  }
  // SQLCipher 는 잘못된 key 라도 PRAGMA key + PRAGMA cipher_version 자체는
  // 성공한다 — 실제 페이지 읽기를 시도해야 HMAC 검증 실패가 표면화된다.
  // 가장 저렴한 검증: sqlite_master SELECT (metadata 페이지 강제 로드).
  try {
    await database.getAllAsync('SELECT name FROM sqlite_master WHERE type = ?', ['table']);
  } catch (error) {
    console.warn('[secret-db] key verify probe failed:', (error as Error).message);
    try {
      await database.closeAsync();
    } catch {
      // ignore
    }
    return null;
  }
  await database.execAsync(
    `CREATE TABLE IF NOT EXISTS secret_messages (
      room_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      sender_user_id TEXT NOT NULL,
      sender_label TEXT NOT NULL,
      ciphertext_body TEXT NOT NULL,
      body_nonce TEXT NOT NULL,
      ts TEXT,
      reply_to_message_id TEXT,
      PRIMARY KEY (room_id, message_id)
    );`,
  );
  // Forward-migrate a table created before reply linkage (ignore if the column
  // already exists). Reply linkage is the message id only — never plaintext.
  try {
    await database.execAsync('ALTER TABLE secret_messages ADD COLUMN reply_to_message_id TEXT;');
  } catch {
    // column already present — no-op
  }
  // 비밀 단체채팅 로컬 저장소 — 1:1 secret_messages 와 동일한 ciphertext-only 규율.
  // 발신자(자기 자신 포함)당 (epoch, counter) 로 ratchet 을 재현할 수 있도록 그 두
  // 필드를 컬럼에 노출하고, PK 는 (room_id, message_id) 로 고정.
  // - message_id 는 서버가 uuid4 로 발급 (SecretGroupMessage 테이블 폐기 후).
  // - ts 는 서버 created_at (ORDER BY 안정성). NULL 이면 append 순서 뒤로 밀림.
  // - reply_to_message_id 는 예약 컬럼 — 그룹 reply 는 추후 슬라이스에서 사용.
  await database.execAsync(
    `CREATE TABLE IF NOT EXISTS secret_group_messages (
      room_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      sender_username TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      counter INTEGER NOT NULL,
      ciphertext_body TEXT NOT NULL,
      body_nonce TEXT NOT NULL,
      ts TEXT,
      reply_to_message_id TEXT,
      PRIMARY KEY (room_id, message_id)
    );`,
  );
  // 일반 채팅 로컬 히스토리 캐시 — 서버가 SoT 인 일반 메시지의 읽기 캐시(재진입
  // 즉시 표시·오프라인 열람). 검증된 REST MessageResponse JSON 을 통째로 담는다.
  // 평문 body 가 포함되지만 파일 자체가 SQLCipher 암호화 + fail-closed 게이트를
  // 상속하므로 평문이 비암호 디스크에 닿지 않는다 (normal-message-store.ts).
  await database.execAsync(
    `CREATE TABLE IF NOT EXISTS normal_messages (
      room_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      ts TEXT,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (room_id, message_id)
    );`,
  );
  // 채팅 목록(`GET /conversations`) 오프라인 캐시 — 일반 대화만 저장(비밀방 제외,
  // conversations-cache-store.ts). 목록은 스냅샷 통째 교체라 PK 는 방 id 하나.
  await database.execAsync(
    `CREATE TABLE IF NOT EXISTS conversations_cache (
      conversation_id TEXT PRIMARY KEY,
      type TEXT,
      last_message_at TEXT,
      payload_json TEXT NOT NULL
    );`,
  );
  return database;
}

/**
 * Returns the shared SQLCipher-verified DB handle (lazily opened, cached).
 * Rejects (fail-closed) when SQLCipher is inactive so the caller can fall back
 * to memory rather than persist to a plaintext file.
 */
export function getSecretDatabase(): Promise<SQLite.SQLiteDatabase> {
  // 지우는 중이면 끝난 뒤에 다시 고른다 — 닫힐 핸들 · 지울 파일을 붙잡지 않게.
  if (deleteInFlight !== null) return deleteInFlight.then(getSecretDatabase);
  if (sharedDbPromise === null) sharedDbPromise = openSecretDatabase();
  return sharedDbPromise;
}

/** 이 DB 의 트랜잭션 직렬화 큐 — 아래 `withSecretDbTransaction` 참고. */
let txnQueue: Promise<unknown> = Promise.resolve();

/**
 * 이 SQLCipher DB 에서 원자적 쓰기를 하는 **유일한 방법**.
 *
 * ⚠️ `withExclusiveTransactionAsync` 를 쓰면 안 된다. expo-sqlite 의 exclusive
 * 트랜잭션은 같은 파일에 **새 커넥션**을 열어 잠그는데, 그 커넥션에는 `PRAGMA key` 가
 * 적용되지 않는다. SQLCipher 로 암호화된 파일이라 그 커넥션에게는 파일이 통째로 해독
 * 불가로 보이고, 쓰기가
 *   `Error code 26: file is not a database`
 * 로 실패한다. 호출부들이 이 실패를 삼키고 있어서 **저장이 조용히 전멸**했다 —
 * 오프라인 채팅 목록이 늘 비어 있던 진짜 원인이다(2026-07-28 에뮬 로그로 확인).
 *
 * 그래서 키가 적용된 공유 커넥션에서 `withTransactionAsync` 로 돈다. 대신 exclusive
 * 가 주던 "다른 쓰기와 안 섞임" 을 잃으므로 JS 큐로 직렬화한다 — 같은 커넥션에서
 * 트랜잭션이 겹치면 SQLite 가 "cannot start a transaction within a transaction" 으로
 * 거부하기 때문에, 이 직렬화는 선택이 아니라 필수다.
 */
export function withSecretDbTransaction(
  run: (db: SQLite.SQLiteDatabase) => Promise<void>,
): Promise<void> {
  const next = txnQueue.then(async () => {
    const database = await getSecretDatabase();
    await database.withTransactionAsync(() => run(database));
  });
  // 큐는 실패해도 끊기면 안 된다 — 한 번의 쓰기 실패가 이후 모든 쓰기를 막지 않도록.
  txnQueue = next.catch(() => {});
  return next;
}

/**
 * SQLite-backed secret-message store. The database is opened with a per-install
 * SQLCipher key from expo-secure-store, so even the ciphertext rows are encrypted
 * at rest (defense in depth). Plaintext is never stored regardless — rows are
 * ciphertext-only (`SecretMessageRow`).
 */
export class SqliteSecretMessageStore implements SecretMessageStore {
  /** Resolves once SQLCipher is verified active; rejects (fail-closed) otherwise. */
  ensureReady(): Promise<SQLite.SQLiteDatabase> {
    return getSecretDatabase();
  }

  private db(): Promise<SQLite.SQLiteDatabase> {
    return getSecretDatabase();
  }

  async append(roomId: string, frame: SecretInboundFrame): Promise<void> {
    const row = frameToRow(roomId, frame);
    const database = await this.db();
    await database.runAsync(
      `INSERT OR IGNORE INTO secret_messages
        (room_id, message_id, sender_user_id, sender_label, ciphertext_body, body_nonce, ts, reply_to_message_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        row.room_id,
        row.message_id,
        row.sender_user_id,
        row.sender_label,
        row.ciphertext_body,
        row.body_nonce,
        row.ts,
        row.reply_to_message_id,
      ],
    );
  }

  async loadRoom(roomId: string): Promise<SecretInboundFrame[]> {
    const database = await this.db();
    // ts IS NULL 인 프레임(디코딩/persist 순간에 서버 ts 를 못 받은 옵티미스틱)
    // 은 ASC 정렬 시 SQLite 기본으로 맨 앞에 오게 돼서 히스토리 순서를 깨뜨렸다.
    // `NULLS LAST` 는 SQLite 3.30+ 라 expo-sqlite 최신에선 지원되지만, 하위
    // 호환/재현 안정성을 위해 CASE 표현식으로 항상 뒤로 밀어낸다.
    const rows = await database.getAllAsync<SecretMessageRow>(
      `SELECT room_id, message_id, sender_user_id, sender_label, ciphertext_body, body_nonce, ts, reply_to_message_id
        FROM secret_messages WHERE room_id = ?
        ORDER BY CASE WHEN ts IS NULL THEN 1 ELSE 0 END, ts ASC;`,
      [roomId],
    );
    return rows.map(rowToFrame);
  }

  async clearRoom(roomId: string): Promise<void> {
    const database = await this.db();
    await database.runAsync(`DELETE FROM secret_messages WHERE room_id = ?;`, [roomId]);
  }

  async clearAll(): Promise<void> {
    const database = await this.db();
    await database.runAsync(`DELETE FROM secret_messages;`);
  }

  async removeMessage(roomId: string, messageId: string): Promise<void> {
    const database = await this.db();
    await database.runAsync(`DELETE FROM secret_messages WHERE room_id = ? AND message_id = ?;`, [
      roomId,
      messageId,
    ]);
  }
}

/** Names exposed for the logout wipe (and its test). */
export const SECRET_DB_NAME = DB_NAME;
export const SECRET_DB_KEY_SLOT = DB_KEY_SLOT;

/**
 * Logout wipe: delete the per-install SQLCipher key AND the encrypted DB file.
 * The key is per-install (not per-user), so without this a different user on the
 * same device could read the prior user's secret ciphertext + metadata at rest.
 * Deleting the key makes any residual file bytes unreadable; deleting the file
 * lets the next session start with a fresh key + empty DB. Best-effort per step.
 */
export async function deleteSecretDatabase(): Promise<void> {
  const run = async (): Promise<void> => {
    // 다음 open 은 새 키·새 파일로 시작해야 하므로 캐시된 handle 부터 **닫고** 놔준다.
    //
    // ⚠️ 닫지 않고 놓기만 하면(2026-10-23 · 가입 · 다른 계정 로그인 직후 대화 사라짐):
    //   - 열린 파일이라 `deleteDatabaseAsync` 가 실패해 파일은 남고 키만 지워진다.
    //   - 다음 열기는 새 키를 만들지만, expo-sqlite 가 같은 파일의 열린 네이티브 커넥션을
    //     돌려줘 옛 키로 계속 쓴다. 그 커넥션이 닫히면 모든 쿼리가
    //     `prepareAsync → NullPointerException` 이다(목록 캐시 저장 · 읽기 전부 실패).
    //   - 앱을 다시 켜면 새 키로 옛 파일이 안 열려 복구 경로가 파일째 지운다.
    //   그래서 가입한 그 세션의 대화 목록이 로그아웃 → 로그인 뒤 통째로 사라졌다.
    const open = sharedDbPromise;
    sharedDbPromise = null;
    if (open !== null) {
      try {
        await (await open).closeAsync();
      } catch {
        // best-effort — 열기가 실패했거나 이미 닫혔다
      }
    }
    try {
      await SecureStore.deleteItemAsync(DB_KEY_SLOT);
    } catch {
      // best-effort — key may already be absent
    }
    try {
      await SQLite.deleteDatabaseAsync(DB_NAME);
    } catch {
      // best-effort — file may be absent
    }
  };
  // 정리는 한 번에 하나씩 — 정리 단계가 연달아 두 번 부른다(`sign-out-cleanup.ts`).
  const current = (deleteInFlight ?? Promise.resolve()).then(run, run);
  deleteInFlight = current;
  try {
    await current;
  } finally {
    if (deleteInFlight === current) deleteInFlight = null;
  }
}

/**
 * The SQLite store ONLY when SQLCipher is verified active; otherwise null so the
 * caller fails closed to the in-memory store (never an unencrypted disk file).
 */
export async function sqliteStoreIfEncrypted(): Promise<SecretMessageStore | null> {
  const store = new SqliteSecretMessageStore();
  try {
    await store.ensureReady();
    return store;
  } catch {
    return null;
  }
}
