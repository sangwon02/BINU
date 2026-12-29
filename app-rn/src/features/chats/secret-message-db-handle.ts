/**
 * 비밀 메시지 SQLCipher 파일의 **단일 커넥션**. 참조 카운트로 수명 관리.
 *
 * ## 왜 이게 필요했나 (2026-08-06 실기기)
 *
 * 비밀 1:1 DAO 와 비밀 그룹 DAO 는 같은 파일(`binu-secret-signal-messages.db`)을
 * 쓴다. 지금까지 두 DAO 는 각자 `SQLite.openDatabaseAsync(같은 이름)` 을 불렀고,
 * 코드 주석은 "커넥션은 별도" 라고 적혀 있었다. **그 전제가 틀렸다.**
 * expo-sqlite 는 같은 경로에 대해 네이티브 커넥션을 캐시해 재사용한다. 즉 두
 * DAO 는 하나의 네이티브 핸들을 공유한다.
 *
 * 그래서 이런 일이 벌어졌다:
 *
 *   1. 1:1 DAO 가 열고 `PRAGMA key` 를 걸어 정상 동작
 *   2. 그룹 DAO 가 **다시** 열림 → 같은 네이티브 핸들을 받음
 *   3. 이미 키가 걸려 사용 중인 커넥션에 `PRAGMA key` 재적용 → 실패
 *   4. 실패 경로가 `closeAsync()` 를 호출 → **1:1 DAO 가 쓰던 핸들이 닫힘**
 *   5. 이후 모든 쿼리가 `prepareAsync → NullPointerException` · 앱 재시작 전까지 영구
 *
 * 두 번째 bind 는 개발 중 Fast Refresh 로도 나지만, **계정 전환(재로그인)** 이라는
 * 실사용 경로에서도 똑같이 난다 (`username` 이 바뀌면 bind effect 가 다시 돈다).
 * 그래서 dev 전용 문제가 아니다.
 *
 * ## 계약
 *
 *   - `acquireSecretMessageDb` 는 파일당 **한 번만** 실제로 연다. 두 번째부터는
 *     같은 핸들을 돌려주고 참조 카운트만 올린다 (`PRAGMA key` 재적용 없음).
 *   - `releaseSecretMessageDb` 는 마지막 참조가 놓일 때만 실제로 닫는다.
 *   - 열기 도중 실패하면 우리가 연 경우에만 닫는다. 남의 핸들은 절대 닫지 않는다.
 *   - 동시 호출은 `opening` 프로미스로 합류시켜 중복 열기를 막는다.
 *
 * 보안 게이트는 그대로다 — SQLCipher 활성 확인, 키 검증(sqlite_master 읽기),
 * 스키마 버전 게이트 모두 최초 열기 때 수행하고, 하나라도 실패하면 열지 않는다.
 */

import * as SQLite from 'expo-sqlite';

import { toBase64 } from '@/crypto/encoding';

interface HandleEntry {
  db: SQLite.SQLiteDatabase | null;
  refCount: number;
  opening: Promise<SQLite.SQLiteDatabase> | null;
  /** 최초 열기 때 확정된 스키마 버전. 두 번째 acquire 의 기대값과 대조한다. */
  version: number;
}

const handles = new Map<string, HandleEntry>();

function entryFor(dbName: string): HandleEntry {
  const existing = handles.get(dbName);
  if (existing !== undefined) return existing;
  const created: HandleEntry = { db: null, refCount: 0, opening: null, version: 0 };
  handles.set(dbName, created);
  return created;
}

function pragmaKeyLiteral(encryptionKey: Uint8Array, label: string): string {
  if (encryptionKey.length === 0) {
    throw new Error(`${label}: empty encryption key`);
  }
  return `'${toBase64(encryptionKey)}'`;
}

export interface AcquireSecretMessageDbParams {
  dbName: string;
  encryptionKey: Uint8Array;
  /** 오류 메시지 접두 · 어느 DAO 가 열려다 실패했는지 로그에서 구분. */
  label: string;
  /** 이 DAO 가 요구하는 스키마 버전. 파일이 다른 버전이면 열지 않는다. */
  expectedVersion: number;
  /** 최초 열기 때 실행할 `CREATE TABLE IF NOT EXISTS` 등. add-only 여야 한다. */
  createSchema: (db: SQLite.SQLiteDatabase) => Promise<void>;
}

/**
 * 공유 핸들 획득. 이미 열려 있으면 그대로 돌려주고 참조만 +1.
 *
 * 이미 열린 핸들에는 **키를 다시 걸지 않는다** — 사용 중인 SQLCipher 커넥션에
 * `PRAGMA key` 를 재적용하면 실패하고, 그 실패 처리가 남의 핸들을 닫아 버린다.
 * 처음 연 쪽이 이미 같은 키(`getSecretSignalMessageDbKey`)로 열었으므로 재적용은
 * 애초에 필요가 없다.
 *
 * 다만 스키마는 매번 확인한다. 두 DAO 의 테이블은 서로 다르고, 늦게 붙는 쪽의
 * 테이블은 그때 만들어져야 하기 때문이다 (`CREATE TABLE IF NOT EXISTS`).
 */
export async function acquireSecretMessageDb(
  params: AcquireSecretMessageDbParams,
): Promise<SQLite.SQLiteDatabase> {
  const entry = entryFor(params.dbName);

  if (entry.db !== null) {
    if (entry.version !== params.expectedVersion) {
      throw new Error(
        `${params.label}: schema version mismatch (open=${entry.version}, expected=${params.expectedVersion}) — DB must be recreated`,
      );
    }
    await params.createSchema(entry.db);
    entry.refCount += 1;
    return entry.db;
  }

  if (entry.opening !== null) {
    const db = await entry.opening;
    await params.createSchema(db);
    entry.refCount += 1;
    return db;
  }

  const opening = openFresh(params);
  entry.opening = opening;
  try {
    const db = await opening;
    entry.db = db;
    entry.version = params.expectedVersion;
    entry.refCount = 1;
    return db;
  } finally {
    entry.opening = null;
  }
}

/** 실제 열기 · 보안 게이트 전량 통과해야 핸들을 돌려준다. */
async function openFresh(params: AcquireSecretMessageDbParams): Promise<SQLite.SQLiteDatabase> {
  const database = await SQLite.openDatabaseAsync(params.dbName);
  try {
    await database.execAsync(
      `PRAGMA key = ${pragmaKeyLiteral(params.encryptionKey, params.label)};`,
    );

    const cipher = await database.getFirstAsync<{ cipher_version: string | null }>(
      'PRAGMA cipher_version;',
    );
    if (!cipher || !cipher.cipher_version) {
      throw new Error(`${params.label}: SQLCipher inactive — refusing to persist to plaintext DB`);
    }

    // 키가 맞는지는 실제로 읽어 봐야 안다 — 틀린 키로도 열기 자체는 성공한다.
    try {
      await database.getAllAsync('SELECT name FROM sqlite_master WHERE type = ?', ['table']);
    } catch (error) {
      throw new Error(`${params.label}: key verification failed — ${(error as Error).message}`);
    }

    const versionRow = await database.getFirstAsync<{ user_version: number }>(
      'PRAGMA user_version;',
    );
    const currentVersion = versionRow?.user_version ?? 0;
    if (currentVersion !== 0 && currentVersion !== params.expectedVersion) {
      throw new Error(
        `${params.label}: schema version mismatch (found=${currentVersion}, expected=${params.expectedVersion}) — DB must be recreated`,
      );
    }

    await params.createSchema(database);
    if (currentVersion === 0) {
      await database.execAsync(`PRAGMA user_version = ${params.expectedVersion};`);
    }
    return database;
  } catch (error) {
    // 여기서 닫는 건 안전하다 — 이 경로는 우리가 처음 연 경우뿐이다.
    try {
      await database.closeAsync();
    } catch {
      // best-effort
    }
    throw error;
  }
}

/**
 * 참조 반납. 마지막 참조일 때만 실제로 닫는다.
 *
 * 한쪽 DAO 의 `close()` 가 다른 쪽이 쓰던 커넥션을 끊지 못하게 하는 것이 이
 * 함수의 존재 이유다.
 */
export async function releaseSecretMessageDb(dbName: string): Promise<void> {
  const entry = handles.get(dbName);
  if (entry === undefined || entry.db === null) return;
  entry.refCount -= 1;
  if (entry.refCount > 0) return;
  const db = entry.db;
  entry.db = null;
  entry.refCount = 0;
  entry.version = 0;
  await db.closeAsync();
}

/**
 * 참조와 무관하게 강제로 닫는다. 파일 자체를 지우기 직전에만 쓴다
 * (`deleteDatabaseAsync` 는 열린 파일에 대해 실패하거나 핸들을 무효화한다).
 */
export async function forceCloseSecretMessageDb(dbName: string): Promise<void> {
  const entry = handles.get(dbName);
  if (entry === undefined) return;
  const db = entry.db;
  entry.db = null;
  entry.refCount = 0;
  entry.version = 0;
  entry.opening = null;
  if (db === null) return;
  try {
    await db.closeAsync();
  } catch {
    // best-effort — 이미 닫혔을 수 있다.
  }
}

/** 테스트 격리 · 모듈 전역 상태 리셋. 실제로 닫지는 않는다. */
export function resetSecretMessageDbHandles(): void {
  handles.clear();
}

/** 진단용 · 현재 참조 수. */
export function secretMessageDbRefCount(dbName: string): number {
  return handles.get(dbName)?.refCount ?? 0;
}
