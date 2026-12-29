/**
 * SecretGroupMessageDao · 비밀 그룹 로컬 암호문 저장소
 *
 * 새 `sg_e_` 메시지는 공개 epoch 헤더와 함께 저장하고, 수신자별 `K_msg` 및 새 저장
 * nonce로 본문을 AES-256-GCM 재봉인한다. 이전 GroupKAuthor 레코드는 기존 설치의
 * 데이터를 읽기 위한 호환 경로로만 유지한다.
 *
 * ## 왜 별도 DAO 인가
 *
 * 1:1 `SqliteSecretSignalMessageDao` 는 · `(authorId, peerId)` 축의 K_author 를
 * 사용. `peerId` 는 · `deriveKAuthorPeerId(authorId, conversationId, selfUserId)`
 * 로 · UI 축 → K_author 축 변환. 그룹은 · `(groupId, authorId)` 축 직접 사용
 * (`GroupKAuthor` 는 · mint 시점부터 · group + author 단위 발급). 시그니처가 · 다르
 * 므로 · lookup 콜백도 · 다르고 · DAO 클래스도 · 별도.
 *
 * ## 물리 저장소 선택 · Option (a) · 같은 파일 다른 테이블
 *
 * DB 파일은 · 비밀 1:1 이 이미 쓰는 `binu-secret-signal-messages.db` 를 · 공유
 * (`SECRET_SIGNAL_MESSAGE_DB_NAME`). HKDF 키도 · `getSecretSignalMessageDbKey` 재
 * 사용. 이유:
 *   - 비밀 데이터 · 물리 · 단일 저장소 → signOut · BG 30s flush · 방 폭파 ·
 *     `purgeSecretPersistence` 등 · 라이프사이클 hook · 재배선 불필요.
 *   - 자기 · 로그아웃 · 재설치 시 · 파일 하나만 지우면 · 두 종류 모두 · 잔존 zero.
 *   - `secret-signal-message-db.ts::sqliteSecretSignalMessageDaoIfEncrypted` 의
 *     · self-heal (schema 버전 mismatch · key mismatch → 파일 삭제) 이 · 두 DAO
 *     의 · rows 를 · 동시에 · 정리 · 각자 개별 heal 불필요.
 *
 * ## 커넥션 · 1:1 DAO 와 공유 (2026-08-06 수정)
 *
 * 예전 이 자리에는 "이 DAO 는 자기 openDatabaseAsync 를 별도로 호출한다 · 커넥션
 * 분리" 라고 적혀 있었다. **틀린 전제였다.** expo-sqlite 는 같은 경로에 대해
 * 네이티브 커넥션을 캐시해 재사용하므로 두 DAO 는 처음부터 하나의 핸들을
 * 공유하고 있었고, 한쪽 open 실패 경로의 `closeAsync()` 가 다른 쪽이 쓰던 핸들을
 * 닫아 이후 모든 쿼리가 `prepareAsync → NullPointerException` 으로 죽었다.
 * 지금은 `secret-message-db-handle.ts` 가 파일당 한 커넥션을 참조 카운트로
 * 관리한다 (전말은 그 파일 주석).
 *
 * ## 스키마 버전 · 유지 (2)
 *
 * `secret-signal-message-db.ts` 의 · `SCHEMA_VERSION=2` 를 · 그대로 · 존중 · 이
 * DAO 의 · open() 은 · user_version 을 · 읽어 · 0 또는 2 만 허용 (2 는 1:1 이
 * 이미 · 세팅한 값) · 3 으로 · bump 하면 · 1:1 DAO 의 · self-heal 이 · 파일 전체
 * 를 · wipe 하므로 · 1:1 rows 소실. 새 테이블 · 컬럼 확장은 · schema bump 없이 ·
 * `CREATE TABLE IF NOT EXISTS` 로 · 추가 (add-only) · 향후 · migration 전략은 ·
 * 두 DAO 를 · 함께 · 재설계할 때 · 별도 · 도입.
 *
 * ## 저장 · 조회 시맨틱
 *
 * - **저장**: caller 는 · `NormalGroupMessage { bodyText, senderId, groupId, ... }`
 *   를 · `insertMessage` 로 넘긴다. DAO 는 · `senderId` 를 · `authorId` 로 삼아
 *   · GroupKAuthor 세션 스토어에서 · `(groupId, authorId)` 로 · K_author lookup.
 *   미획득 시 · caller 에게 · 명시적 `SecretGroupInsertError` throw · caller 는
 *   · pending queue 에 · 이미 · enqueue 된 상태 (자동) · 다음 · flush 에서 재시도.
 * - **조회**: row 를 · K_author 로 · 복호 · 없으면 · `lockedByAuthorId` 필드 세팅
 *   후 · 반환 (bodyText = null). UI 는 · 이 필드를 · 감지해 · "잠김" 표시.
 *
 * ## Schema
 *
 * `secret_group_messages` 테이블 · body 는 · 3-tuple (ciphertext_kauthor · nonce
 * _kauthor · author_user_id) 로 · 봉인. `body_text` 는 · media-only · 시스템 메시
 * 지 (미봉인 case) 만 사용. `group_id` · `timestamp` 인덱스 · `author_user_id`
 * 인덱스 (K_author flush 시 · author 축 스캔용).
 */

import * as SQLite from 'expo-sqlite';

import { getSecretSignalMessageDbKey } from '@/crypto/normal/keys/passphrase';
import { aeadDecrypt, aeadEncrypt } from '@/crypto/normal/primitives/aead';
import { randomBytes } from '@/crypto/normal/primitives/random';

import type { GroupId } from '@/features/module/option-b/group-kauthor-session-store';
import type { AuthorId } from '@/features/module/option-b/types';

import {
  InMemoryNormalGroupMessageDao,
  type NormalGroupMessage,
  type NormalGroupMessageDao,
  type NormalGroupMessageStatus,
  type NormalGroupMetaInput,
  type NormalGroupSummary,
} from './normal-group-message-db';
import {
  acquireSecretMessageDb,
  forceCloseSecretMessageDb,
  releaseSecretMessageDb,
} from './secret-message-db-handle';
import { isOlderThanCursor, UNSENT_STATUSES, type MessageCursor } from './message-page';
import { SCHEMA_VERSION, SECRET_SIGNAL_MESSAGE_DB_NAME } from './secret-signal-message-db';
import { restoreGroupEpochHeader, type StoredGroupEpochHeader } from './epoch/group-epoch-chat';
import type { GroupMessageHeader, SealedBytes } from '@/crypto/secret-epoch';

/**
 * K_author 조회 콜백 · (groupId, authorId) 로 32B 반환 · 미획득 시 null.
 *
 * DAO 는 · GroupKAuthor 세션 스토어를 · 직접 import 하지 않는다 (테스트 격리 ·
 * 순환 참조 회피). caller (bootstrap layer) 가 · `useGroupKAuthorSessionStore
 * .getState().peek(groupId, authorId)?.bytes ?? null` 을 · 함수로 감싸 · 주입.
 */
export interface GroupKAuthorLookup {
  (groupId: GroupId, authorId: AuthorId): Uint8Array | null;
}

export interface GroupEpochLocalCrypto {
  sealLocal(header: GroupMessageHeader, body: Uint8Array): Promise<SealedBytes>;
  openLocal(header: GroupMessageHeader, record: SealedBytes): Promise<Uint8Array>;
}

/**
 * 저장 실패 사유 · caller 는 이 kind 로 판정 · pending queue 는 · DAO 안에서
 * 자동 enqueue 되므로 · caller 는 · 예외를 catch 해서 · UX 만 결정 (예: 자기
 * K_author 미획득이면 · 모듈 재부착 안내).
 */
export type SecretGroupInsertErrorKind = 'kauthor_missing_self' | 'kauthor_missing_remote';

export class SecretGroupInsertError extends Error {
  readonly kind: SecretGroupInsertErrorKind;
  readonly groupId: GroupId;
  readonly authorId: AuthorId;
  readonly messageId: string;

  constructor(
    kind: SecretGroupInsertErrorKind,
    params: { groupId: GroupId; authorId: AuthorId; messageId: string },
    detail?: string,
  ) {
    super(
      `SecretGroupInsertError(${kind}) group=${params.groupId} author=${params.authorId}` +
        (detail !== undefined ? `: ${detail}` : ''),
    );
    this.name = 'SecretGroupInsertError';
    this.kind = kind;
    this.groupId = params.groupId;
    this.authorId = params.authorId;
    this.messageId = params.messageId;
  }
}

/**
 * Pending 큐 · 상대 메시지 저장 시 · K_author 미획득이면 · DAO 가 · 이 큐에 넣고
 * · 세션 스토어가 · K_author 를 · 획득한 뒤 · `flushPendingForAuthor` 를 · 호출.
 *
 * 큐 자체는 · DAO 인스턴스 안 · RAM 으로 · 보관. 앱 재시작 시 · 소실되지만 ·
 * 이 · 시나리오는 · F5-recipient 방어 관점에서 · 정상 (평문이 · 어디에도 · 남지
 * 않는다). Signal 파이프라인이 · 서버에서 · 재수신하는 경로로 · 회복.
 */
export interface PendingSecretGroupInsert {
  message: NormalGroupMessage;
  /** RAM 안에 · 최소한만 · 유지. caller 가 · zero out 하지 않도록 · 사본 소유. */
  plaintextBody: Uint8Array;
  enqueuedAt: number;
}

/**
 * SecretGroupMessageDao · `NormalGroupMessageDao` 계약을 · 그대로 · 상속 (store
 * 재사용) · 확장으로 · pending queue · updateMessageBody 를 · 추가.
 *
 * ## 메타 · read 는 · no-op · summary 는 최근 활동 시각만
 *
 * `upsertGroupMeta` · `markGroupRead` · `deleteGroup` · 등 · 메타 관련 · 계약은 · 정상
 * 그룹 store (`useNormalGroupStore`) 가 · 여전히 · 정본. 이 DAO 는 · 메시지만 담당.
 *
 * `loadAllGroupSummaries` 는 **방별 마지막 메시지 시각만** 준다 (이름 · 방장 · 멤버 ·
 * 미리보기는 비운다). 예전엔 빈 배열이었는데, 목록이 비밀 단톡의 최근 시각을 바로 이
 * store 의 요약에서 읽어서(`use-local-last-activity` · `overlayLocalGroupActivity`) 비밀
 * 단톡은 새 메시지가 와도 목록 시각 · 순서가 나감/초대 같은 서버 사건 때만 움직였다
 * (2026-10-21 · 5대 QA). 이 store 는 정상 그룹 store 와 별개 인스턴스라 메타를 오염시키지 않는다.
 */
export interface SecretGroupMessageDao extends NormalGroupMessageDao {
  /**
   * K_author 재획득 후 · 대기 메시지 재시도. 성공 개수 반환. 여전히 미획득이거나
   * · 저장 자체 실패는 · 큐에 · 남긴 채 · skip.
   */
  flushPendingForAuthor(groupId: GroupId, authorId: AuthorId): Promise<number>;

  /** 진단 · UI badge 용 · 특정 (group, author) 의 · pending 개수. */
  pendingCountForAuthor(groupId: GroupId, authorId: AuthorId): number;

  /** 전체 pending queue · 로그아웃 시 · plaintext 사본 zeroize. */
  clearPending(): void;

  /**
   * K_author 로 · 재봉인된 · 새 ciphertext + nonce 로 · 기존 row 를 · 교체.
   * 수정 (edit) 시맨틱 · caller (UI) 가 · plaintext → K_author 봉인 → 이 · 메서드
   * 로 · 저장. body_text 는 · NULL 로 · 강제 (봉인된 · 메시지 규율 유지).
   * 존재하지 않는 messageId 는 · idempotent · no-op.
   */
  updateMessageBody(
    messageId: string,
    newCiphertext: Uint8Array,
    newNonce: Uint8Array,
  ): Promise<void>;
}

// ─── SQL DDL ────────────────────────────────────────────────────────

const CREATE_MESSAGES = `CREATE TABLE IF NOT EXISTS secret_group_messages (
  message_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  author_user_id TEXT NOT NULL,
  ciphertext_kauthor BLOB,
  nonce_kauthor BLOB,
  body_text TEXT,
  timestamp INTEGER NOT NULL,
  status TEXT NOT NULL,
  error_message TEXT,
  sender_chain_message_number INTEGER,
  media_attachment_id TEXT,
  media_content_type TEXT,
  media_original_size INTEGER,
  epoch_header TEXT,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);`;

const CREATE_GROUP_INDEX = `CREATE INDEX IF NOT EXISTS idx_secret_group_messages_group
  ON secret_group_messages(group_id, timestamp DESC);`;

const CREATE_AUTHOR_INDEX = `CREATE INDEX IF NOT EXISTS idx_secret_group_messages_author
  ON secret_group_messages(author_user_id);`;

/**
 * 1:1 `SqliteSecretSignalMessageDao` 가 이 **같은 파일**에 세팅해 둔 `PRAGMA
 * user_version` 을 그대로 존중한다. 이 DAO 는 bump 하지 않는다 — 1:1 self-heal 이
 * mismatch 를 보면 파일 전체를 wipe 해서 1:1 rows 까지 날아간다.
 *
 * ⚠️ **숫자를 복사해 두면 안 된다.** 예전에는 여기 `2` 가 박혀 있었는데 1:1 쪽이
 * 3 으로 올라가면서 갈렸고, 그때부터 **두 DAO 가 서로의 DB 를 번갈아 지웠다** —
 * 그룹 DAO 는 "open=3, expected=2 · 너무 새롭다" 며 지우고, 9초 뒤 1:1 DAO 는
 * "open=2, expected=3 · 너무 낡았다" 며 또 지운다. 앱을 켤 때마다 반복되어 비밀채팅
 * 기록이 전부 사라졌다 (2026-09-02 갤럭시 노트8 실측). 그래서 1:1 의 상수를 그대로
 * 가져다 쓴다 — 한 파일에 두 주인이 있는 이상, 버전은 한 곳에만 있어야 한다.
 */
export const SECRET_GROUP_EXPECTED_SCHEMA_VERSION = SCHEMA_VERSION;

/** 파일 안에서 쓰던 이름 — 위 export 의 별칭이다. */
const EXPECTED_SCHEMA_VERSION = SECRET_GROUP_EXPECTED_SCHEMA_VERSION;

interface SecretGroupMessageRow {
  message_id: string;
  group_id: string;
  sender_id: string;
  author_user_id: string;
  ciphertext_kauthor: Uint8Array | null;
  nonce_kauthor: Uint8Array | null;
  body_text: string | null;
  timestamp: number;
  status: string;
  error_message: string | null;
  sender_chain_message_number: number | null;
  media_attachment_id: string | null;
  media_content_type: string | null;
  media_original_size: number | null;
  epoch_header: string | null;
}

/**
 * AAD · `${groupId}|${authorId}|${messageId}` · row 를 · 다른 그룹 · 다른 작성자
 * · 다른 messageId 로 · replay/cut-paste 하지 못하도록 · 봉인 대상 컨텍스트를 ·
 * 인증 데이터로 · 얹는다. Nonce 는 · 봉인마다 · TRNG(12).
 */
function buildAad(groupId: GroupId, authorId: AuthorId, messageId: string): Uint8Array {
  return new TextEncoder().encode(`${groupId}|${authorId}|${messageId}`);
}

// ─── SQLite backend ─────────────────────────────────────────────────

/**
 * SQLCipher + K_author 이중 봉인 DAO (그룹 축).
 *
 * 저장 흐름:
 *   1. caller 가 · `NormalGroupMessage { bodyText, senderId, groupId, ... }` 넘김
 *   2. author = senderId · lookupKAuthor(groupId, author)
 *   3. K_author 있음 → AES-256-GCM (nonce=TRNG(12), aad=groupId|author|messageId)
 *      · ciphertext + tag 를 · BLOB 컬럼 · body_text 는 NULL
 *   4. K_author 없음 → **self·remote 구분 없이** pending queue 에 enqueue 한 뒤
 *      `kind` 만 갈라서 throw:
 *        · author == selfUserId → `kauthor_missing_self`
 *        · author != selfUserId → `kauthor_missing_remote`
 *      caller 는 예외를 catch 해서 UX 결정만 한다.
 *      (2026-09-27 정정: 예전 주석은 self 를 "throw 만" 한다고 적었는데 코드는
 *       그때도 enqueue 하고 있었다 — 아래 `flushPendingForAuthor` 참고)
 *   5. bodyText === null (media-only · 시스템) 인 경우 · 봉인 skip · body_text NULL
 *
 * 조회 흐름:
 *   1. row load
 *   2. ciphertext_kauthor NULL 이고 body_text NULL → media-only · bodyText=null 반환
 *   3. ciphertext_kauthor 있음 → K_author lookup
 *        · 있음 → 복호 · 성공하면 bodyText=plaintext string · 실패하면 잠금 반환
 *        · 없음 → `lockedByAuthorId=author_user_id` 세팅 · bodyText=null 반환
 *
 * ## 메타 · 요약 · 읽음
 *
 * `NormalGroupMessageDao` 계약 준수용 · no-op. 정상 그룹 store 가 · 여전히
 * 정본 (그룹 name · owner · member 목록 · 읽음 상태). 이 DAO 는 · 메시지만.
 */
/** 비밀 단톡 요약 — 마지막 메시지 시각만 싣는다 (메타는 정상 그룹 store 가 정본). */
function activitySummary(groupId: string, lastMessageAt: number): NormalGroupSummary {
  return {
    groupId,
    groupName: null,
    ownerId: '',
    memberIds: [],
    lastMessagePreview: null,
    lastMessageAt,
    unreadCount: 0,
  };
}

export class SqliteSecretGroupMessageDao implements SecretGroupMessageDao {
  private db: SQLite.SQLiteDatabase | null = null;
  private readonly encryptionKey: Uint8Array | null;
  private readonly ownKey: boolean;
  private readonly selfUserId: AuthorId;
  private readonly lookupKAuthor: GroupKAuthorLookup;
  private readonly epochCrypto?: GroupEpochLocalCrypto;
  /** Pending 큐 축 · `${groupId}|${authorId}` 키 · flush 시 · (group, author) 쌍으로 · 재시도. */
  private readonly pending = new Map<string, PendingSecretGroupInsert[]>();

  constructor(params: {
    dbName?: string;
    encryptionKey?: Uint8Array;
    selfUserId: AuthorId;
    lookupKAuthor: GroupKAuthorLookup;
    epochCrypto?: GroupEpochLocalCrypto;
  }) {
    this.selfUserId = params.selfUserId;
    this.lookupKAuthor = params.lookupKAuthor;
    this.epochCrypto = params.epochCrypto;
    if (params.encryptionKey !== undefined) {
      this.encryptionKey = new Uint8Array(params.encryptionKey);
      this.ownKey = false;
    } else {
      this.encryptionKey = null;
      this.ownKey = true;
    }
    this.dbName = params.dbName ?? SECRET_SIGNAL_MESSAGE_DB_NAME;
  }

  private readonly dbName: string;
  /** 마지막으로 읽은 활동 요약 — 조회가 실패하면 이것을 돌려준다. */
  private lastActivity: NormalGroupSummary[] = [];

  private pendingKey(groupId: GroupId, authorId: AuthorId): string {
    return `${groupId}|${authorId}`;
  }

  /**
   * 공유 핸들 획득. 1:1 DAO 와 **같은 파일 · 같은 커넥션** 이다. 예전에는 각자
   * 열었는데, expo-sqlite 가 경로별로 네이티브 커넥션을 캐시하기 때문에 실제로는
   * 이미 하나였다 — 그래서 한쪽의 실패 경로가 다른 쪽 핸들을 닫아 버렸다
   * (`secret-message-db-handle.ts` 주석에 전말).
   *
   * 우리 테이블은 `CREATE TABLE IF NOT EXISTS` 로 add-only 이고, `user_version`
   * 은 1:1 쪽이 세운 값을 그대로 존중한다 (bump 하면 1:1 self-heal 이 파일을
   * 지워 두 세트 rows 가 함께 사라진다).
   */
  async open(): Promise<void> {
    if (this.db !== null) return;
    const key = this.encryptionKey ?? (await getSecretSignalMessageDbKey());
    try {
      this.db = await acquireSecretMessageDb({
        dbName: this.dbName,
        encryptionKey: key,
        label: 'SecretGroupMessageDao',
        expectedVersion: EXPECTED_SCHEMA_VERSION,
        createSchema: async (database) => {
          await database.execAsync(CREATE_MESSAGES);
          const columns = await database.getAllAsync<{ name: string }>(
            `PRAGMA table_info(secret_group_messages);`,
          );
          if (!columns.some((column) => column.name === 'epoch_header'))
            await database.execAsync(
              `ALTER TABLE secret_group_messages ADD COLUMN epoch_header TEXT;`,
            );
          await database.execAsync(CREATE_GROUP_INDEX);
          await database.execAsync(CREATE_AUTHOR_INDEX);
        },
      });
    } finally {
      if (this.ownKey) key.fill(0);
    }
  }

  async close(): Promise<void> {
    if (this.encryptionKey !== null) this.encryptionKey.fill(0);
    this.clearPending();
    if (this.db === null) return;
    this.db = null;
    await releaseSecretMessageDb(this.dbName);
  }

  private requireDb(): SQLite.SQLiteDatabase {
    if (this.db === null) {
      throw new Error('SecretGroupMessageDao: not opened — call open() first');
    }
    return this.db;
  }

  async insertMessage(message: NormalGroupMessage): Promise<void> {
    const database = this.requireDb();
    const authorId = message.senderId as AuthorId;
    const groupId = message.groupId as GroupId;

    let ciphertext: Uint8Array | null = null;
    let nonce: Uint8Array | null = null;

    if (message.bodyText !== null) {
      if (message.epochHeader !== undefined) {
        if (this.epochCrypto === undefined) throw new Error('group_epoch_crypto_not_ready');
        const plaintext = new TextEncoder().encode(message.bodyText);
        try {
          const sealed = await this.epochCrypto.sealLocal(
            restoreGroupEpochHeader(message.epochHeader),
            plaintext,
          );
          ciphertext = sealed.ciphertext;
          nonce = sealed.nonce;
        } finally {
          plaintext.fill(0);
        }
      } else {
        const kAuthor = this.lookupKAuthor(groupId, authorId);
        if (kAuthor === null) {
          const kind: SecretGroupInsertErrorKind =
            authorId === this.selfUserId ? 'kauthor_missing_self' : 'kauthor_missing_remote';
          this.enqueuePending(groupId, authorId, message);
          throw new SecretGroupInsertError(kind, {
            groupId,
            authorId,
            messageId: message.messageId,
          });
        }
        nonce = randomBytes(12);
        const plaintext = new TextEncoder().encode(message.bodyText);
        const aad = buildAad(groupId, authorId, message.messageId);
        try {
          ciphertext = aeadEncrypt(kAuthor, nonce, plaintext, aad);
        } finally {
          plaintext.fill(0);
        }
      }
    }

    await database.runAsync(
      `INSERT OR REPLACE INTO secret_group_messages
        (message_id, group_id, sender_id, author_user_id,
         ciphertext_kauthor, nonce_kauthor, body_text, timestamp, status,
         error_message, sender_chain_message_number,
         media_attachment_id, media_content_type, media_original_size, epoch_header)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        message.messageId,
        message.groupId,
        message.senderId,
        authorId,
        ciphertext,
        nonce,
        null,
        message.timestamp,
        message.status,
        message.errorMessage ?? null,
        message.senderChainMessageNumber ?? null,
        message.mediaAttachmentId ?? null,
        message.mediaContentType ?? null,
        message.mediaOriginalSize ?? null,
        message.epochHeader === undefined ? null : JSON.stringify(message.epochHeader),
      ],
    );
  }

  async updateStatus(
    messageId: string,
    status: NormalGroupMessageStatus,
    error?: string,
  ): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(
      `UPDATE secret_group_messages SET status = ?, error_message = ? WHERE message_id = ?;`,
      [status, error ?? null, messageId],
    );
  }

  async loadByGroup(groupId: string, limit?: number): Promise<NormalGroupMessage[]> {
    const database = this.requireDb();
    if (typeof limit === 'number' && limit >= 0) {
      const rows = await database.getAllAsync<SecretGroupMessageRow>(
        `SELECT message_id, group_id, sender_id, author_user_id,
                ciphertext_kauthor, nonce_kauthor, body_text, timestamp, status,
                error_message, sender_chain_message_number,
                media_attachment_id, media_content_type, media_original_size, epoch_header
          FROM secret_group_messages WHERE group_id = ?
          ORDER BY timestamp DESC, message_id DESC
          LIMIT ?;`,
        [groupId, limit],
      );
      return (await Promise.all(rows.map((row) => this.rowToMessage(row)))).reverse();
    }
    const rows = await database.getAllAsync<SecretGroupMessageRow>(
      `SELECT message_id, group_id, sender_id, author_user_id,
              ciphertext_kauthor, nonce_kauthor, body_text, timestamp, status,
              error_message, sender_chain_message_number,
              media_attachment_id, media_content_type, media_original_size, epoch_header
        FROM secret_group_messages WHERE group_id = ?
        ORDER BY timestamp ASC, message_id ASC;`,
      [groupId],
    );
    return Promise.all(rows.map((row) => this.rowToMessage(row)));
  }

  async loadByGroupBefore(
    groupId: string,
    before: MessageCursor,
    limit: number,
  ): Promise<NormalGroupMessage[]> {
    const database = this.requireDb();
    // 쪽 단위 — 이 쪽에 든 행만 푼다(`message-page`). 정렬 · 경계는 loadByGroup 과 같은 규칙.
    const rows = await database.getAllAsync<SecretGroupMessageRow>(
      `SELECT message_id, group_id, sender_id, author_user_id,
              ciphertext_kauthor, nonce_kauthor, body_text, timestamp, status,
              error_message, sender_chain_message_number,
              media_attachment_id, media_content_type, media_original_size, epoch_header
        FROM secret_group_messages
        WHERE group_id = ? AND (timestamp < ? OR (timestamp = ? AND message_id < ?))
        ORDER BY timestamp DESC, message_id DESC
        LIMIT ?;`,
      [groupId, before.timestamp, before.timestamp, before.messageId, limit],
    );
    return (await Promise.all(rows.map((row) => this.rowToMessage(row)))).reverse();
  }

  async loadOwnUnsentByGroup(groupId: string, senderId: string): Promise<NormalGroupMessage[]> {
    const database = this.requireDb();
    const rows = await database.getAllAsync<SecretGroupMessageRow>(
      `SELECT message_id, group_id, sender_id, author_user_id,
              ciphertext_kauthor, nonce_kauthor, body_text, timestamp, status,
              error_message, sender_chain_message_number,
              media_attachment_id, media_content_type, media_original_size, epoch_header
        FROM secret_group_messages
        WHERE group_id = ? AND sender_id = ? AND status IN ('pending', 'sending', 'failed')
        ORDER BY timestamp ASC, message_id ASC;`,
      [groupId, senderId],
    );
    return Promise.all(rows.map((row) => this.rowToMessage(row)));
  }

  // ─── Meta · no-op (정상 그룹 store 가 · 정본) ─────────────────────

  async upsertGroupMeta(_input: NormalGroupMetaInput): Promise<void> {
    // no-op · 그룹 name · owner · member · 정상 그룹 DB 가 · 정본.
  }

  async loadAllGroupSummaries(): Promise<NormalGroupSummary[]> {
    // 최근 활동 시각만 (위 인터페이스 주석). 메타는 정상 그룹 store 가 정본이다.
    //
    // ⚠️ 실패해도 던지지 않는다. 이 조회는 store 가 **메시지를 저장한 직후** 부르는데
    // (`refreshSummaries`), 같은 DB 파일을 비밀 1:1 DAO 도 따로 열고 있어 쓰기와 겹치면
    // `database is locked` 가 날 수 있다. 목록 시각 때문에 이미 저장한 메시지가 실패로
    // 처리되면 안 되므로 직전 결과를 그대로 돌려준다.
    try {
      const database = this.requireDb();
      const rows = await database.getAllAsync<{ group_id: string; last_at: number }>(
        `SELECT group_id, MAX(timestamp) AS last_at FROM secret_group_messages GROUP BY group_id;`,
      );
      this.lastActivity = rows.map((r) => activitySummary(r.group_id, r.last_at));
    } catch {
      // 직전 결과 유지.
    }
    return this.lastActivity.map((x) => ({ ...x, memberIds: [] }));
  }

  async markGroupRead(_groupId: string, _now: number): Promise<void> {
    // no-op · read 상태 · 정상 그룹 store 가 · 정본.
  }

  /**
   * 메시지 1건 삭제. 봉인 행이라 **암호문·nonce 도 함께** 사라진다 (행 자체를
   * 지우므로). pending 큐에 그 메시지의 평문 사본이 남아 있으면 zeroize 한다 —
   * 안 지우면 K_author 가 도착할 때 지워진 메시지가 되살아난다.
   */
  async deleteMessage(groupId: string, messageId: string): Promise<void> {
    const database = this.requireDb();
    // group_id 를 빼면 원격 시그널이 남의 방 메시지를 지운다 (NormalGroupMessageDao
    // 인터페이스 주석 참조 — 방 범위를 SQL 에서 강제).
    await database.runAsync(
      `DELETE FROM secret_group_messages WHERE message_id = ? AND group_id = ?;`,
      [messageId, groupId],
    );
    this.dropPendingByMessageId(groupId, messageId);
  }

  async hasMessage(groupId: string, messageId: string): Promise<boolean> {
    const database = this.requireDb();
    const row = await database.getFirstAsync<{ one: number }>(
      `SELECT 1 AS one FROM secret_group_messages WHERE message_id = ? AND group_id = ? LIMIT 1;`,
      [messageId, groupId],
    );
    return row !== null;
  }

  /** pending 큐에서 그 messageId 를 빼고 평문 사본을 zeroize (같은 방일 때만). */
  private dropPendingByMessageId(groupId: string, messageId: string): void {
    for (const [key, list] of Array.from(this.pending.entries())) {
      const keep = list.filter((p) => {
        if (p.message.messageId !== messageId || p.message.groupId !== groupId) return true;
        p.plaintextBody.fill(0);
        return false;
      });
      if (keep.length === 0) this.pending.delete(key);
      else this.pending.set(key, keep);
    }
  }

  async deleteGroup(groupId: string): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM secret_group_messages WHERE group_id = ?;`, [groupId]);
    // pending 큐도 · 해당 그룹 소속 · plaintext 사본 zeroize.
    for (const [key, list] of Array.from(this.pending.entries())) {
      if (!key.startsWith(`${groupId}|`)) continue;
      for (const p of list) p.plaintextBody.fill(0);
      this.pending.delete(key);
    }
  }

  async updateMessageBody(
    messageId: string,
    newCiphertext: Uint8Array,
    newNonce: Uint8Array,
  ): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(
      `UPDATE secret_group_messages
        SET ciphertext_kauthor = ?, nonce_kauthor = ?, body_text = NULL
        WHERE message_id = ?;`,
      [newCiphertext, newNonce, messageId],
    );
  }

  async wipeAll(): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM secret_group_messages;`);
    this.clearPending();
  }

  // ─── Pending queue ──────────────────────────────────────────────

  private enqueuePending(groupId: GroupId, authorId: AuthorId, message: NormalGroupMessage): void {
    if (message.bodyText === null) return;
    const plaintextBody = new TextEncoder().encode(message.bodyText);
    const key = this.pendingKey(groupId, authorId);
    const list = this.pending.get(key) ?? [];
    list.push({
      message: { ...message },
      plaintextBody,
      enqueuedAt: Date.now(),
    });
    this.pending.set(key, list);
  }

  async flushPendingForAuthor(groupId: GroupId, authorId: AuthorId): Promise<number> {
    const key = this.pendingKey(groupId, authorId);
    const list = this.pending.get(key);
    if (list === undefined || list.length === 0) return 0;
    const remaining: PendingSecretGroupInsert[] = [];
    let flushed = 0;
    for (const pending of list) {
      const kAuthor = this.lookupKAuthor(groupId, authorId);
      if (kAuthor === null) {
        remaining.push(pending);
        continue;
      }
      try {
        // ⚠️ 내가 쓴 행은 **`failed` 로 낮춰서** 되살린다 (2026-09-27).
        //
        // `flushPendingForAuthor` 는 DB 재삽입만 하고 네트워크 재전송
        // (`sendViaPipeline`)은 하지 않는다 — DAO 가 상위 스토어를 import 하지
        // 않는 경계 때문이다. 그런데 되살아난 행을 `pending` 그대로 두면 화면에
        // "보내는 중" 으로 영원히 남고, 재시도 버튼은 `status === 'failed'` 일
        // 때만 붙으므로 사용자가 손쓸 방법이 없다 — 조용히 죽은 메시지가 된다.
        //
        // 받은 메시지(remote)는 내가 보낼 것이 아니므로 상태를 건드리지 않는다.
        const revived =
          authorId === this.selfUserId
            ? { ...pending.message, status: 'failed' as const }
            : { ...pending.message };
        await this.insertMessage(revived);
        pending.plaintextBody.fill(0);
        flushed += 1;
      } catch (err) {
        remaining.push(pending);
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn(
            '[secret-group-message-db] flushPending insert failed · retaining',
            (err as Error).message ?? String(err),
          );
        }
      }
    }
    if (remaining.length === 0) this.pending.delete(key);
    else this.pending.set(key, remaining);
    return flushed;
  }

  pendingCountForAuthor(groupId: GroupId, authorId: AuthorId): number {
    return this.pending.get(this.pendingKey(groupId, authorId))?.length ?? 0;
  }

  clearPending(): void {
    for (const list of this.pending.values()) {
      for (const p of list) p.plaintextBody.fill(0);
    }
    this.pending.clear();
  }

  // ─── Row 변환 ───────────────────────────────────────────────────

  private async rowToMessage(row: SecretGroupMessageRow): Promise<NormalGroupMessage> {
    let bodyText: string | null = null;
    let lockedByAuthorId: string | undefined;

    if (row.ciphertext_kauthor !== null && row.nonce_kauthor !== null) {
      if (row.epoch_header !== null) {
        if (this.epochCrypto === undefined) {
          lockedByAuthorId = row.author_user_id;
        } else {
          try {
            const header = JSON.parse(row.epoch_header) as StoredGroupEpochHeader;
            const plain = await this.epochCrypto.openLocal(restoreGroupEpochHeader(header), {
              nonce: row.nonce_kauthor,
              ciphertext: row.ciphertext_kauthor,
            });
            bodyText = new TextDecoder().decode(plain);
            plain.fill(0);
          } catch {
            lockedByAuthorId = row.author_user_id;
          }
        }
      } else {
        const kAuthor = this.lookupKAuthor(row.group_id as GroupId, row.author_user_id as AuthorId);
        if (kAuthor === null) {
          lockedByAuthorId = row.author_user_id;
        } else {
          const aad = buildAad(
            row.group_id as GroupId,
            row.author_user_id as AuthorId,
            row.message_id,
          );
          const plain = aeadDecrypt(kAuthor, row.nonce_kauthor, row.ciphertext_kauthor, aad);
          if (plain === null) {
            lockedByAuthorId = row.author_user_id;
            if (typeof __DEV__ !== 'undefined' && __DEV__) {
              console.warn(
                '[secret-group-message-db] AES-GCM decrypt failed · treating as locked',
                row.message_id,
              );
            }
          } else {
            bodyText = new TextDecoder().decode(plain);
            plain.fill(0);
          }
        }
      }
    } else if (row.body_text !== null) {
      bodyText = row.body_text;
    }

    const message: NormalGroupMessage = {
      messageId: row.message_id,
      groupId: row.group_id,
      senderId: row.sender_id,
      bodyText,
      timestamp: row.timestamp,
      status: row.status as NormalGroupMessageStatus,
    };
    if (lockedByAuthorId !== undefined) message.lockedByAuthorId = lockedByAuthorId;
    if (row.error_message !== null) message.errorMessage = row.error_message;
    if (row.sender_chain_message_number !== null) {
      message.senderChainMessageNumber = row.sender_chain_message_number;
    }
    if (row.media_attachment_id !== null) message.mediaAttachmentId = row.media_attachment_id;
    if (row.media_content_type !== null) message.mediaContentType = row.media_content_type;
    if (row.media_original_size !== null) message.mediaOriginalSize = row.media_original_size;
    if (row.epoch_header !== null) {
      try {
        message.epochHeader = JSON.parse(row.epoch_header) as StoredGroupEpochHeader;
      } catch {
        // Invalid public metadata keeps the row locked above.
      }
    }
    return message;
  }
}

// ─── In-memory backend (SQLCipher 미활성 · 테스트) ─────────────────

/**
 * In-memory DAO · SQLCipher 없어도 · 봉인/복호는 · 동일하게 · K_author 로 수행.
 * 서버 SoT 관점 · rows 는 · 재시작 시 · 소실 · Signal 재수신으로 회복.
 */
export class InMemorySecretGroupMessageDao implements SecretGroupMessageDao {
  private readonly base: InMemoryNormalGroupMessageDao;
  private readonly selfUserId: AuthorId;
  private readonly lookupKAuthor: GroupKAuthorLookup;
  private readonly lastAtByGroup = new Map<string, number>();
  private readonly epochCrypto?: GroupEpochLocalCrypto;
  private readonly ciphertextByMessageId = new Map<
    string,
    {
      ciphertext: Uint8Array;
      nonce: Uint8Array;
      authorId: AuthorId;
      groupId: GroupId;
      epochHeader?: StoredGroupEpochHeader;
    }
  >();
  private readonly pending = new Map<string, PendingSecretGroupInsert[]>();

  constructor(params: {
    selfUserId: AuthorId;
    lookupKAuthor: GroupKAuthorLookup;
    epochCrypto?: GroupEpochLocalCrypto;
  }) {
    this.base = new InMemoryNormalGroupMessageDao();
    this.selfUserId = params.selfUserId;
    this.lookupKAuthor = params.lookupKAuthor;
    this.epochCrypto = params.epochCrypto;
  }

  private pendingKey(groupId: GroupId, authorId: AuthorId): string {
    return `${groupId}|${authorId}`;
  }

  async open(): Promise<void> {
    await this.base.open();
  }

  async close(): Promise<void> {
    this.clearPending();
    await this.base.close();
  }

  async insertMessage(message: NormalGroupMessage): Promise<void> {
    const authorId = message.senderId as AuthorId;
    const groupId = message.groupId as GroupId;
    let sanitized: NormalGroupMessage = { ...message };
    if (message.bodyText !== null) {
      if (message.epochHeader !== undefined) {
        if (this.epochCrypto === undefined) throw new Error('group_epoch_crypto_not_ready');
        const plaintext = new TextEncoder().encode(message.bodyText);
        try {
          const sealed = await this.epochCrypto.sealLocal(
            restoreGroupEpochHeader(message.epochHeader),
            plaintext,
          );
          this.ciphertextByMessageId.set(message.messageId, {
            ciphertext: sealed.ciphertext,
            nonce: sealed.nonce,
            authorId,
            groupId,
            epochHeader: message.epochHeader,
          });
        } finally {
          plaintext.fill(0);
        }
        sanitized = { ...message, bodyText: null };
        await this.base.insertMessage(sanitized);
        return;
      }
      const kAuthor = this.lookupKAuthor(groupId, authorId);
      if (kAuthor === null) {
        this.enqueuePending(groupId, authorId, message);
        const kind: SecretGroupInsertErrorKind =
          authorId === this.selfUserId ? 'kauthor_missing_self' : 'kauthor_missing_remote';
        throw new SecretGroupInsertError(kind, {
          groupId,
          authorId,
          messageId: message.messageId,
        });
      }
      const nonce = randomBytes(12);
      const plaintext = new TextEncoder().encode(message.bodyText);
      const aad = buildAad(groupId, authorId, message.messageId);
      let ciphertext: Uint8Array;
      try {
        ciphertext = aeadEncrypt(kAuthor, nonce, plaintext, aad);
      } finally {
        plaintext.fill(0);
      }
      this.ciphertextByMessageId.set(message.messageId, {
        ciphertext,
        nonce,
        authorId,
        groupId,
      });
      sanitized = { ...message, bodyText: null };
    }
    await this.base.insertMessage(sanitized);
    const last = this.lastAtByGroup.get(message.groupId);
    if (last === undefined || message.timestamp > last) {
      this.lastAtByGroup.set(message.groupId, message.timestamp);
    }
  }

  async updateStatus(
    messageId: string,
    status: NormalGroupMessageStatus,
    error?: string,
  ): Promise<void> {
    await this.base.updateStatus(messageId, status, error);
  }

  async loadByGroup(groupId: string, limit?: number): Promise<NormalGroupMessage[]> {
    const raw = await this.base.loadByGroup(groupId, limit);
    return Promise.all(raw.map((m) => this.hydrateBody(m)));
  }

  async loadByGroupBefore(
    groupId: string,
    before: MessageCursor,
    limit: number,
  ): Promise<NormalGroupMessage[]> {
    const older = (await this.base.loadByGroup(groupId)).filter((m) =>
      isOlderThanCursor(m, before),
    );
    return Promise.all(
      older.slice(Math.max(0, older.length - limit)).map((m) => this.hydrateBody(m)),
    );
  }

  async loadOwnUnsentByGroup(groupId: string, senderId: string): Promise<NormalGroupMessage[]> {
    const unsent = (await this.base.loadByGroup(groupId)).filter(
      (m) => m.senderId === senderId && UNSENT_STATUSES.includes(m.status),
    );
    return Promise.all(unsent.map((m) => this.hydrateBody(m)));
  }

  async upsertGroupMeta(_input: NormalGroupMetaInput): Promise<void> {
    // no-op · 정상 그룹 store 가 · 정본.
  }

  async loadAllGroupSummaries(): Promise<NormalGroupSummary[]> {
    // 최근 활동 시각만 (`SecretGroupMessageDao` 주석) — SQLite 판과 같은 계약.
    return [...this.lastAtByGroup].map(([groupId, at]) => activitySummary(groupId, at));
  }

  async markGroupRead(_groupId: string, _now: number): Promise<void> {
    // no-op · read 상태 · 정상 그룹 store 가 · 정본.
  }

  async hasMessage(groupId: string, messageId: string): Promise<boolean> {
    return this.base.hasMessage(groupId, messageId);
  }

  async deleteMessage(groupId: string, messageId: string): Promise<void> {
    await this.base.deleteMessage(groupId, messageId);
    const entry = this.ciphertextByMessageId.get(messageId);
    if (entry !== undefined) {
      entry.ciphertext.fill(0);
      entry.nonce.fill(0);
      this.ciphertextByMessageId.delete(messageId);
    }
    for (const [key, list] of Array.from(this.pending.entries())) {
      const keep = list.filter((p) => {
        if (p.message.messageId !== messageId || p.message.groupId !== groupId) return true;
        p.plaintextBody.fill(0);
        return false;
      });
      if (keep.length === 0) this.pending.delete(key);
      else this.pending.set(key, keep);
    }
  }

  async deleteGroup(groupId: string): Promise<void> {
    await this.base.deleteGroup(groupId);
    this.lastAtByGroup.delete(groupId);
    for (const [messageId, entry] of Array.from(this.ciphertextByMessageId.entries())) {
      if (entry.groupId === groupId) {
        entry.ciphertext.fill(0);
        entry.nonce.fill(0);
        this.ciphertextByMessageId.delete(messageId);
      }
    }
    for (const [key, list] of Array.from(this.pending.entries())) {
      if (!key.startsWith(`${groupId}|`)) continue;
      for (const p of list) p.plaintextBody.fill(0);
      this.pending.delete(key);
    }
  }

  async updateMessageBody(
    messageId: string,
    newCiphertext: Uint8Array,
    newNonce: Uint8Array,
  ): Promise<void> {
    const existing = this.ciphertextByMessageId.get(messageId);
    if (existing === undefined) return;
    existing.ciphertext.fill(0);
    existing.nonce.fill(0);
    this.ciphertextByMessageId.set(messageId, {
      ciphertext: new Uint8Array(newCiphertext),
      nonce: new Uint8Array(newNonce),
      authorId: existing.authorId,
      groupId: existing.groupId,
    });
  }

  async wipeAll(): Promise<void> {
    await this.base.wipeAll();
    for (const entry of this.ciphertextByMessageId.values()) {
      entry.ciphertext.fill(0);
      entry.nonce.fill(0);
    }
    this.ciphertextByMessageId.clear();
    this.lastAtByGroup.clear();
    this.clearPending();
  }

  async flushPendingForAuthor(groupId: GroupId, authorId: AuthorId): Promise<number> {
    const key = this.pendingKey(groupId, authorId);
    const list = this.pending.get(key);
    if (list === undefined || list.length === 0) return 0;
    const remaining: PendingSecretGroupInsert[] = [];
    let flushed = 0;
    for (const pending of list) {
      const kAuthor = this.lookupKAuthor(groupId, authorId);
      if (kAuthor === null) {
        remaining.push(pending);
        continue;
      }
      try {
        await this.insertMessage({ ...pending.message });
        pending.plaintextBody.fill(0);
        flushed += 1;
      } catch {
        remaining.push(pending);
      }
    }
    if (remaining.length === 0) this.pending.delete(key);
    else this.pending.set(key, remaining);
    return flushed;
  }

  pendingCountForAuthor(groupId: GroupId, authorId: AuthorId): number {
    return this.pending.get(this.pendingKey(groupId, authorId))?.length ?? 0;
  }

  clearPending(): void {
    for (const list of this.pending.values()) {
      for (const p of list) p.plaintextBody.fill(0);
    }
    this.pending.clear();
  }

  private enqueuePending(groupId: GroupId, authorId: AuthorId, message: NormalGroupMessage): void {
    if (message.bodyText === null) return;
    const plaintextBody = new TextEncoder().encode(message.bodyText);
    const key = this.pendingKey(groupId, authorId);
    const list = this.pending.get(key) ?? [];
    list.push({
      message: { ...message },
      plaintextBody,
      enqueuedAt: Date.now(),
    });
    this.pending.set(key, list);
  }

  private async hydrateBody(message: NormalGroupMessage): Promise<NormalGroupMessage> {
    const entry = this.ciphertextByMessageId.get(message.messageId);
    if (entry === undefined) return message;
    if (entry.epochHeader !== undefined) {
      if (this.epochCrypto === undefined)
        return { ...message, bodyText: null, lockedByAuthorId: entry.authorId };
      try {
        const plain = await this.epochCrypto.openLocal(restoreGroupEpochHeader(entry.epochHeader), {
          nonce: entry.nonce,
          ciphertext: entry.ciphertext,
        });
        const bodyText = new TextDecoder().decode(plain);
        plain.fill(0);
        return { ...message, epochHeader: entry.epochHeader, bodyText };
      } catch {
        return {
          ...message,
          epochHeader: entry.epochHeader,
          bodyText: null,
          lockedByAuthorId: entry.authorId,
        };
      }
    }
    const kAuthor = this.lookupKAuthor(entry.groupId, entry.authorId);
    if (kAuthor === null) {
      return { ...message, bodyText: null, lockedByAuthorId: entry.authorId };
    }
    const aad = buildAad(entry.groupId, entry.authorId, message.messageId);
    const plain = aeadDecrypt(kAuthor, entry.nonce, entry.ciphertext, aad);
    if (plain === null) {
      return { ...message, bodyText: null, lockedByAuthorId: entry.authorId };
    }
    const bodyText = new TextDecoder().decode(plain);
    plain.fill(0);
    return { ...message, bodyText };
  }
}

// ─── open helpers + self-heal ───────────────────────────────────────

function isSqlcipherKeyMismatch(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /file is not a database|not a database|SQLITE_NOTADB|hmac check failed|error decrypting|key verification failed|schema version mismatch/i.test(
    msg,
  );
}

export interface SqliteSecretGroupDaoParams {
  selfUserId: AuthorId;
  lookupKAuthor: GroupKAuthorLookup;
  epochCrypto?: GroupEpochLocalCrypto;
}

/**
 * SQLCipher DAO 를 · open · 실패 (schema mismatch · key mismatch) 시 · DB 파일
 * 삭제 후 · 재오픈. 여전히 실패면 · null (상위 factory 가 · in-memory fallback).
 *
 * ⚠️ 이 DAO 의 · 파일은 · 비밀 1:1 과 · 공유. 여기서 삭제하면 · 1:1 rows 도 ·
 * 함께 · 소실. 그러나 · secret-signal-message-db 의 · 동일 self-heal 규율과 ·
 * 완전 동일한 결과 · 실제로 · 두 DAO 는 · 같은 파일 · 같은 mismatch 원인을 · 만나
 * 므로 · 한쪽에서 · heal 하면 · 나머지 쪽도 · 다음 open 에서 · fresh 로 · 재진입
 * 가능. 서버 SoT · 재수신으로 · rows 회복.
 */
export async function sqliteSecretGroupMessageDaoIfEncrypted(
  params: SqliteSecretGroupDaoParams,
): Promise<SecretGroupMessageDao | null> {
  const key = await getSecretSignalMessageDbKey();
  const dao = new SqliteSecretGroupMessageDao({
    encryptionKey: key,
    selfUserId: params.selfUserId,
    lookupKAuthor: params.lookupKAuthor,
    epochCrypto: params.epochCrypto,
  });
  try {
    await dao.open();
    key.fill(0);
    return dao;
  } catch (err) {
    key.fill(0);
    if (!isSqlcipherKeyMismatch(err)) {
      return null;
    }
    console.warn(
      '[secret-group-message-db] mismatch (key or schema) · deleting stale DB · retrying',
      (err as Error).message ?? String(err),
    );
    try {
      // 파일을 지우기 전에 열린 커넥션을 확실히 닫는다 — 열린 채로 지우면
      // 다른 DAO 가 들고 있던 핸들이 무효가 되어 이후 모든 쿼리가 NPE 로 죽는다.
      await forceCloseSecretMessageDb(SECRET_SIGNAL_MESSAGE_DB_NAME);
      await SQLite.deleteDatabaseAsync(SECRET_SIGNAL_MESSAGE_DB_NAME);
    } catch (deleteErr) {
      console.warn(
        '[secret-group-message-db] delete of stale DB failed:',
        (deleteErr as Error).message ?? String(deleteErr),
      );
      return null;
    }
    try {
      const freshKey = await getSecretSignalMessageDbKey();
      const fresh = new SqliteSecretGroupMessageDao({
        encryptionKey: freshKey,
        selfUserId: params.selfUserId,
        lookupKAuthor: params.lookupKAuthor,
      });
      await fresh.open();
      freshKey.fill(0);
      return fresh;
    } catch (retryErr) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn(
          '[secret-group-message-db] retry after delete failed:',
          (retryErr as Error).message ?? String(retryErr),
        );
      }
      return null;
    }
  }
}
