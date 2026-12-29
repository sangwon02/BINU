/**
 * SqlcipherPrekeyStore · Phase 1 M8 후속 (PROTOCOL_SPEC § 4 · § 12.1 · § 14.2)
 *
 * `InMemoryPrekeyStore` 는 · 프로세스 재시작 시 · 로컬 priv 를 · 잃는다. 그러나
 * 서버는 · 이전 세션의 · pub 을 · 여전히 보유하고 있어 · 부트마다 · 새 배치
 * (id 0..99) 를 · 다시 · 업로드하면 · `409 duplicate key_id` 로 · 거절된다.
 * 결과: 재시작 후 · 발신자가 · 이전 pub 을 · 페치해 · 초기 X3DH 를 수행한
 * 메시지는 · 수신자가 · 복호화 불가 (priv 소실).
 *
 * 이 파일은 · `PrekeyStore` 를 · SQLCipher 로 봉인된 · 별도 DB 파일에 · 영속화한다.
 * 재부팅 후 · 같은 id · 같은 priv · 서버 재고와 · 일관성 유지. `SqlcipherSessionStore`
 * · `SqliteNormalMessageDao` 와 · 동일한 · fail-closed 게이트 · HMAC self-heal
 * 규율을 · 따른다.
 *
 * ⚠️ 파일 · 키 규율
 *   • DB 파일 : `binu-prekeys.db` — session · message · group DB 와 · 물리적 분리
 *   • DB 키   : `getPrekeyDbKey()` — passphrase master 에서 · HKDF info-분리 파생
 *   • fail-closed : SQLCipher 미활성 빌드에서는 · open() 이 · reject → 상위 factory
 *                   가 · `InMemoryPrekeyStore` 로 · fail-close (Jest · Expo Go 우회)
 *   • HMAC self-heal : SQLCipher 키 mismatch (앱 재설치 · pm clear 등) 시 · DB 파일
 *                      을 · 삭제 후 · 재open. `openSqlcipherPrekeyStoreWithSelfHeal`
 *                      helper 로 · session store · message DB 와 · 동일 규율 처리.
 *   • Priv zero-out : caller 는 · save 후 · 원본 `Uint8Array` 를 · zeroize 해도
 *                     안전 (여기서 · base64 문자열로 · 즉시 · 복사).
 *
 * 인터페이스는 · `PrekeyStore` (prekey-store.ts) 를 · 그대로 구현 — 소비자 (
 * `prekey-lifecycle.ts` · x3dh 응답 · 처리기) 는 · 변경 없이 · 스왑 가능.
 */

import type * as SQLite from 'expo-sqlite';
import * as SQLiteModule from 'expo-sqlite';

import { toBase64, fromBase64 } from '@/crypto/encoding';
import { getPrekeyDbKey } from '@/crypto/normal/keys/passphrase';

import type { OneTimePrekey, SignedPrekey } from './prekeys';
import type { PrekeyStore } from './prekey-store';

/** DB 파일 이름 · session · message · group DB 와 · 물리 분리. logout wipe 도 · 이 이름을 · 그대로 삭제. */
export const PREKEY_DB_NAME = 'binu-prekeys.db';

/**
 * 스키마 · Phase 1.
 *
 * one-time prekeys :
 *   - key_id INTEGER PRIMARY KEY · 서버 · 로컬 공용 unique id · 재사용 금지
 *   - public_key / private_key · base64 인코딩 · 32B X25519
 *   - created_at · 기록 시각 · 진단 · TTL 정책의 · 나중 참조용
 *
 * signed prekeys :
 *   - key_id PK · monotonic · `id + 1` 배치 시작점 결정
 *   - is_current 1 개만 · 존재 · rotate 시 · UPDATE 로 · 스왑
 *   - is_current 없는 것은 · previous · 48h grace 이후 · 물리 삭제는 · rotate 담당
 */
const CREATE_ONE_TIME = `CREATE TABLE IF NOT EXISTS one_time_prekeys (
  key_id INTEGER PRIMARY KEY,
  public_key_base64 TEXT NOT NULL,
  private_key_base64 TEXT NOT NULL,
  created_at INTEGER NOT NULL
);`;

const CREATE_SIGNED = `CREATE TABLE IF NOT EXISTS signed_prekeys (
  key_id INTEGER PRIMARY KEY,
  public_key_base64 TEXT NOT NULL,
  private_key_base64 TEXT NOT NULL,
  signature_base64 TEXT NOT NULL,
  timestamp_ms INTEGER NOT NULL,
  is_current INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);`;

/** `is_current = 1` row · loadCurrentSignedPrekey 조회 · 상위 최근 previous 조회 최적화. */
const CREATE_SIGNED_CURRENT_INDEX = `CREATE INDEX IF NOT EXISTS idx_signed_current
  ON signed_prekeys(is_current);`;

/**
 * PRAGMA key literal · base64 · 따옴표 안전.
 * `sqlcipher-session-store.ts` · `normal-message-db.ts` 와 · 동일 규율.
 */
function pragmaKeyLiteral(encryptionKey: Uint8Array): string {
  if (encryptionKey.length === 0) {
    throw new Error('SqlcipherPrekeyStore: empty encryption key');
  }
  return `'${toBase64(encryptionKey)}'`;
}

/** Row 형태 · SQLite 컬럼 이름 그대로. */
interface OneTimePrekeyRow {
  key_id: number;
  public_key_base64: string;
  private_key_base64: string;
  created_at: number;
}

interface SignedPrekeyRow {
  key_id: number;
  public_key_base64: string;
  private_key_base64: string;
  signature_base64: string;
  timestamp_ms: number;
  is_current: number;
  created_at: number;
}

function rowToOneTime(row: OneTimePrekeyRow): OneTimePrekey {
  return {
    id: row.key_id,
    publicKey: fromBase64(row.public_key_base64),
    privateKey: fromBase64(row.private_key_base64),
  };
}

function rowToSigned(row: SignedPrekeyRow): SignedPrekey {
  return {
    id: row.key_id,
    publicKey: fromBase64(row.public_key_base64),
    privateKey: fromBase64(row.private_key_base64),
    signature: fromBase64(row.signature_base64),
    timestamp: row.timestamp_ms,
  };
}

/**
 * SQLCipher 로 봉인된 · 영속 prekey store.
 *
 * `open()` 은 · `sqlcipher-session-store.ts` · `normal-message-db.ts` 와 · 동일한
 * fail-closed 게이트를 · 통과해야만 · 성공한다:
 *   1. PRAGMA key = 도메인 분리된 32B (from `getPrekeyDbKey()` · 또는 · 주입 키)
 *   2. PRAGMA cipher_version — 빈 문자열이면 · SQLCipher 미활성 · reject
 *   3. sqlite_master SELECT probe — 잘못된 key 로 · 잠긴 파일이면 · HMAC page 1 fail
 *
 * key mismatch (재설치 · pm clear 등 · 이전 봉인 파일 잔존) 는 · 이 클래스가 아니라
 * · `openSqlcipherPrekeyStoreWithSelfHeal` helper 가 · 파일 삭제 + 1회 재오픈으로
 * · 대응. `open()` 자체는 · 관측된 · error 를 · 그대로 · 위로 던진다 (상위가 · 정책
 * 결정 · 데이터 조용한 파괴 방지).
 */
export class SqlcipherPrekeyStore implements PrekeyStore {
  private db: SQLite.SQLiteDatabase | null = null;
  private readonly encryptionKey: Uint8Array | null;
  private readonly ownKey: boolean;

  constructor(
    private readonly dbName: string = PREKEY_DB_NAME,
    encryptionKey?: Uint8Array,
  ) {
    if (encryptionKey !== undefined) {
      this.encryptionKey = new Uint8Array(encryptionKey);
      this.ownKey = false;
    } else {
      this.encryptionKey = null;
      this.ownKey = true;
    }
  }

  async open(): Promise<void> {
    if (this.db !== null) return;
    const key = this.encryptionKey ?? (await loadPrekeyDbKey());
    const database = await SQLiteModule.openDatabaseAsync(this.dbName);
    try {
      await database.execAsync(`PRAGMA key = ${pragmaKeyLiteral(key)};`);
      const cipher = await database.getFirstAsync<{ cipher_version: string | null }>(
        'PRAGMA cipher_version;',
      );
      if (!cipher || !cipher.cipher_version) {
        throw new Error(
          'SqlcipherPrekeyStore: SQLCipher inactive — refusing to persist to plaintext DB',
        );
      }
      // 잘못된 key 시 · HMAC page 1 fail 을 · 실제 SELECT 로 · 표면화.
      try {
        await database.getAllAsync('SELECT name FROM sqlite_master WHERE type = ?', ['table']);
      } catch (error) {
        throw new Error(
          `SqlcipherPrekeyStore: key verification failed — ${(error as Error).message}`,
        );
      }
      await database.execAsync(CREATE_ONE_TIME);
      await database.execAsync(CREATE_SIGNED);
      await database.execAsync(CREATE_SIGNED_CURRENT_INDEX);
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

  /**
   * 이 커넥션의 **트랜잭션 직렬화 큐.**
   *
   * ⚠️ expo-sqlite 의 `withTransactionAsync` 는 같은 커넥션에서 겹치면 SQLite 가
   *   `cannot start a transaction within a transaction`
   * 으로 거부하고, 이어지는 정리가
   *   `cannot rollback - no transaction is active`
   * 로 또 터진다. 이 스토어는 커넥션을 하나만 쓰는데 호출부가 동시에 들어온다 —
   * 그룹 SKDM 은 한 번에 여러 프레임이 도착하고, 각 프레임이
   * `popOneTimePrekeyForRespond` 로 여기에 쓴다. 그러면 프레임이 ACK 되지 않아
   * 서버가 무한 재전송하고 그룹 채팅이 열리지 않는다 (2026-09-27 에뮬 실측).
   *
   * `secret-message-db.ts` 의 `withSecretDbTransaction` 과 같은 패턴이다 — 거기에도
   * 같은 이유로 큐가 있다.
   */
  private txnQueue: Promise<unknown> = Promise.resolve();

  /** 트랜잭션을 큐에 세워 하나씩 돌린다. */
  private withTxn(database: SQLite.SQLiteDatabase, run: () => Promise<void>): Promise<void> {
    const next = this.txnQueue.then(() => database.withTransactionAsync(run));
    // 큐는 실패해도 끊기면 안 된다 — 한 번의 실패가 이후 모든 쓰기를 막지 않도록.
    this.txnQueue = next.catch(() => {});
    return next;
  }

  private requireDb(): SQLite.SQLiteDatabase {
    if (this.db === null) {
      throw new Error('SqlcipherPrekeyStore: not opened — call open() first');
    }
    return this.db;
  }

  // ─── Signed prekey ─────────────────────────────────────────────────────────

  async saveSignedPrekey(record: SignedPrekey): Promise<void> {
    const database = this.requireDb();
    // 새 record 를 · 즉시 · current 로. 기존 current 는 · is_current=0 강등 (previous
    // 로 밀지 않음 · rotate 호출 아님 · 인터페이스 계약). 트랜잭션 · 원자 스왑.
    const pub = toBase64(record.publicKey);
    const priv = toBase64(record.privateKey);
    const sig = toBase64(record.signature);
    await this.withTxn(database, async () => {
      await database.runAsync(
        `UPDATE signed_prekeys SET is_current = 0 WHERE is_current = 1 AND key_id != ?;`,
        [record.id],
      );
      await database.runAsync(
        `INSERT OR REPLACE INTO signed_prekeys
          (key_id, public_key_base64, private_key_base64, signature_base64,
           timestamp_ms, is_current, created_at)
          VALUES (?, ?, ?, ?, ?, 1, ?);`,
        [record.id, pub, priv, sig, record.timestamp, Date.now()],
      );
    });
  }

  async loadCurrentSignedPrekey(): Promise<SignedPrekey | null> {
    const database = this.requireDb();
    const row = await database.getFirstAsync<SignedPrekeyRow>(
      `SELECT key_id, public_key_base64, private_key_base64, signature_base64,
              timestamp_ms, is_current, created_at
        FROM signed_prekeys WHERE is_current = 1
        ORDER BY key_id DESC LIMIT 1;`,
    );
    if (row === null || row === undefined) return null;
    return rowToSigned(row);
  }

  async loadPreviousSignedPrekey(): Promise<SignedPrekey | null> {
    const database = this.requireDb();
    // 가장 최근 · current 아닌 · signed prekey. 48h grace 정책은 · caller 담당 (이
    // 함수는 · 저장돼있는 한 · 최신 previous 반환).
    const row = await database.getFirstAsync<SignedPrekeyRow>(
      `SELECT key_id, public_key_base64, private_key_base64, signature_base64,
              timestamp_ms, is_current, created_at
        FROM signed_prekeys WHERE is_current = 0
        ORDER BY key_id DESC LIMIT 1;`,
    );
    if (row === null || row === undefined) return null;
    return rowToSigned(row);
  }

  async rotateSignedPrekey(newRecord: SignedPrekey): Promise<void> {
    const database = this.requireDb();
    // 원자적 회전:
    //   1. 기존 previous (is_current=0) 는 · 폐기 (rotate 호출 시 · 규약상 · 폐기)
    //   2. 기존 current (is_current=1) 는 · previous (is_current=0) 로 강등
    //   3. newRecord 는 · current (is_current=1) 로 삽입
    // 세 스텝 모두 · 하나의 · SQLite 트랜잭션 안 · 실패 시 · 롤백.
    const pub = toBase64(newRecord.publicKey);
    const priv = toBase64(newRecord.privateKey);
    const sig = toBase64(newRecord.signature);
    await this.withTxn(database, async () => {
      // 1. 이전 previous 폐기
      await database.runAsync(`DELETE FROM signed_prekeys WHERE is_current = 0;`);
      // 2. current → previous 강등 · newRecord 와 · 같은 id 라면 · 아래 REPLACE 로 · 덮여씀
      await database.runAsync(
        `UPDATE signed_prekeys SET is_current = 0 WHERE is_current = 1 AND key_id != ?;`,
        [newRecord.id],
      );
      // 3. newRecord 를 · current 로 · 삽입 (REPLACE · 같은 id 재사용 · rare 대응)
      await database.runAsync(
        `INSERT OR REPLACE INTO signed_prekeys
          (key_id, public_key_base64, private_key_base64, signature_base64,
           timestamp_ms, is_current, created_at)
          VALUES (?, ?, ?, ?, ?, 1, ?);`,
        [newRecord.id, pub, priv, sig, newRecord.timestamp, Date.now()],
      );
    });
  }

  // ─── One-time prekeys ───────────────────────────────────────────────────────

  async saveOneTimePrekeys(records: OneTimePrekey[]): Promise<void> {
    if (records.length === 0) return;
    const database = this.requireDb();
    const now = Date.now();
    // 인메모리 참조 구현과 · 동일 규약: 중복 id 는 · throw. 트랜잭션 안 · INSERT (
    // OR ABORT · SQLite 기본) → UNIQUE constraint 로 · throw → 트랜잭션 자동 롤백.
    await this.withTxn(database, async () => {
      for (const r of records) {
        const pub = toBase64(r.publicKey);
        const priv = toBase64(r.privateKey);
        try {
          await database.runAsync(
            `INSERT INTO one_time_prekeys
              (key_id, public_key_base64, private_key_base64, created_at)
              VALUES (?, ?, ?, ?);`,
            [r.id, pub, priv, now],
          );
        } catch (error) {
          const message = (error as Error).message ?? String(error);
          if (/UNIQUE|PRIMARY KEY|constraint/i.test(message)) {
            throw new Error(`SqlcipherPrekeyStore.saveOneTimePrekeys: duplicate id ${r.id}`);
          }
          throw error;
        }
      }
    });
  }

  async popOneTimePrekey(id: number): Promise<OneTimePrekey | null> {
    const database = this.requireDb();
    // 원자적 pop : SELECT + DELETE 를 · 하나의 SQLite 트랜잭션 안. SQLite 는 · 단일
    // connection · 직렬 실행이므로 · SELECT 로 · row 를 · 캡처하고 · 같은 id 에
    // DELETE 를 · 걸면 · 다른 async 태스크가 · 사이에 · 끼어들 수 없다 (JS 이벤트
    // 루프 · 단일 스레드 + expo-sqlite · 큐 직렬화). 트랜잭션은 · 실패 시 · 롤백
    // · 이미 · SELECT 로 · 읽은 · row 는 · 반환하지 않는다.
    let popped: OneTimePrekey | null = null;
    await this.withTxn(database, async () => {
      const row = await database.getFirstAsync<OneTimePrekeyRow>(
        `SELECT key_id, public_key_base64, private_key_base64, created_at
          FROM one_time_prekeys WHERE key_id = ?;`,
        [id],
      );
      if (row === null || row === undefined) return;
      const result = await database.runAsync(`DELETE FROM one_time_prekeys WHERE key_id = ?;`, [
        id,
      ]);
      // 방어적 · DELETE 가 · 실제로 · 삭제하지 못했으면 · 반환하지 않음.
      if (result.changes === 0) return;
      popped = rowToOneTime(row);
    });
    return popped;
  }

  async countAvailableOneTimePrekeys(): Promise<number> {
    const database = this.requireDb();
    const row = await database.getFirstAsync<{ count: number }>(
      `SELECT COUNT(*) AS count FROM one_time_prekeys;`,
    );
    return row?.count ?? 0;
  }

  async getNextOneTimePrekeyId(): Promise<number> {
    const database = this.requireDb();
    // 재고의 · 최대 id + 1. 재고가 · 비어도 · 마지막 · 사용됐던 id 를 · counter 테이블
    // 로 · 추적하는 · 대안은 · 후속 슬라이스. 현재는 · 인메모리 참조 구현과 · 대칭 규율
    // — 재고 전량 소진 후 · store 가 · 영속되면 · 이 함수는 · MAX(key_id) 를 · 알 수
    // 없어 · 1 부터 다시 시작 (재사용 회피는 · 서버측 unique constraint 로 · 최종 방어).
    const row = await database.getFirstAsync<{ max_id: number | null }>(
      `SELECT MAX(key_id) AS max_id FROM one_time_prekeys;`,
    );
    if (row === null || row === undefined || row.max_id === null) {
      return 1;
    }
    return row.max_id + 1;
  }
}

/**
 * Passphrase 파생 · top-level static import (`getPrekeyDbKey`). Hermes 는 · 동적
 * import (`await import(...)`) 를 · 안정적으로 · 지원하지 않아 · 이전 dynamic 형태에서
 * 부트가 · 무한 pending · 되었다 (실기기 검증 · 2026-07-21). Session/Message DB 는
 * 처음부터 · static · 사용 중이라 · 대칭 규율 회복.
 */
async function loadPrekeyDbKey(): Promise<Uint8Array> {
  return getPrekeyDbKey();
}

/**
 * open() 실패 · error 가 · SQLCipher · **key mismatch** 인지 · 판정.
 * `sqlcipher-session-store.ts::isSqlcipherKeyMismatch` · `normal-message-db.ts` 와
 * · 완전히 동일한 · error class 목록. 세 저장소 · 하나의 재설치 이벤트를 · 동일
 * 규율로 · 처리한다.
 */
function isSqlcipherKeyMismatch(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /file is not a database|not a database|SQLITE_NOTADB|hmac check failed|error decrypting|key verification failed/i.test(
    msg,
  );
}

/**
 * `SqlcipherPrekeyStore` 를 · open 시도 · **재설치/pm clear** 로 · 이전 봉인 파일이
 * 남은 경우엔 · 파일 삭제 후 · 새 store 로 · 1회 재오픈. 그 외 error 는 · 위로 rethrow
 * (SQLCipher 비활성 빌드는 · 상위 factory 가 · null 로 · 낮춰 · fail-close).
 *
 * ⚠️ key mismatch **이외** 의 · open 실패는 · 파일을 · 절대 삭제하지 않는다.
 * 데이터 조용한 파괴를 · 막기 위한 · 명시 규율 (session-store · message-db 대칭).
 *
 * @param encryptionKey - 32B derived master key · 내부에서 · 사본을 · 만들어 사용.
 *                        `undefined` 이면 · `getPrekeyDbKey()` 로 · 지연 파생.
 * @param dbName        - 파일 이름 · 기본 = `PREKEY_DB_NAME`.
 */
export async function openSqlcipherPrekeyStoreWithSelfHeal(
  encryptionKey?: Uint8Array,
  dbName: string = PREKEY_DB_NAME,
): Promise<SqlcipherPrekeyStore> {
  const store = new SqlcipherPrekeyStore(dbName, encryptionKey);
  try {
    await store.open();
    return store;
  } catch (err) {
    if (!isSqlcipherKeyMismatch(err)) {
      throw err;
    }
    console.warn(
      '[sqlcipher-prekey-store] SQLCipher HMAC mismatch · deleting stale DB · retrying',
      (err as Error).message ?? String(err),
    );
    try {
      await SQLiteModule.deleteDatabaseAsync(dbName);
    } catch (deleteErr) {
      console.warn(
        '[sqlcipher-prekey-store] delete of stale DB failed:',
        (deleteErr as Error).message ?? String(deleteErr),
      );
      throw err;
    }
    const fresh = new SqlcipherPrekeyStore(dbName, encryptionKey);
    await fresh.open();
    return fresh;
  }
}

/**
 * `SqlcipherPrekeyStore` 를 · self-heal + fail-close 로 · open. 성공 시 store ·
 * SQLCipher 미활성 등 · self-heal 로도 · 못 살리는 경우 · `null` (상위가 · InMemory
 * fallback 결정). `sqliteNormalMessageDaoIfEncrypted` 와 · 동일 · 규율.
 */
export async function sqlcipherPrekeyStoreIfEncrypted(): Promise<PrekeyStore | null> {
  try {
    return await openSqlcipherPrekeyStoreWithSelfHeal();
  } catch {
    return null;
  }
}

/**
 * Logout · DB 파일 삭제. `crypto-store.reset()` 이 · master key 를 · 지운 뒤 ·
 * 파일 자체도 · 남기지 않기 위해 · 여기서 · 명시적으로 · 삭제. Best-effort — 파일
 * 부재 · handle 열림 등은 · silent.
 */
export async function deletePrekeyDatabase(): Promise<void> {
  try {
    await SQLiteModule.deleteDatabaseAsync(PREKEY_DB_NAME);
  } catch {
    // best-effort
  }
}
