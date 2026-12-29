import type * as SQLite from 'expo-sqlite';

import { conversationSummarySchema, type ConversationSummary } from '@/api/schemas/conversations';

import { getSecretDatabase, withSecretDbTransaction } from './secret-message-db';

/**
 * Local persistence for the **채팅 목록**(`GET /conversations`) — 오프라인·콜드스타트
 * 에서 서버가 안 닿을 때 목록이 통째로 비지 않도록 하는 읽기 캐시.
 *
 * `normal-message-store.ts` 와 같은 규율:
 *   • 검증된 `ConversationSummary` JSON 을 통째로 담고(스키마 진화에 유연), 로드 시
 *     per-item zod 재검증으로 깨진 row 를 걸러낸다.
 *   • 같은 SQLCipher `binu-secret.db` 안의 `conversations_cache` 테이블에만 저장 —
 *     제목·마지막 미리보기 같은 평문 메타가 비암호 디스크에 닿지 않는다. SQLCipher
 *     비활성 빌드에선 in-memory 로 fail-close.
 *   • logout 시 `purgeSecretPersistence` 가 rows + DB 파일 + 키를 전량 소거.
 *
 * **비밀방 제외**: 비밀·비밀단체 방(type secret / secret_group)은 무저장 철학을 지켜
 * 디스크 캐시에 넣지 않는다(`persistableConversations`). 오프라인에서는 일반 대화만
 * 목록에 뜨고, 비밀방은 온라인 라이브에서만 보인다.
 *
 * 목록은 서버가 전체 스냅샷(`GET /conversations`)으로 내려주므로 저장 시맨틱은
 * 메시지 캐시보다 단순하다 — per-room upsert 가 아니라 스냅샷 통째 교체(`replaceAll`).
 * 이래야 서버에서 사라진 방이 캐시에 부활하지 않는다.
 */
export interface ConversationCacheRow {
  conversation_id: string;
  type: string;
  /** 서버 last_message_at ISO — 로드 정렬 키(최근 우선). */
  last_message_at: string | null;
  /** 검증된 `ConversationSummary` 의 JSON 직렬화 전문. */
  payload_json: string;
}

export function conversationToRow(summary: ConversationSummary): ConversationCacheRow {
  return {
    conversation_id: summary.conversation_id,
    type: summary.type,
    last_message_at: summary.last_message_at ?? null,
    payload_json: JSON.stringify(summary),
  };
}

/** Row → wire 재파싱. 깨진 JSON / 스키마 불일치 row 는 null (로드에서 drop). */
export function rowToConversation(row: ConversationCacheRow): ConversationSummary | null {
  try {
    const parsed = conversationSummarySchema.safeParse(JSON.parse(row.payload_json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * 캐시 대상 필터 — 비밀·비밀단체 방은 무저장 철학상 디스크에 남기지 않는다.
 * (`toConversationRow` 의 분류와 동일: type 을 소문자로 비교.)
 */
export function persistableConversations(summaries: ConversationSummary[]): ConversationSummary[] {
  return summaries.filter((s) => {
    const type = s.type.toLowerCase();
    return type !== 'secret' && type !== 'secret_group';
  });
}

export interface ConversationsCacheStore {
  /** 목록 스냅샷 통째 교체 — 서버가 정본. 빈 배열이면 캐시가 비워진다. */
  replaceAll(summaries: ConversationSummary[]): Promise<void>;
  /** 캐시된 목록 로드 (최근 우선). 깨진 row 는 조용히 drop. */
  loadAll(): Promise<ConversationSummary[]>;
  /** 전체 캐시 제거 — logout. */
  clearAll(): Promise<void>;
}

/** ISO 문자열 최근 우선 정렬 (null 은 뒤로). */
function byRecent(a: ConversationSummary, b: ConversationSummary): number {
  const at = a.last_message_at ?? '';
  const bt = b.last_message_at ?? '';
  if (at === bt) return 0;
  if (at === '') return 1;
  if (bt === '') return -1;
  return at < bt ? 1 : -1;
}

/** In-memory fallback — SQLCipher 비활성 빌드 · 테스트에서 사용. */
export class InMemoryConversationsCacheStore implements ConversationsCacheStore {
  private rows: ConversationCacheRow[] = [];

  async replaceAll(summaries: ConversationSummary[]): Promise<void> {
    this.rows = summaries.map(conversationToRow);
  }

  async loadAll(): Promise<ConversationSummary[]> {
    return this.rows
      .map(rowToConversation)
      .filter((s): s is ConversationSummary => s !== null)
      .sort(byRecent);
  }

  async clearAll(): Promise<void> {
    this.rows = [];
  }
}

/**
 * SQLCipher-backed 저장소. `getSecretDatabase()` 의 공유 handle 사용 (message store
 * 들과 파일 공유, `conversations_cache` 테이블만 별도). open 실패 시 factory 가
 * in-memory 로 fail-close 한다.
 */
export class SqliteConversationsCacheStore implements ConversationsCacheStore {
  ensureReady(): Promise<SQLite.SQLiteDatabase> {
    return getSecretDatabase();
  }

  private db(): Promise<SQLite.SQLiteDatabase> {
    return getSecretDatabase();
  }

  async replaceAll(summaries: ConversationSummary[]): Promise<void> {
    // 스냅샷 교체는 원자적으로 — 중간 crash 로 반쯤 지워진 목록이 남지 않게 한다.
    // exclusive 트랜잭션은 쓰지 않는다(키 없는 새 커넥션 → 통째 실패):
    // `withSecretDbTransaction` 주석 참고.
    await withSecretDbTransaction(async (txn) => {
      await txn.runAsync(`DELETE FROM conversations_cache;`);
      for (const summary of summaries) {
        const row = conversationToRow(summary);
        await txn.runAsync(
          `INSERT OR REPLACE INTO conversations_cache
            (conversation_id, type, last_message_at, payload_json)
            VALUES (?, ?, ?, ?);`,
          [row.conversation_id, row.type, row.last_message_at, row.payload_json],
        );
      }
    });
  }

  async loadAll(): Promise<ConversationSummary[]> {
    const database = await this.db();
    const rows = await database.getAllAsync<ConversationCacheRow>(
      `SELECT conversation_id, type, last_message_at, payload_json
        FROM conversations_cache
        ORDER BY CASE WHEN last_message_at IS NULL THEN 1 ELSE 0 END, last_message_at DESC;`,
    );
    return rows.map(rowToConversation).filter((s): s is ConversationSummary => s !== null);
  }

  async clearAll(): Promise<void> {
    const database = await this.db();
    await database.runAsync(`DELETE FROM conversations_cache;`);
  }
}

export type ConversationsCacheFactory = () => Promise<ConversationsCacheStore | null>;

/**
 * Fail-closed 선택기 — SQLCipher 가 살아있으면 그것으로, 아니면 in-memory.
 * 평문 메타가 비암호 디스크 파일에 떨어지는 일은 없다.
 */
export class FailClosedConversationsCacheStore implements ConversationsCacheStore {
  private resolved: Promise<ConversationsCacheStore> | null = null;

  constructor(
    private readonly tryEncrypted: ConversationsCacheFactory,
    private readonly fallback: ConversationsCacheStore = new InMemoryConversationsCacheStore(),
  ) {}

  private resolve(): Promise<ConversationsCacheStore> {
    if (this.resolved === null) {
      this.resolved = this.tryEncrypted()
        .then((store) => store ?? this.fallback)
        .catch(() => this.fallback);
    }
    return this.resolved;
  }

  async replaceAll(summaries: ConversationSummary[]): Promise<void> {
    return (await this.resolve()).replaceAll(summaries);
  }

  async loadAll(): Promise<ConversationSummary[]> {
    return (await this.resolve()).loadAll();
  }

  async clearAll(): Promise<void> {
    return (await this.resolve()).clearAll();
  }
}

/** SQLCipher active 일 때만 실제 저장소, 아니면 null (fail-close 진입점). */
export async function sqliteConversationsCacheIfEncrypted(): Promise<ConversationsCacheStore | null> {
  const store = new SqliteConversationsCacheStore();
  try {
    await store.ensureReady();
    return store;
  } catch {
    return null;
  }
}

/** 앱 전역 싱글턴 — message store 들과 동일 패턴. */
export const conversationsCacheStore: ConversationsCacheStore =
  new FailClosedConversationsCacheStore(sqliteConversationsCacheIfEncrypted);

/**
 * Fire-and-forget write-through — 캐시 쓰기는 UI 흐름을 절대 깨지 않는다.
 * 비밀방은 여기서 걸러진다(`persistableConversations`).
 */
export function persistConversationsSnapshot(summaries: ConversationSummary[]): void {
  const persistable = persistableConversations(summaries);
  void conversationsCacheStore.replaceAll(persistable).catch((err: unknown) => {
    // ⚠️ release 에서도 남긴다. 이 저장이 실패하면 **오프라인에서 채팅 목록이 통째로
    // 빈다** — 화면에는 "네트워크에 연결되어 있지 않아요" 만 뜨고 왜 저장본이 없는지는
    // 아무 데도 안 남아 원인 추적이 불가능하다(2026-07-28).
    // eslint-disable-next-line no-console
    console.warn(
      `[conversations-cache] 저장 실패 · ${persistable.length}건:`,
      (err as Error)?.message ?? err,
    );
  });
}
