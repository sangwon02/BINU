/**
 * SecretSignalMessageDao · Phase 2 · K_author 재봉인 (Option B)
 *
 * 비밀 채팅 (Option B) 의 Signal Protocol 로컬 메시지 저장소. Phase 1 은
 * SQLCipher (K_seal 파생) 봉인만으로 confidentiality 를 확보했으나 · Phase 2
 * 부터는 그 위에 · 작성자별 K_author 로 · 메시지 body 를 · 한 번 더 · AES-256-GCM
 * 재봉인한다. 정본: docs/PHASE2_KAUTHOR_PROTOCOL.md § 3.4.
 *
 * ## 왜 K_author 재봉인이 추가로 필요한가
 *
 * F5-recipient 위협 · 상대 폰 + 상대 모듈 동시 압수 → 내 과거 메시지 노출.
 * SQLCipher 는 K_seal 이 상대 모듈에 있으므로 · 두 기기 동시 압수 시 · 봉인이
 * 풀린다. K_author 는 작성자 모듈에만 상주 · 세션마다 상대에게 봉인 배급 ·
 * 상대 앱 RAM 에만 존재 · 작성자가 모듈을 떼면 상대는 그 작성자의 과거 메시지를
 * 못 읽는다.
 *
 * ## 저장 · 조회 시맨틱
 *
 * - **저장**: caller 는 이전과 동일하게 `NormalMessage` (plaintext body) 를
 *   `insertMessage` 로 넘긴다. DAO 는 senderId 를 authorId 로 삼아 세션 스토어
 *   에서 K_author 를 lookup · 미획득 시 caller 에게 명시적 error · caller 는
 *   K_author 획득 큐에 넣거나 · 자기 메시지면 즉시 에러 전파.
 * - **조회**: row 를 K_author 로 복호 · 없으면 `lockedByAuthorId` 필드 세팅
 *   후 반환 (bodyText = null). UI 는 이 필드를 감지해 "잠김" 표시.
 *
 * ## Schema
 *
 * 정상 채팅 DB 와 물리 · 논리 분리 (별도 파일 · 별도 HKDF 파생 키). row 는
 * 다음 컬럼으로 · body 를 삼중 봉인:
 *   - `ciphertext_kauthor BLOB`      · GCM ciphertext + 16B tag (body 있을 때만)
 *   - `nonce_kauthor BLOB`           · 12B TRNG · 매 insert 마다 새로
 *   - `author_user_id TEXT NOT NULL` · K_author lookup 축 · 잠금 표시 축
 *   - `body_text` 는 · media-only · 시스템 메시지 (미봉인 case) 만 사용
 *
 * 기존 Phase 1 형식 (SQLCipher 봉인 평문 body) 의 · 데이터는 · migration 불가
 * (K_author 로 다시 봉인 불가). Self-heal 규율에 따라 · schema 버전 mismatch
 * 시 · DB 파일을 · 삭제 · 재생성. 서버가 SoT 이므로 · 로컬 히스토리 손실은
 * 재수신으로 · 회복.
 *
 * ## v3 · 방(roomId) 축 재배선 (방장별 방 분리 · 4단계)
 *
 * `conversation_id` 는 이제 **방 id 축**이다. 그래서 상대를 따로 들어야 한다 —
 * 방 id 는 해시라 거기서 상대를 되꺼낼 수 없는데, 미읽음 계산은 "이 방에서 상대가
 * 보낸 메시지" 를 세야 하기 때문이다. `peer_user_id` 컬럼이 그 몫이다.
 *
 * ⚠️ **이번 단계에서 값은 아직 peerUserId 다** (방은 여전히 상대당 하나). 축 이름과
 * 저장 구조만 방 축으로 바꾸고 값 전환은 다음 단계다. 그래도 SCHEMA_VERSION 을
 * 올려 파일을 재생성한다: AAD 가 축 값을 인증 데이터로 싣기 때문에, 다음 단계에서
 * 값이 바뀌면 옛 row 는 복호가 불가능한 **고아 암호문**이 된다. 지금 한 번 비워
 * 두면 그때 "안 열리는 말풍선" 대신 그냥 빈 DB 에서 다시 받는다.
 */

import * as SQLite from 'expo-sqlite';

import { getSecretSignalMessageDbKey } from '@/crypto/normal/keys/passphrase';
import { aeadDecrypt, aeadEncrypt } from '@/crypto/normal/primitives/aead';
import { randomBytes } from '@/crypto/normal/primitives/random';

import type { AuthorId, ConversationId } from '@/features/module/option-b/types';

import { isOlderThanCursor, UNSENT_STATUSES, type MessageCursor } from './message-page';
import { isSecretDirectRoomId } from './secret-direct-room-id';
import {
  acquireSecretMessageDb,
  forceCloseSecretMessageDb,
  releaseSecretMessageDb,
} from './secret-message-db-handle';
import {
  InMemoryNormalMessageDao,
  type NormalConversationSummary,
  type NormalMessage,
  type NormalMessageDao,
  type NormalMessageStatus,
} from './normal-message-db';

/** DB 파일 이름 · normal DB (`binu-normal-messages.db`) 와 · 물리적 분리. */
export const SECRET_SIGNAL_MESSAGE_DB_NAME = 'binu-secret-signal-messages.db';

/**
 * Schema 버전 · Phase 1 (평문 body_text) → Phase 2 (K_author 재봉인) 전환 시
 * · migration 불가 (원 평문을 · K_author 로 · 다시 봉인할 방법 없음). 파일 삭제
 * · 재생성 · 서버 재수신으로 · 회복하는 규율 · 이 값을 · PRAGMA user_version
 * 으로 · 저장 · 부팅 시 · mismatch 감지에 사용.
 *
 * ⚠️ **export 인 이유**: `secret-group-message-db.ts` 가 **같은 DB 파일**을 연다
 * (`this.dbName = SECRET_SIGNAL_MESSAGE_DB_NAME`). 그쪽이 이 값을 숫자로 복사해
 * 두면 여기서 bump 할 때 조용히 갈리고, **두 DAO 가 서로의 DB 를 지운다** — 한쪽은
 * "너무 새롭다", 다른 쪽은 "너무 낡았다" 며 번갈아 wipe 해서 앱을 켤 때마다 비밀채팅
 * 기록이 전부 사라진다 (2026-09-02 실기기: open=3/expected=2 와 open=2/expected=3 이
 * 9초 간격으로 나란히 찍혔다). 숫자를 두 곳에 두지 말고 이 상수를 가져다 쓸 것.
 */
export const SCHEMA_VERSION = 3;

/**
 * K_author 조회 콜백 · authorId + K_author 축 id 로 32B 반환 · 미획득 시 null.
 *
 * DAO 는 K_author 세션 스토어 자체를 · 직접 import 하지 않는다 (테스트 격리 ·
 * 순환 참조 회피). caller (bootstrap layer) 가 zustand `useKAuthorSessionStore
 * .getState().peek(authorId, conversationId)?.bytes ?? null` 을 · 함수로 감싸 · 주입.
 *
 * 두 번째 인자는 {@link ConversationId} — {@link deriveKAuthorConversationId} 가
 * 만든다. roomId → peerId → conversationId 로 이름이 정리됐다.
 */
export interface KAuthorLookup {
  (authorId: AuthorId, conversationId: ConversationId): Uint8Array | null;
}

/**
 * 저장 실패 사유 · caller 는 이 kind 로 판정해 · pending queue 삽입 여부 결정.
 */
export type SecretSignalInsertErrorKind = 'kauthor_missing_self' | 'kauthor_missing_remote';

export class SecretSignalInsertError extends Error {
  readonly kind: SecretSignalInsertErrorKind;
  readonly authorId: AuthorId;
  /**
   * K_author 축 · {@link deriveKAuthorConversationId} 의 결과. caller 는 이 값으로
   * `acquireRemoteKAuthor({authorId, conversationId})` 를 재요청한다.
   *
   * ⚠️ 아래 `conversationId`(DB 축) 와 **아직 다른 값**이다 — K_author 축은 지금
   * 비대칭이라 상대가 작성자면 이 자리에 내 이름이 들어간다. 방 축이 값으로
   * 들어오면 둘이 같은 방 id 로 합쳐지고 이 필드는 사라진다 (다음 단계).
   */
  readonly kauthorConversationId: ConversationId;
  /**
   * DB 축 · row.conversation_id. loadConversation / message store 조회 시 사용.
   * 이 값이 없어 · loadConversation(=자기 이름) 을 호출하던 버그로 · K_author
   * 복구 후에도 · 화면이 · 재렌더되지 않는 문제가 있었다 (2026-08-03).
   */
  readonly conversationId: string;
  readonly messageId: string;

  constructor(
    kind: SecretSignalInsertErrorKind,
    params: {
      authorId: AuthorId;
      kauthorConversationId: ConversationId;
      conversationId: string;
      messageId: string;
    },
    detail?: string,
  ) {
    super(
      `SecretSignalInsertError(${kind}) author=${params.authorId} ` +
        `kauthorConv=${params.kauthorConversationId}` +
        (detail !== undefined ? `: ${detail}` : ''),
    );
    this.name = 'SecretSignalInsertError';
    this.kind = kind;
    this.authorId = params.authorId;
    this.kauthorConversationId = params.kauthorConversationId;
    this.conversationId = params.conversationId;
    this.messageId = params.messageId;
  }
}

/**
 * Pending 큐 · 상대 메시지 저장 시 · K_author 미획득이면 · caller 가 이 큐에
 * 넣고 · 세션 스토어가 K_author 를 획득한 뒤 · flushPending 을 · 호출한다.
 *
 * 큐 자체는 · DAO 인스턴스 안에 · RAM 으로 보관. 앱 재시작 시 · 소실되지만
 * · 이 시나리오는 F5-recipient 방어 관점에서 · 정상 (평문이 · 어디에도 · 남지
 * 않는다). Signal 파이프라인이 · 서버에서 · 재수신하는 경로로 · 회복.
 */
export interface PendingSecretSignalInsert {
  message: NormalMessage;
  /** RAM 안에 · 최소한만 · 유지. caller 가 zero out 하지 않도록 · 사본 소유. */
  plaintextBody: Uint8Array;
  enqueuedAt: number;
}

/**
 * SecretSignalMessageDao · NormalMessageDao 계약을 · 그대로 · 상속 (store 재
 * 사용) · 확장으로 · pending queue · rehydrate hook 를 · 추가.
 */
export interface SecretSignalMessageDao extends NormalMessageDao {
  /**
   * pending queue 재시도 · K_author 를 새로 획득한 · authorId 에 · 해당하는
   * 대기 메시지를 · 다시 봉인해 · DB 에 삽입. 성공 개수 반환. 여전히 미획득
   * 이거나 · 저장 자체 실패는 · 큐에 남긴 채 · skip.
   */
  flushPendingForAuthor(authorId: AuthorId): Promise<number>;

  /** 진단 · UI badge 용 · 특정 author 의 · pending 개수. */
  pendingCountForAuthor(authorId: AuthorId): number;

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

/**
 * v3 · `peer_user_id` 추가. `conversation_id` 가 방 축이 되면서 "이 방의 상대"를
 * 방 id 에서 얻을 수 없게 됐고, 미읽음 계산이 그 값을 필요로 한다 (아래
 * `loadAllConversationSummaries` 의 서브쿼리).
 */
const CREATE_MESSAGES = `CREATE TABLE IF NOT EXISTS secret_signal_messages (
  message_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  peer_user_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  author_user_id TEXT NOT NULL,
  ciphertext_kauthor BLOB,
  nonce_kauthor BLOB,
  body_text TEXT,
  timestamp INTEGER NOT NULL,
  status TEXT NOT NULL,
  error_message TEXT,
  media_attachment_id TEXT,
  media_content_type TEXT,
  media_original_size INTEGER,
  envelope_message_number INTEGER,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);`;

const CREATE_MESSAGES_INDEX = `CREATE INDEX IF NOT EXISTS idx_secret_signal_messages_conv
  ON secret_signal_messages(conversation_id, timestamp DESC);`;

const CREATE_MESSAGES_AUTHOR_INDEX = `CREATE INDEX IF NOT EXISTS idx_secret_signal_messages_author
  ON secret_signal_messages(author_user_id);`;

const CREATE_READS = `CREATE TABLE IF NOT EXISTS secret_signal_conversation_reads (
  conversation_id TEXT PRIMARY KEY,
  last_read_at INTEGER NOT NULL
);`;

/** Row 형태 · body 는 · 3-tuple (author, ciphertext, nonce) 또는 plaintext. */
interface SecretSignalMessageRow {
  message_id: string;
  conversation_id: string;
  peer_user_id: string;
  sender_id: string;
  recipient_id: string;
  author_user_id: string;
  ciphertext_kauthor: Uint8Array | null;
  nonce_kauthor: Uint8Array | null;
  body_text: string | null;
  timestamp: number;
  status: string;
  error_message: string | null;
  media_attachment_id: string | null;
  media_content_type: string | null;
  media_original_size: number | null;
  envelope_message_number: number | null;
}

/**
 * K_author 저장 축 (§ 3.3 · `memory_K_author[A_id][R_id]`) 계산.
 *
 * wire `request.peer_user_id` · firmware NVS 슬롯 해시 · 세션 스토어 키가 모두 이
 * 하나의 값을 쓴다 ({@link ConversationId}). 이걸 통일해야 Alice 의 mint 와 Bob 의
 * request 가 같은 슬롯을 가리킨다.
 *
 * ## 지금은 비대칭이다 (그리고 그게 이 함수가 존재하는 이유다)
 *
 * peer 축에서는 "대화 상대" 가 관점마다 다른 사람이라, K_author 의 recipient
 * (= author 가 아닌 참여자) 를 이렇게 갈라야 했다:
 *   - author == self → 상대  = `conversationId`
 *   - author != self → 자기  = `selfUserId`
 *
 * ## 방 축에서는 항등함수다 (6단계)
 *
 * 방 id 는 관점과 무관하게 양쪽이 같은 값을 쓴다 — Alice 는 `H(alice,bob)` 로
 * mint 하고 Bob 도 같은 값으로 요청하므로 모듈 NVS 슬롯이 그대로 맞는다. 그래서
 * `sd_` 방 id 가 들어오면 두 분기가 하나로 접힌다.
 *
 * ## 옛 peer 축은 그대로 남긴다 (v2 하위 호환)
 *
 * 구버전 상대가 보낸 v2 봉투는 저장 축이 발신자 username 이고 K_author 축은 내
 * 이름이다. 그 비대칭을 지금 지우면 **그 봉투로 저장된 행이 영영 안 열린다.**
 * 방 id 형식이 아닌 대화 id 는 예전 규칙 그대로 둔다.
 */
export function deriveKAuthorConversationId(
  authorId: AuthorId,
  conversationId: string,
  selfUserId: AuthorId,
): ConversationId {
  // 방 축 — 양쪽이 같은 값. 관점 보정 불필요.
  if (isSecretDirectRoomId(conversationId)) return conversationId as ConversationId;
  // v2 하위 호환 (peer 축) — 상대가 작성자면 K_author 의 recipient 는 나다.
  return authorId === selfUserId ? conversationId : selfUserId;
}

/**
 * row 의 `peer_user_id` — 이 메시지가 속한 대화의 **상대**.
 *
 * 1:1 봉투의 두 끝 중 내가 아닌 쪽을 고른다. 내가 보낸 것이면 recipient, 받은
 * 것이면 sender다. 지금은 이 값이 `conversation_id` 와 항상 같지만(대화 id 가 곧
 * 상대 이름이라서), **방 축으로 가면 갈라진다** — 그때도 이 계산은 그대로
 * 유효하므로 다음 단계에서 손댈 곳이 없다.
 *
 * 나에게 보내는 대화(sender=recipient=self)면 self 를 돌려준다 — 그 경우 상대도
 * 나 자신이라 축이 어긋나지 않는다.
 */
function peerUserIdOf(message: NormalMessage, selfUserId: AuthorId): string {
  return message.senderId === selfUserId ? message.recipientId : message.senderId;
}

// ─── SQLite backend ─────────────────────────────────────────────────

/**
 * SQLCipher + K_author 이중 봉인 DAO.
 *
 * 저장 흐름:
 *   1. caller 가 `NormalMessage { bodyText, senderId, conversationId, ... }` 넘김
 *   2. author = senderId · K_author lookup
 *   3. K_author 있음 → AES-256-GCM (nonce=TRNG(12), aad=roomId||author||messageId)
 *      · ciphertext + tag 를 · BLOB 컬럼 · body_text 는 NULL
 *   4. K_author 없음:
 *        · author == selfUserId → `kauthor_missing_self` error 즉시 throw
 *          (자기 모듈은 붙어 있어야 · 자기 K_author 획득 가능해야 정상)
 *        · author != selfUserId → `kauthor_missing_remote` error · caller 는
 *          pending queue 로 · 상대 K_author 획득 후 · flushPending 재시도
 *   5. bodyText === null (media-only) 인 경우 · 봉인 skip · body_text NULL
 *
 * 조회 흐름:
 *   1. row load
 *   2. ciphertext_kauthor NULL 이고 body_text NULL → media-only · bodyText=null 반환
 *   3. ciphertext_kauthor 있음 → K_author lookup
 *        · 있음 → 복호 · 성공하면 bodyText=plaintext string · 실패하면 잠금 반환
 *        · 없음 → `lockedByAuthorId=author_user_id` 세팅 · bodyText=null 반환
 */
export class SqliteSecretSignalMessageDao implements SecretSignalMessageDao {
  private db: SQLite.SQLiteDatabase | null = null;
  private readonly encryptionKey: Uint8Array | null;
  private readonly ownKey: boolean;
  private readonly selfUserId: AuthorId;
  private readonly lookupKAuthor: KAuthorLookup;
  private readonly pending = new Map<AuthorId, PendingSecretSignalInsert[]>();

  constructor(params: {
    dbName?: string;
    encryptionKey?: Uint8Array;
    selfUserId: AuthorId;
    lookupKAuthor: KAuthorLookup;
  }) {
    this.selfUserId = params.selfUserId;
    this.lookupKAuthor = params.lookupKAuthor;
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

  /**
   * 공유 핸들 획득. 파일은 비밀 그룹 DAO 와 같은 것을 쓰므로 커넥션도 하나다
   * (`secret-message-db-handle.ts` 주석 참고 — 각자 열면 서로의 핸들을 닫는다).
   *
   * Schema version gate · Phase 1 (v1 = 평문 body) DB 파일 감지 · caller 가
   * 재생성하도록 · 명시 error. self-heal wrapper 가 · 파일 삭제 재시도.
   */
  async open(): Promise<void> {
    if (this.db !== null) return;
    const key = this.encryptionKey ?? (await getSecretSignalMessageDbKey());
    try {
      this.db = await acquireSecretMessageDb({
        dbName: this.dbName,
        encryptionKey: key,
        label: 'SecretSignalMessageDao',
        expectedVersion: SCHEMA_VERSION,
        createSchema: async (database) => {
          await database.execAsync(CREATE_MESSAGES);
          await database.execAsync(CREATE_MESSAGES_INDEX);
          await database.execAsync(CREATE_MESSAGES_AUTHOR_INDEX);
          await database.execAsync(CREATE_READS);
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
      throw new Error('SecretSignalMessageDao: not opened — call open() first');
    }
    return this.db;
  }

  /**
   * AAD · K_author 축 id || authorId || messageId · row 를 · 다른 대화 · 다른 작성자
   * · 다른 messageId 로 · replay/cut-paste 하지 못하도록 · 봉인 대상 컨텍스트
   * 를 · 인증 데이터로 · 얹는다. Nonce 는 · 봉인마다 · TRNG(12).
   *
   * ⚠️ 축 값이 바뀌면 **옛 row 는 복호가 불가능해진다** (AAD 불일치 → tag 검증
   * 실패). 그래서 방 축 전환은 SCHEMA_VERSION 을 올려 파일 재생성과 함께 간다
   * (파일 상단 v3 주석).
   */
  private buildAad(
    kauthorConversationId: ConversationId,
    authorId: AuthorId,
    messageId: string,
  ): Uint8Array {
    return new TextEncoder().encode(`${kauthorConversationId}|${authorId}|${messageId}`);
  }

  async insertMessage(message: NormalMessage): Promise<void> {
    const database = this.requireDb();
    const authorId = message.senderId;
    // K_author 축 · row 의 non-author (§3.3 `memory_K_author[A_id][R_id]`).
    // DB 축(conversation_id) 과 아직 다른 값이다 — deriveKAuthorConversationId 참조.
    const kauthorConversationId = deriveKAuthorConversationId(
      authorId,
      message.conversationId,
      this.selfUserId,
    );
    const peerUserId = peerUserIdOf(message, this.selfUserId);

    let ciphertext: Uint8Array | null = null;
    let nonce: Uint8Array | null = null;

    // body 가 있을 때만 봉인. media-only (bodyText === null) 는 · 봉인 skip.
    if (message.bodyText !== null) {
      const kAuthor = this.lookupKAuthor(authorId, kauthorConversationId);
      if (kAuthor === null) {
        const kind: SecretSignalInsertErrorKind =
          authorId === this.selfUserId ? 'kauthor_missing_self' : 'kauthor_missing_remote';
        // 상대 K_author 미획득 → pending queue 로 자동 enqueue · caller 가
        // 예외를 catch 해서 · 다시 넣을 필요 없음. 자기 K_author 미획득은 ·
        // 큐에 넣어도 · 자기 모듈이 언젠가 붙어야 · 회복 · 동일 규율 적용.
        this.enqueuePending(authorId, message);
        throw new SecretSignalInsertError(kind, {
          authorId,
          kauthorConversationId,
          conversationId: message.conversationId,
          messageId: message.messageId,
        });
      }
      nonce = randomBytes(12);
      const plaintext = new TextEncoder().encode(message.bodyText);
      const aad = this.buildAad(kauthorConversationId, authorId, message.messageId);
      try {
        ciphertext = aeadEncrypt(kAuthor, nonce, plaintext, aad);
      } finally {
        plaintext.fill(0);
      }
    }

    await database.runAsync(
      `INSERT OR REPLACE INTO secret_signal_messages
        (message_id, conversation_id, peer_user_id, sender_id, recipient_id, author_user_id,
         ciphertext_kauthor, nonce_kauthor, body_text, timestamp, status,
         error_message, media_attachment_id, media_content_type, media_original_size,
         envelope_message_number)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        message.messageId,
        message.conversationId,
        peerUserId,
        message.senderId,
        message.recipientId,
        authorId,
        ciphertext,
        nonce,
        // body 는 봉인되었으면 NULL, media-only 이면 원래 null 그대로.
        null,
        message.timestamp,
        message.status,
        message.errorMessage ?? null,
        message.mediaAttachmentId ?? null,
        message.mediaContentType ?? null,
        message.mediaOriginalSize ?? null,
        message.envelopeMessageNumber ?? null,
      ],
    );
  }

  async updateStatus(
    messageId: string,
    status: NormalMessageStatus,
    error?: string,
  ): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(
      `UPDATE secret_signal_messages SET status = ?, error_message = ? WHERE message_id = ?;`,
      [status, error ?? null, messageId],
    );
  }

  async loadByConversation(conversationId: string, limit?: number): Promise<NormalMessage[]> {
    const database = this.requireDb();
    if (typeof limit === 'number' && limit >= 0) {
      const rows = await database.getAllAsync<SecretSignalMessageRow>(
        `SELECT message_id, conversation_id, peer_user_id, sender_id, recipient_id, author_user_id,
                ciphertext_kauthor, nonce_kauthor, body_text, timestamp, status,
                error_message, media_attachment_id, media_content_type,
                media_original_size, envelope_message_number
          FROM secret_signal_messages WHERE conversation_id = ?
          ORDER BY timestamp DESC, message_id DESC
          LIMIT ?;`,
        [conversationId, limit],
      );
      return rows.map((row) => this.rowToMessage(row)).reverse();
    }
    const rows = await database.getAllAsync<SecretSignalMessageRow>(
      `SELECT message_id, conversation_id, peer_user_id, sender_id, recipient_id, author_user_id,
              ciphertext_kauthor, nonce_kauthor, body_text, timestamp, status,
              error_message, media_attachment_id, media_content_type,
              media_original_size, envelope_message_number
        FROM secret_signal_messages WHERE conversation_id = ?
        ORDER BY timestamp ASC, message_id ASC;`,
      [conversationId],
    );
    return rows.map((row) => this.rowToMessage(row));
  }

  async loadByConversationBefore(
    conversationId: string,
    before: MessageCursor,
    limit: number,
  ): Promise<NormalMessage[]> {
    const database = this.requireDb();
    // 쪽 단위 — 이 쪽에 든 행만 푼다(`message-page`). 정렬 · 경계는 loadByConversation 과 같다.
    const rows = await database.getAllAsync<SecretSignalMessageRow>(
      `SELECT message_id, conversation_id, peer_user_id, sender_id, recipient_id, author_user_id,
              ciphertext_kauthor, nonce_kauthor, body_text, timestamp, status,
              error_message, media_attachment_id, media_content_type,
              media_original_size, envelope_message_number
        FROM secret_signal_messages
        WHERE conversation_id = ? AND (timestamp < ? OR (timestamp = ? AND message_id < ?))
        ORDER BY timestamp DESC, message_id DESC
        LIMIT ?;`,
      [conversationId, before.timestamp, before.timestamp, before.messageId, limit],
    );
    return rows.map((row) => this.rowToMessage(row)).reverse();
  }

  async loadOwnUnsentByConversation(
    conversationId: string,
    senderId: string,
  ): Promise<NormalMessage[]> {
    const database = this.requireDb();
    const rows = await database.getAllAsync<SecretSignalMessageRow>(
      `SELECT message_id, conversation_id, peer_user_id, sender_id, recipient_id, author_user_id,
              ciphertext_kauthor, nonce_kauthor, body_text, timestamp, status,
              error_message, media_attachment_id, media_content_type,
              media_original_size, envelope_message_number
        FROM secret_signal_messages
        WHERE conversation_id = ? AND sender_id = ? AND status IN ('pending', 'sending', 'failed')
        ORDER BY timestamp ASC, message_id ASC;`,
      [conversationId, senderId],
    );
    return rows.map((row) => this.rowToMessage(row));
  }

  async loadAllConversationSummaries(): Promise<NormalConversationSummary[]> {
    const database = this.requireDb();
    // Summary preview 는 · body 봉인 상태에서는 · 직접 노출 불가. author_user_id
    // 는 · 유출해도 무방 (X3DH 참여자 id 는 · 서버가 · 이미 앎). preview 필드는
    // K_author 획득 상태에 따라 · 복호 시도 · 없으면 · locked sentinel string.
    interface SummaryRow {
      conversation_id: string;
      peer_user_id: string;
      last_message_at: number | null;
      last_author_id: string | null;
      last_ciphertext: Uint8Array | null;
      last_nonce: Uint8Array | null;
      last_message_id: string | null;
      last_body_text: string | null;
      unread_count: number;
    }
    const rows = await database.getAllAsync<SummaryRow>(
      `SELECT
         m.conversation_id AS conversation_id,
         -- GROUP BY conversation_id 라 이 방의 어느 row 를 집어도 같은 값이다
         -- (한 방의 상대는 하나). MIN 은 SQLite 의 bare-column 모호성을 없애려는
         -- 결정성 장치일 뿐 크기에 의미가 없다.
         MIN(m.peer_user_id) AS peer_user_id,
         (SELECT timestamp FROM secret_signal_messages
           WHERE conversation_id = m.conversation_id
           ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_message_at,
         (SELECT author_user_id FROM secret_signal_messages
           WHERE conversation_id = m.conversation_id
           ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_author_id,
         (SELECT ciphertext_kauthor FROM secret_signal_messages
           WHERE conversation_id = m.conversation_id
           ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_ciphertext,
         (SELECT nonce_kauthor FROM secret_signal_messages
           WHERE conversation_id = m.conversation_id
           ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_nonce,
         (SELECT message_id FROM secret_signal_messages
           WHERE conversation_id = m.conversation_id
           ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_message_id,
         (SELECT body_text FROM secret_signal_messages
           WHERE conversation_id = m.conversation_id
           ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_body_text,
         -- 미읽음 = "이 방에서 **상대가** 보낸, 마지막 읽음 이후 메시지".
         -- 예전엔 m2.sender_id = m.conversation_id 였다 — 대화 id 가 곧 상대
         -- 이름이라는 peer 축 전제다. 방 축에서는 그 등식이 영영 거짓이 되므로
         -- (방 id 는 해시) 배지가 **영구히 0** 이 된다. peer_user_id 로 센다.
         (SELECT COUNT(*) FROM secret_signal_messages m2
           WHERE m2.conversation_id = m.conversation_id
             AND m2.sender_id = m2.peer_user_id
             AND m2.timestamp >
                 COALESCE(
                   (SELECT last_read_at FROM secret_signal_conversation_reads r
                     WHERE r.conversation_id = m.conversation_id),
                   0
                 )
         ) AS unread_count
       FROM secret_signal_messages m
       GROUP BY m.conversation_id
       ORDER BY last_message_at DESC;`,
    );
    return rows.map((row) => {
      let preview: string | null = null;
      if (row.last_body_text !== null) {
        // media-only · 시스템 메시지 (미봉인) 는 · body_text 필드 그대로.
        preview = row.last_body_text;
      } else if (
        row.last_ciphertext !== null &&
        row.last_nonce !== null &&
        row.last_author_id !== null &&
        row.last_message_id !== null
      ) {
        const kauthorConversationId = deriveKAuthorConversationId(
          row.last_author_id as AuthorId,
          row.conversation_id,
          this.selfUserId,
        );
        const kAuthor = this.lookupKAuthor(row.last_author_id as AuthorId, kauthorConversationId);
        if (kAuthor !== null) {
          const aad = this.buildAad(kauthorConversationId, row.last_author_id, row.last_message_id);
          const plain = aeadDecrypt(kAuthor, row.last_nonce, row.last_ciphertext, aad);
          preview = plain === null ? null : new TextDecoder().decode(plain);
          if (plain !== null) plain.fill(0);
        }
      }
      return {
        conversationId: row.conversation_id,
        peerUserId: row.peer_user_id,
        peerDisplayName: null,
        lastMessagePreview: preview,
        lastMessageAt: row.last_message_at,
        unreadCount: row.unread_count,
      };
    });
  }

  async markConversationRead(conversationId: string, now: number): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(
      `INSERT OR REPLACE INTO secret_signal_conversation_reads (conversation_id, last_read_at)
        VALUES (?, ?);`,
      [conversationId, now],
    );
  }

  async deleteConversation(conversationId: string): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM secret_signal_messages WHERE conversation_id = ?;`, [
      conversationId,
    ]);
    await database.runAsync(
      `DELETE FROM secret_signal_conversation_reads WHERE conversation_id = ?;`,
      [conversationId],
    );
    // pending 큐도 · 해당 방 소속 · plaintext 사본 zeroize.
    for (const [authorId, list] of Array.from(this.pending.entries())) {
      const kept: PendingSecretSignalInsert[] = [];
      for (const p of list) {
        if (p.message.conversationId === conversationId) {
          p.plaintextBody.fill(0);
        } else {
          kept.push(p);
        }
      }
      if (kept.length === 0) this.pending.delete(authorId);
      else this.pending.set(authorId, kept);
    }
  }

  async hasMessage(messageId: string): Promise<boolean> {
    const database = this.requireDb();
    const row = await database.getFirstAsync<{ one: number }>(
      `SELECT 1 AS one FROM secret_signal_messages WHERE message_id = ? LIMIT 1;`,
      [messageId],
    );
    return row !== null;
  }

  async deleteMessage(messageId: string): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM secret_signal_messages WHERE message_id = ?;`, [
      messageId,
    ]);
    // pending 큐에도 · 같은 messageId 가 있으면 · plaintext 사본 zeroize · 제거.
    for (const [authorId, list] of Array.from(this.pending.entries())) {
      const kept: PendingSecretSignalInsert[] = [];
      for (const p of list) {
        if (p.message.messageId === messageId) {
          p.plaintextBody.fill(0);
        } else {
          kept.push(p);
        }
      }
      if (kept.length === 0) this.pending.delete(authorId);
      else this.pending.set(authorId, kept);
    }
  }

  async updateMessageBody(
    messageId: string,
    newCiphertext: Uint8Array,
    newNonce: Uint8Array,
  ): Promise<void> {
    const database = this.requireDb();
    // body_text 는 · 항상 · NULL · 봉인된 · body · 규율 유지 · 평문이 · DB 에 · 절대 · 남지 않게.
    await database.runAsync(
      `UPDATE secret_signal_messages
        SET ciphertext_kauthor = ?, nonce_kauthor = ?, body_text = NULL
        WHERE message_id = ?;`,
      [newCiphertext, newNonce, messageId],
    );
  }

  async wipeAll(): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM secret_signal_messages;`);
    await database.runAsync(`DELETE FROM secret_signal_conversation_reads;`);
    this.clearPending();
  }

  // ─── Pending queue ──────────────────────────────────────────────

  private enqueuePending(authorId: AuthorId, message: NormalMessage): void {
    if (message.bodyText === null) return;
    const plaintextBody = new TextEncoder().encode(message.bodyText);
    const list = this.pending.get(authorId) ?? [];
    list.push({
      // shallow copy · caller 가 나중에 변형해도 · queue 안의 · 원본 유지.
      message: { ...message },
      plaintextBody,
      enqueuedAt: Date.now(),
    });
    this.pending.set(authorId, list);
  }

  async flushPendingForAuthor(authorId: AuthorId): Promise<number> {
    const list = this.pending.get(authorId);
    if (list === undefined || list.length === 0) return 0;
    const remaining: PendingSecretSignalInsert[] = [];
    let flushed = 0;
    for (const pending of list) {
      const kauthorConversationId = deriveKAuthorConversationId(
        authorId,
        pending.message.conversationId,
        this.selfUserId,
      );
      const kAuthor = this.lookupKAuthor(authorId, kauthorConversationId);
      if (kAuthor === null) {
        remaining.push(pending);
        continue;
      }
      try {
        // insertMessage 는 · 다시 · lookupKAuthor 를 · 호출한다 · 지금 · 있음
        // 이 · 확인되었으므로 · 재봉인 후 · 성공. plaintext 사본은 · 여기서
        // 마지막까지 · zeroize.
        await this.insertMessage({ ...pending.message });
        pending.plaintextBody.fill(0);
        flushed += 1;
      } catch (err) {
        // 저장 자체 실패 (SQLite I/O 등) · 다음 flush 에서 재시도.
        remaining.push(pending);
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn(
            '[secret-signal-message-db] flushPending insert failed · retaining',
            (err as Error).message ?? String(err),
          );
        }
      }
    }
    if (remaining.length === 0) this.pending.delete(authorId);
    else this.pending.set(authorId, remaining);
    return flushed;
  }

  pendingCountForAuthor(authorId: AuthorId): number {
    return this.pending.get(authorId)?.length ?? 0;
  }

  clearPending(): void {
    for (const list of this.pending.values()) {
      for (const p of list) p.plaintextBody.fill(0);
    }
    this.pending.clear();
  }

  // ─── Row 변환 ───────────────────────────────────────────────────

  private rowToMessage(row: SecretSignalMessageRow): NormalMessage {
    let bodyText: string | null = null;
    let lockedByAuthorId: string | undefined;

    if (row.ciphertext_kauthor !== null && row.nonce_kauthor !== null) {
      const kauthorConversationId = deriveKAuthorConversationId(
        row.author_user_id as AuthorId,
        row.conversation_id,
        this.selfUserId,
      );
      const kAuthor = this.lookupKAuthor(row.author_user_id as AuthorId, kauthorConversationId);
      if (kAuthor === null) {
        lockedByAuthorId = row.author_user_id;
      } else {
        const aad = this.buildAad(kauthorConversationId, row.author_user_id, row.message_id);
        const plain = aeadDecrypt(kAuthor, row.nonce_kauthor, row.ciphertext_kauthor, aad);
        if (plain === null) {
          // Tag 검증 실패 · 잠금과 같은 UX (내용 unshowable) · 다만 로그로
          // 표기해 · 실제 crypto 이슈면 · 조기 발견 가능.
          lockedByAuthorId = row.author_user_id;
          if (typeof __DEV__ !== 'undefined' && __DEV__) {
            console.warn(
              '[secret-signal-message-db] AES-GCM decrypt failed · treating as locked',
              row.message_id,
            );
          }
        } else {
          bodyText = new TextDecoder().decode(plain);
          plain.fill(0);
        }
      }
    } else if (row.body_text !== null) {
      // media-only · 시스템 메시지 (미봉인) · 그대로 사용.
      bodyText = row.body_text;
    }

    const message: NormalMessage = {
      messageId: row.message_id,
      conversationId: row.conversation_id,
      senderId: row.sender_id,
      recipientId: row.recipient_id,
      bodyText,
      timestamp: row.timestamp,
      status: row.status as NormalMessageStatus,
    };
    if (lockedByAuthorId !== undefined) message.lockedByAuthorId = lockedByAuthorId;
    if (row.error_message !== null) message.errorMessage = row.error_message;
    if (row.media_attachment_id !== null) message.mediaAttachmentId = row.media_attachment_id;
    if (row.media_content_type !== null) message.mediaContentType = row.media_content_type;
    if (row.media_original_size !== null) message.mediaOriginalSize = row.media_original_size;
    if (row.envelope_message_number !== null) {
      message.envelopeMessageNumber = row.envelope_message_number;
    }
    return message;
  }
}

// ─── In-memory backend (SQLCipher 미활성 · 테스트) ─────────────────

/**
 * In-memory DAO · SQLCipher 없어도 · 봉인/복호는 · 동일하게 · K_author 로 수행.
 * 서버 SoT 관점 · rows 는 재시작 시 · 소실 · Signal 재수신으로 회복.
 */
export class InMemorySecretSignalMessageDao implements SecretSignalMessageDao {
  private readonly base: InMemoryNormalMessageDao;
  private readonly selfUserId: AuthorId;
  private readonly lookupKAuthor: KAuthorLookup;
  private readonly ciphertextByMessageId = new Map<
    string,
    {
      ciphertext: Uint8Array;
      nonce: Uint8Array;
      authorId: AuthorId;
      kauthorConversationId: ConversationId;
      conversationId: string;
    }
  >();
  private readonly pending = new Map<AuthorId, PendingSecretSignalInsert[]>();

  constructor(params: { selfUserId: AuthorId; lookupKAuthor: KAuthorLookup }) {
    this.base = new InMemoryNormalMessageDao();
    this.selfUserId = params.selfUserId;
    this.lookupKAuthor = params.lookupKAuthor;
  }

  async open(): Promise<void> {
    await this.base.open();
  }

  async close(): Promise<void> {
    this.clearPending();
    await this.base.close();
  }

  private buildAad(
    kauthorConversationId: ConversationId,
    authorId: AuthorId,
    messageId: string,
  ): Uint8Array {
    return new TextEncoder().encode(`${kauthorConversationId}|${authorId}|${messageId}`);
  }

  async insertMessage(message: NormalMessage): Promise<void> {
    const authorId = message.senderId;
    const kauthorConversationId = deriveKAuthorConversationId(
      authorId,
      message.conversationId,
      this.selfUserId,
    );
    let sanitized: NormalMessage = { ...message };
    if (message.bodyText !== null) {
      const kAuthor = this.lookupKAuthor(authorId, kauthorConversationId);
      if (kAuthor === null) {
        this.enqueuePending(authorId, message);
        const kind: SecretSignalInsertErrorKind =
          authorId === this.selfUserId ? 'kauthor_missing_self' : 'kauthor_missing_remote';
        throw new SecretSignalInsertError(kind, {
          authorId,
          kauthorConversationId,
          conversationId: message.conversationId,
          messageId: message.messageId,
        });
      }
      const nonce = randomBytes(12);
      const plaintext = new TextEncoder().encode(message.bodyText);
      const aad = this.buildAad(kauthorConversationId, authorId, message.messageId);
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
        kauthorConversationId,
        conversationId: message.conversationId,
      });
      // Base 는 · body 없이 · 메타만 유지 (join key 는 · messageId).
      sanitized = { ...message, bodyText: null };
    }
    await this.base.insertMessage(sanitized);
  }

  async updateStatus(
    messageId: string,
    status: NormalMessageStatus,
    error?: string,
  ): Promise<void> {
    await this.base.updateStatus(messageId, status, error);
  }

  async loadByConversation(conversationId: string, limit?: number): Promise<NormalMessage[]> {
    const raw = await this.base.loadByConversation(conversationId, limit);
    return raw.map((m) => this.hydrateBody(m));
  }

  async loadByConversationBefore(
    conversationId: string,
    before: MessageCursor,
    limit: number,
  ): Promise<NormalMessage[]> {
    const older = (await this.base.loadByConversation(conversationId)).filter((m) =>
      isOlderThanCursor(m, before),
    );
    return older.slice(Math.max(0, older.length - limit)).map((m) => this.hydrateBody(m));
  }

  async loadOwnUnsentByConversation(
    conversationId: string,
    senderId: string,
  ): Promise<NormalMessage[]> {
    return (await this.base.loadByConversation(conversationId))
      .filter((m) => m.senderId === senderId && UNSENT_STATUSES.includes(m.status))
      .map((m) => this.hydrateBody(m));
  }

  async loadAllConversationSummaries(): Promise<NormalConversationSummary[]> {
    const summaries = await this.base.loadAllConversationSummaries();
    // In-memory · preview 도 · SQLite backend 와 · 동일 시맨틱 유지.
    return Promise.all(
      summaries.map(async (s) => {
        const messages = await this.base.loadByConversation(s.conversationId, 1);
        const last = messages.at(-1);
        if (last === undefined) return s;
        const hydrated = this.hydrateBody(last);
        return {
          ...s,
          // base 는 `peerUserId = conversationId` 로 채운다 — 대화 id 가 곧 상대라는
          // peer 축 전제다. 방 축(`sd_…`)에서는 그 등식이 영영 거짓이라 그대로 두면
          // 목록·헤더가 **방 id 를 상대 이름으로** 그린다. SQLite backend 와 같은
          // 규칙(봉투에서 내가 아닌 쪽)으로 다시 센다.
          peerUserId: peerUserIdOf(last, this.selfUserId),
          lastMessagePreview: hydrated.lockedByAuthorId !== undefined ? null : hydrated.bodyText,
        };
      }),
    );
  }

  async markConversationRead(conversationId: string, now: number): Promise<void> {
    await this.base.markConversationRead(conversationId, now);
  }

  async deleteConversation(conversationId: string): Promise<void> {
    await this.base.deleteConversation(conversationId);
    for (const [messageId, entry] of Array.from(this.ciphertextByMessageId.entries())) {
      if (entry.conversationId === conversationId) {
        entry.ciphertext.fill(0);
        entry.nonce.fill(0);
        this.ciphertextByMessageId.delete(messageId);
      }
    }
    for (const [authorId, list] of Array.from(this.pending.entries())) {
      const kept: PendingSecretSignalInsert[] = [];
      for (const p of list) {
        if (p.message.conversationId === conversationId) {
          p.plaintextBody.fill(0);
        } else {
          kept.push(p);
        }
      }
      if (kept.length === 0) this.pending.delete(authorId);
      else this.pending.set(authorId, kept);
    }
  }

  async hasMessage(messageId: string): Promise<boolean> {
    return this.base.hasMessage(messageId);
  }

  async deleteMessage(messageId: string): Promise<void> {
    await this.base.deleteMessage(messageId);
    const entry = this.ciphertextByMessageId.get(messageId);
    if (entry !== undefined) {
      entry.ciphertext.fill(0);
      entry.nonce.fill(0);
      this.ciphertextByMessageId.delete(messageId);
    }
    for (const [authorId, list] of Array.from(this.pending.entries())) {
      const kept: PendingSecretSignalInsert[] = [];
      for (const p of list) {
        if (p.message.messageId === messageId) {
          p.plaintextBody.fill(0);
        } else {
          kept.push(p);
        }
      }
      if (kept.length === 0) this.pending.delete(authorId);
      else this.pending.set(authorId, kept);
    }
  }

  async updateMessageBody(
    messageId: string,
    newCiphertext: Uint8Array,
    newNonce: Uint8Array,
  ): Promise<void> {
    const existing = this.ciphertextByMessageId.get(messageId);
    if (existing === undefined) return; // idempotent · row 없으면 · no-op.
    // 기존 봉인 사본 zeroize · 새 ciphertext/nonce 로 교체 · authorId · kauthorConversationId 는 유지.
    existing.ciphertext.fill(0);
    existing.nonce.fill(0);
    this.ciphertextByMessageId.set(messageId, {
      ciphertext: new Uint8Array(newCiphertext),
      nonce: new Uint8Array(newNonce),
      authorId: existing.authorId,
      kauthorConversationId: existing.kauthorConversationId,
      conversationId: existing.conversationId,
    });
  }

  async wipeAll(): Promise<void> {
    await this.base.wipeAll();
    for (const entry of this.ciphertextByMessageId.values()) {
      entry.ciphertext.fill(0);
      entry.nonce.fill(0);
    }
    this.ciphertextByMessageId.clear();
    this.clearPending();
  }

  async flushPendingForAuthor(authorId: AuthorId): Promise<number> {
    const list = this.pending.get(authorId);
    if (list === undefined || list.length === 0) return 0;
    const remaining: PendingSecretSignalInsert[] = [];
    let flushed = 0;
    for (const pending of list) {
      const kauthorConversationId = deriveKAuthorConversationId(
        authorId,
        pending.message.conversationId,
        this.selfUserId,
      );
      const kAuthor = this.lookupKAuthor(authorId, kauthorConversationId);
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
    if (remaining.length === 0) this.pending.delete(authorId);
    else this.pending.set(authorId, remaining);
    return flushed;
  }

  pendingCountForAuthor(authorId: AuthorId): number {
    return this.pending.get(authorId)?.length ?? 0;
  }

  clearPending(): void {
    for (const list of this.pending.values()) {
      for (const p of list) p.plaintextBody.fill(0);
    }
    this.pending.clear();
  }

  private enqueuePending(authorId: AuthorId, message: NormalMessage): void {
    if (message.bodyText === null) return;
    const plaintextBody = new TextEncoder().encode(message.bodyText);
    const list = this.pending.get(authorId) ?? [];
    list.push({
      message: { ...message },
      plaintextBody,
      enqueuedAt: Date.now(),
    });
    this.pending.set(authorId, list);
  }

  private hydrateBody(message: NormalMessage): NormalMessage {
    const entry = this.ciphertextByMessageId.get(message.messageId);
    if (entry === undefined) return message;
    const kAuthor = this.lookupKAuthor(entry.authorId, entry.kauthorConversationId);
    if (kAuthor === null) {
      return { ...message, bodyText: null, lockedByAuthorId: entry.authorId };
    }
    const aad = this.buildAad(entry.kauthorConversationId, entry.authorId, message.messageId);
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

export interface SqliteSecretSignalDaoParams {
  selfUserId: AuthorId;
  lookupKAuthor: KAuthorLookup;
}

/**
 * SQLCipher DAO 를 · open · 실패 (schema mismatch · key mismatch) 시 · DB 파일
 * 삭제 후 · 재오픈. 여전히 실패면 · null (상위 factory 가 · in-memory fallback).
 * Phase 1 → Phase 2 schema 전환 시 · migration 불가 · 파일 삭제 규율은 · 위 §
 * 문서 상단 · 근거 · 서버 SoT · 로컬 히스토리 재수신으로 회복.
 */
export async function sqliteSecretSignalMessageDaoIfEncrypted(
  params: SqliteSecretSignalDaoParams,
): Promise<SecretSignalMessageDao | null> {
  const key = await getSecretSignalMessageDbKey();
  const dao = new SqliteSecretSignalMessageDao({
    encryptionKey: key,
    selfUserId: params.selfUserId,
    lookupKAuthor: params.lookupKAuthor,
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
      '[secret-signal-message-db] mismatch (key or schema) · deleting stale DB · retrying',
      (err as Error).message ?? String(err),
    );
    try {
      // 파일을 지우기 전에 열린 커넥션을 확실히 닫는다 — 열린 채로 지우면
      // 다른 DAO 가 들고 있던 핸들이 무효가 되어 이후 모든 쿼리가 NPE 로 죽는다.
      await forceCloseSecretMessageDb(SECRET_SIGNAL_MESSAGE_DB_NAME);
      await SQLite.deleteDatabaseAsync(SECRET_SIGNAL_MESSAGE_DB_NAME);
    } catch (deleteErr) {
      console.warn(
        '[secret-signal-message-db] delete of stale DB failed:',
        (deleteErr as Error).message ?? String(deleteErr),
      );
      return null;
    }
    try {
      const freshKey = await getSecretSignalMessageDbKey();
      const fresh = new SqliteSecretSignalMessageDao({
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
          '[secret-signal-message-db] retry after delete failed:',
          (retryErr as Error).message ?? String(retryErr),
        );
      }
      return null;
    }
  }
}

/**
 * Logout · DB 파일 삭제 (best-effort).
 */
export async function deleteSecretSignalMessageDatabase(): Promise<void> {
  try {
    await forceCloseSecretMessageDb(SECRET_SIGNAL_MESSAGE_DB_NAME);
    await SQLite.deleteDatabaseAsync(SECRET_SIGNAL_MESSAGE_DB_NAME);
  } catch {
    // best-effort
  }
}
