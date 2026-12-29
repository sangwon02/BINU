/**
 * NormalMessageDao · Phase 1 M9 · B2 (PROTOCOL_SPEC § 12.1)
 *
 * 일반 채팅(1:1 · Signal Protocol · E2EE) 의 · 로컬 메시지 저장소. SQLCipher 로
 * 봉인된 · 별도 파일 (`binu-normal-messages.db`) 에 · **평문** body 를 저장한다.
 * 왜 평문? — E2EE 는 · wire (server 통신) 층 · 보호만 담당. 저장 층에선 · 렌더
 * 시마다 재복호화하는 · 비밀채팅 규율(secret-message-db.ts)과 다르게 · normal 은
 * 재진입 즉시 · UX 지연 없이 · 표시돼야 하므로 · 캐시 hit path 를 · 짧게 둔다.
 * 파일 층 · SQLCipher 봉인만이 · 유일한 confidentiality 계층.
 *
 * ⚠️ 파일 · 키 규율
 *   • DB 파일 : `binu-normal-messages.db` — secret DB (`binu-secret.db`) 와 · 물리적 분리
 *   • DB 키   : `getNormalMessageDbKey()` — passphrase master 에서 · HKDF info-분리 파생
 *     (session-store 키 · secret-DB 키 · 어느쪽 유출도 · 서로 · 복호화 불가)
 *   • fail-closed : SQLCipher 미활성 빌드(vanilla SQLite)에서는 · open() 이 · reject
 *     → 상위 factory 가 · in-memory fallback 으로 · plaintext 가 · 비암호 디스크에
 *     · 절대 · 닿지 않는다 (`secret-message-db.ts` 와 · 동일 규율).
 *
 * 스키마 — task spec (M9 B2) 그대로:
 *   - `normal_messages` : (message_id PK) · conversation_id · sender · recipient ·
 *     body_text (plaintext) · timestamp · status · error_message · media/envelope 메타.
 *   - `normal_conversation_reads` : (conversation_id PK) · last_read_at · unread 계산용.
 *
 * DAO 는 · UI 프레임워크 무관 · 순수 async 인터페이스. zustand store 가 · 이 위에
 * 반응적 · Map 을 · 얹는다 (`normal-signal-message-store.ts`).
 */

import * as SQLite from 'expo-sqlite';

import { toBase64 } from '@/crypto/encoding';
import { getNormalMessageDbKey } from '@/crypto/normal/keys/passphrase';

import {
  EDIT_ROW_SQL,
  NOT_EDIT_ROW_SQL,
  editTargetNeedle,
  editedPreviewBody,
  isEditBodyText,
  isOwnEditOf,
} from './message-edit';
import type { MessageCursor } from './message-page';
import { isSealedBodyText } from './normal-sealed-envelope';

/** Message status · 서버 ACK · read receipt · 실패 상태를 · UI 로 표출. */
export type NormalMessageStatus = 'pending' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed';

/**
 * 저장 · 로드 layer 의 · 도메인 오브젝트. 서버 wire 스키마(`MessageResponse`)와
 * 분리 — wire 는 · G2 (WS/REST) 가 · 이 DAO 로 · 정규화해서 · 밀어넣는다.
 */
export interface NormalMessage {
  messageId: string;
  /** 1:1 이면 · peer user_id (양측 관점에서 · 같은 값 · G3 정규화 담당). */
  conversationId: string;
  senderId: string;
  recipientId: string;
  /** Plaintext body. null 이면 · media-only 메시지. */
  bodyText: string | null;
  /** ms since epoch. 서버 created_at 을 · G2 가 · 파싱해서 · 넣는다. */
  timestamp: number;
  status: NormalMessageStatus;
  errorMessage?: string;
  mediaAttachmentId?: string;
  mediaContentType?: string;
  mediaOriginalSize?: number;
  /** Signal envelope · N · replay defense · retry 디버깅용. */
  envelopeMessageNumber?: number;
  /**
   * 비밀 채팅 (Option B · Phase 2) 전용 · 작성자 K_author 부재로 복호 불가한
   * 잠금 상태 · UI 는 이 필드가 세팅되어 있으면 "작성자 자리 비움 · 잠김" 표시.
   * 정상 채팅 · 그룹 채팅에서는 항상 undefined.
   */
  lockedByAuthorId?: string;
}

/** 홈 리스트 aggregation · 1:1 은 · conversationId === peerUserId. */
/** 봉인 행을 열 때 필요한 것 — 그 행의 id · 보낸 사람 · 받는 사람(AAD) · 원문. */
export interface SealedPreviewRow {
  messageId: string;
  senderId: string;
  recipientId: string;
  bodyText: string | null;
}

export interface NormalConversationSummary {
  conversationId: string;
  peerUserId: string;
  peerDisplayName: string | null;
  lastMessagePreview: string | null;
  lastMessageAt: number | null;
  unreadCount: number;
  /**
   * 일반 1:1 모듈 보호(2026-11-01) — 마지막 메시지나 그 수정본이 봉인돼 있으면 미리보기를 여기서 만들지
   * 않고 원문을 넘긴다. 목록 훅이 지금 키로 열어 미리보기를 만든다(`presentSummaryPreview`). 봉인된 원문에
   * 수정 글을 얹으면 봉투가 깨진다(`editedPreviewBody`).
   */
  sealedPreview?: { last: SealedPreviewRow; edit: SealedPreviewRow | null };
}

export interface NormalMessageDao {
  /** SQLCipher 검증 · 테이블 CREATE. 성공까지 idempotent. */
  open(): Promise<void>;
  /** Handle close · 캐시된 key sample zeroize. */
  close(): Promise<void>;
  insertMessage(message: NormalMessage): Promise<void>;
  updateStatus(messageId: string, status: NormalMessageStatus, error?: string): Promise<void>;
  /** 오래된 것 먼저 · timestamp ASC · messageId ASC (tiebreak). limit 은 · 최근 N 개만. */
  loadByConversation(conversationId: string, limit?: number): Promise<NormalMessage[]>;
  /**
   * `before` 보다 오래된 메시지 최대 `limit` 개 — 오래된 것부터. 비밀방 화면이 위로 올릴 때
   * 한 쪽씩 읽는다(`message-page`). 선택 — 없으면 store 가 `loadByConversation` 의 limit 을
   * 늘려 읽는다.
   */
  loadByConversationBefore?(
    conversationId: string,
    before: MessageCursor,
    limit: number,
  ): Promise<NormalMessage[]>;
  /**
   * 내가 보냈는데 아직 안 나간(보내는 중 · 실패) 행 — 오래된 것부터. 쪽 단위 store 는 최근 쪽만
   * 읽어 두므로, 방을 열 때 그 밖의 것까지 다시 보내려고 쓴다. 선택.
   */
  loadOwnUnsentByConversation?(conversationId: string, senderId: string): Promise<NormalMessage[]>;
  loadAllConversationSummaries(): Promise<NormalConversationSummary[]>;
  markConversationRead(conversationId: string, now: number): Promise<void>;
  /** 내 다른 기기(PC)에서 읽은 곳까지 — 지금 기준보다 뒤일 때만 올린다(되돌리지 않는다). 선택. */
  advanceConversationRead?(conversationId: string, upTo: number): Promise<void>;
  deleteConversation(conversationId: string): Promise<void>;
  /**
   * 개별 메시지 · 로컬 삭제 · 나에게만 삭제 (delete-self) · 및 · 상대 peer 가
   * `delete` 시그널로 · 모두에게 삭제를 · 요청했을 때 · caller 가 · 호출.
   * 존재하지 않는 messageId 는 · idempotent · no-op.
   */
  deleteMessage(messageId: string): Promise<void>;
  /**
   * 메시지 수정(일반 채팅 · `normal-edit-body-codec`) — 본문 평문을 바꾼다. **작성자가 같고 미디어가
   * 아닌 행만** 바꾼다(SQL 에서 강제 — 남이 내 메시지 id 를 실어 보내도 안 바뀐다). 바뀌었으면 true.
   * 선택 — 비밀 1:1 DAO 는 K_author 재봉인(`updateMessageBody`)을 쓴다.
   */
  updateBodyText?(messageId: string, senderId: string, text: string): Promise<boolean>;
  /**
   * '모듈 없으면 가리기' 를 작성자가 켜거나 껐을 때(2026-11-03) 받은 줄의 본문을 보호 표시로 싸거나 푼다.
   * `updateBodyText` 와 달리 미디어 줄도 바꾼다(화면은 본문만 보고 그린다). 작성자가 같은 줄만. 선택.
   */
  rewriteBodyText?(messageId: string, senderId: string, text: string): Promise<boolean>;
  /**
   * 그 메시지가 이미 있는가. 같은 메시지가 다시 오면(키를 잃은 상대에게 발신자가 최근 메시지를 다시
   * 보냄 · 발신자 재시도) 배지 · 알림 없이 넘기려고 쓴다. 옛 구현이 없을 수 있어 선택이다.
   */
  hasMessage?(messageId: string): Promise<boolean>;
  /**
   * 그 메시지 한 줄 — 없으면 null (2026-11-01). 화면 배열 밖(이전 쪽)의 내 실패 메시지를 자동으로 다시
   * 보내기 직전에 지금 상태를 보려고 쓴다. 옛 구현이 없을 수 있어 선택이다.
   */
  loadMessage?(messageId: string): Promise<NormalMessage | null>;
  /**
   * 원본 `targetId` 를 `authorId` 가 고친 수정본 줄 id (2026-10-31 · `message-edit.ts`). 원본을
   * 지울 때(나에게서 · 모두에게서 · 사라지는 메시지 · 상대의 삭제 신호) 그 수정본도 함께 지우려고
   * 쓴다. 화면에 올린 쪽만 보면 위로 밀려난 수정본을 놓쳐 DB 에서 찾는다. 옛 구현이 없을 수 있어
   * 선택이다. `since` 를 주면 그 시각 이후 줄만 — 수정본은 원본보다 늦다(라임이가 옛 줄마다 방 전체를 훑지 않게).
   */
  findEditRowIds?(
    conversationId: string,
    targetId: string,
    authorId: string,
    since?: number,
  ): Promise<string[]>;
  wipeAll(): Promise<void>;
}

/** 마지막 메시지 · 그 수정본 중 하나라도 봉인돼 있으면 원문을 넘긴다. 둘 다 아니면 undefined. */
function sealedPreviewOf(
  last: SealedPreviewRow | null,
  edit: SealedPreviewRow | null,
): NormalConversationSummary['sealedPreview'] {
  if (last === null) return undefined;
  if (!isSealedBodyText(last.bodyText) && !isSealedBodyText(edit?.bodyText)) return undefined;
  return {
    last: {
      messageId: last.messageId,
      senderId: last.senderId,
      recipientId: last.recipientId,
      bodyText: last.bodyText,
    },
    edit:
      edit === null
        ? null
        : {
            messageId: edit.messageId,
            senderId: edit.senderId,
            recipientId: edit.recipientId,
            bodyText: edit.bodyText,
          },
  };
}

const CREATE_MESSAGES = `CREATE TABLE IF NOT EXISTS normal_messages (
  message_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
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

const CREATE_MESSAGES_INDEX = `CREATE INDEX IF NOT EXISTS idx_normal_messages_conv
  ON normal_messages(conversation_id, timestamp DESC);`;

const CREATE_READS = `CREATE TABLE IF NOT EXISTS normal_conversation_reads (
  conversation_id TEXT PRIMARY KEY,
  last_read_at INTEGER NOT NULL
);`;

/** DB 파일 이름 · secret DB 와 · 물리 분리. logout wipe 도 · 이 이름을 · 그대로 삭제. */
export const NORMAL_MESSAGE_DB_NAME = 'binu-normal-messages.db';

/**
 * PRAGMA key literal · base64 · 따옴표 안전 (알파벳 A-Z a-z 0-9 + / = · quote 없음).
 * `sqlcipher-session-store.ts` 와 · 동일 규율.
 */
function pragmaKeyLiteral(encryptionKey: Uint8Array): string {
  if (encryptionKey.length === 0) {
    throw new Error('NormalMessageDao: empty encryption key');
  }
  return `'${toBase64(encryptionKey)}'`;
}

/** Row 형태 (JSON-serializable · SQLite <-> app 도메인 변환용). */
interface NormalMessageRow {
  message_id: string;
  conversation_id: string;
  sender_id: string;
  recipient_id: string;
  body_text: string | null;
  timestamp: number;
  status: string;
  error_message: string | null;
  media_attachment_id: string | null;
  media_content_type: string | null;
  media_original_size: number | null;
  envelope_message_number: number | null;
}

function rowToMessage(row: NormalMessageRow): NormalMessage {
  const message: NormalMessage = {
    messageId: row.message_id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    bodyText: row.body_text,
    timestamp: row.timestamp,
    status: row.status as NormalMessageStatus,
  };
  if (row.error_message !== null) message.errorMessage = row.error_message;
  if (row.media_attachment_id !== null) message.mediaAttachmentId = row.media_attachment_id;
  if (row.media_content_type !== null) message.mediaContentType = row.media_content_type;
  if (row.media_original_size !== null) message.mediaOriginalSize = row.media_original_size;
  if (row.envelope_message_number !== null) {
    message.envelopeMessageNumber = row.envelope_message_number;
  }
  return message;
}

/**
 * SQLCipher 로 봉인된 · normal-messages DB DAO.
 *
 * `open()` 은 · `sqlcipher-session-store.ts` · `secret-message-db.ts` 와 · 동일한
 * fail-closed 게이트를 · 통과해야만 · 성공한다:
 *   1. PRAGMA key = 도메인 분리된 32B (from `getNormalMessageDbKey()`)
 *   2. PRAGMA cipher_version — 빈 문자열이면 · SQLCipher 미활성 · reject
 *   3. sqlite_master SELECT probe — 잘못된 key 로 · 잠긴 파일이면 · HMAC page 1 fail
 *
 * 실패 · exception 을 · 위로 던지고 · 상위 factory 가 · in-memory 로 fail-close.
 */
export class SqliteNormalMessageDao implements NormalMessageDao {
  private db: SQLite.SQLiteDatabase | null = null;
  private readonly encryptionKey: Uint8Array | null;
  private readonly ownKey: boolean;

  constructor(
    private readonly dbName: string = NORMAL_MESSAGE_DB_NAME,
    encryptionKey?: Uint8Array,
  ) {
    // 테스트에선 · fixed key 를 · 직접 주입 가능. 프로덕션은 · open() 시점에 · 파생.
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
    const key = this.encryptionKey ?? (await getNormalMessageDbKey());
    // ownKey (내부 파생) 은 · try 끝에서 · 우리가 · zeroize. 주입된 key 는 · caller 몫.
    const database = await SQLite.openDatabaseAsync(this.dbName);
    try {
      await database.execAsync(`PRAGMA key = ${pragmaKeyLiteral(key)};`);
      const cipher = await database.getFirstAsync<{ cipher_version: string | null }>(
        'PRAGMA cipher_version;',
      );
      if (!cipher || !cipher.cipher_version) {
        throw new Error(
          'NormalMessageDao: SQLCipher inactive — refusing to persist to plaintext DB',
        );
      }
      // 잘못된 key 시 · HMAC page 1 fail 을 · 실제 SELECT 로 · 표면화.
      try {
        await database.getAllAsync('SELECT name FROM sqlite_master WHERE type = ?', ['table']);
      } catch (error) {
        throw new Error(`NormalMessageDao: key verification failed — ${(error as Error).message}`);
      }
      await database.execAsync(CREATE_MESSAGES);
      await database.execAsync(CREATE_MESSAGES_INDEX);
      await database.execAsync(CREATE_READS);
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
      // 내부 파생 key 는 · handle 이 · 이미 SQLCipher 내부 사본을 만든 뒤이므로 · zeroize.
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
      throw new Error('NormalMessageDao: not opened — call open() first');
    }
    return this.db;
  }

  async insertMessage(message: NormalMessage): Promise<void> {
    const database = this.requireDb();
    // REPLACE upsert · message_id PK · echo/re-fetch 가 · 항상 · 최신을 · 이긴다
    // (secret 저장소와 · 다르게 · normal 은 · 서버가 · SoT — echo 승리 규율).
    await database.runAsync(
      `INSERT OR REPLACE INTO normal_messages
        (message_id, conversation_id, sender_id, recipient_id, body_text, timestamp, status,
         error_message, media_attachment_id, media_content_type, media_original_size,
         envelope_message_number)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        message.messageId,
        message.conversationId,
        message.senderId,
        message.recipientId,
        message.bodyText,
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

  async updateBodyText(messageId: string, senderId: string, text: string): Promise<boolean> {
    const database = this.requireDb();
    const result = await database.runAsync(
      `UPDATE normal_messages SET body_text = ?
        WHERE message_id = ? AND sender_id = ? AND media_attachment_id IS NULL;`,
      [text, messageId, senderId],
    );
    return result.changes > 0;
  }

  async rewriteBodyText(messageId: string, senderId: string, text: string): Promise<boolean> {
    const database = this.requireDb();
    const result = await database.runAsync(
      `UPDATE normal_messages SET body_text = ? WHERE message_id = ? AND sender_id = ?;`,
      [text, messageId, senderId],
    );
    return result.changes > 0;
  }

  async updateStatus(
    messageId: string,
    status: NormalMessageStatus,
    error?: string,
  ): Promise<void> {
    const database = this.requireDb();
    // error 를 · 인자로 · 명시하지 않았으면 · 기존 값을 · 그대로 두기 위해 · COALESCE 사용 X
    // — 여기선 · 규약을 · 단순화: error 미제공 → NULL 리셋 (예: sending → sent 재도전 후 성공).
    await database.runAsync(
      `UPDATE normal_messages SET status = ?, error_message = ? WHERE message_id = ?;`,
      [status, error ?? null, messageId],
    );
  }

  async loadByConversation(conversationId: string, limit?: number): Promise<NormalMessage[]> {
    const database = this.requireDb();
    // 오래된 것 먼저 · timestamp ASC · messageId ASC (같은 ms 도착 대비 · 결정적 순서).
    // limit 이 주어지면 · 최근 N 개만 (DESC 로 뽑고 · JS 에서 · reverse).
    if (typeof limit === 'number' && limit >= 0) {
      const rows = await database.getAllAsync<NormalMessageRow>(
        `SELECT message_id, conversation_id, sender_id, recipient_id, body_text, timestamp,
                status, error_message, media_attachment_id, media_content_type,
                media_original_size, envelope_message_number
          FROM normal_messages WHERE conversation_id = ?
          ORDER BY timestamp DESC, message_id DESC
          LIMIT ?;`,
        [conversationId, limit],
      );
      return rows.map(rowToMessage).reverse();
    }
    const rows = await database.getAllAsync<NormalMessageRow>(
      `SELECT message_id, conversation_id, sender_id, recipient_id, body_text, timestamp,
              status, error_message, media_attachment_id, media_content_type,
              media_original_size, envelope_message_number
        FROM normal_messages WHERE conversation_id = ?
        ORDER BY timestamp ASC, message_id ASC;`,
      [conversationId],
    );
    return rows.map(rowToMessage);
  }

  async loadByConversationBefore(
    conversationId: string,
    before: MessageCursor,
    limit: number,
  ): Promise<NormalMessage[]> {
    const database = this.requireDb();
    // 쪽 단위 — 위로 올릴 때 한 쪽씩 (`message-page`). 정렬 · 경계는 loadByConversation 과 같다.
    const rows = await database.getAllAsync<NormalMessageRow>(
      `SELECT message_id, conversation_id, sender_id, recipient_id, body_text, timestamp,
              status, error_message, media_attachment_id, media_content_type,
              media_original_size, envelope_message_number
        FROM normal_messages
        WHERE conversation_id = ? AND (timestamp < ? OR (timestamp = ? AND message_id < ?))
        ORDER BY timestamp DESC, message_id DESC
        LIMIT ?;`,
      [conversationId, before.timestamp, before.timestamp, before.messageId, limit],
    );
    return rows.map(rowToMessage).reverse();
  }

  async loadOwnUnsentByConversation(
    conversationId: string,
    senderId: string,
  ): Promise<NormalMessage[]> {
    const database = this.requireDb();
    const rows = await database.getAllAsync<NormalMessageRow>(
      `SELECT message_id, conversation_id, sender_id, recipient_id, body_text, timestamp,
              status, error_message, media_attachment_id, media_content_type,
              media_original_size, envelope_message_number
        FROM normal_messages
        WHERE conversation_id = ? AND sender_id = ? AND status IN ('pending', 'sending', 'failed')
        ORDER BY timestamp ASC, message_id ASC;`,
      [conversationId, senderId],
    );
    return rows.map(rowToMessage);
  }

  async loadAllConversationSummaries(): Promise<NormalConversationSummary[]> {
    const database = this.requireDb();
    // Aggregation:
    //   • 방별 · 최신 메시지 (timestamp DESC 첫 row) 를 · preview + last_message_at 로.
    //   • unread : 상대가 보낸 것 중 · last_read_at 이후 · 도착한 것의 · 개수.
    //   • peer  : 1:1 은 · conversation_id === peer_user_id (task spec).
    //   • display_name : 별도 소스 (contacts) 에서 · 상위 계층이 · 붙여준다 (여긴 · null).
    //
    // 자기가 · 보낸 메시지도 · unread 로 세지 않기 위해 · sender_id != peer 를 · 안 쓰고
    // 대신 · sender_id = conversation_id (peer 가 보낸 것) 로 필터. self-id 를 · DAO 가
    // 모르지만 · 1:1 규약상 · conversation_id 가 · peer 이므로 · 이걸로 · 충분.
    //
    // 마지막 메시지를 작성자가 고쳤으면 미리보기는 고친 글이다 (2026-10-31 · `editedPreviewBody`).
    // 수정본은 원본 뒤에 보낸다(발신 시각 클램프) — 마지막 메시지 시각 이후의 줄만 보면 된다.
    interface SummaryRow {
      conversation_id: string;
      last_message_at: number | null;
      last_message_preview: string | null;
      last_message_id?: string | null;
      last_sender_id?: string | null;
      last_recipient_id?: string | null;
      last_edit_body?: string | null;
      last_edit_id?: string | null;
      last_edit_recipient_id?: string | null;
      unread_count: number;
    }
    // 수정본 하위 쿼리의 조건 — 본문 · id · 받는 사람을 같은 줄에서 꺼낸다.
    const lastEditWhere = `e.conversation_id = s.conversation_id
             AND e.timestamp >= s.last_message_at
             AND lower(e.sender_id) = lower(s.last_sender_id)
             AND e.status != 'failed'
             AND ${EDIT_ROW_SQL}
             AND instr(e.body_text, '"messageId":"' || s.last_message_id || '"') > 0
           ORDER BY e.timestamp DESC, e.message_id DESC LIMIT 1`;
    const rows = await database.getAllAsync<SummaryRow>(
      `SELECT
         s.conversation_id AS conversation_id,
         s.last_message_at AS last_message_at,
         s.last_message_preview AS last_message_preview,
         s.last_message_id AS last_message_id,
         s.last_sender_id AS last_sender_id,
         s.last_recipient_id AS last_recipient_id,
         s.unread_count AS unread_count,
         (SELECT e.body_text FROM normal_messages e WHERE ${lastEditWhere}) AS last_edit_body,
         (SELECT e.message_id FROM normal_messages e WHERE ${lastEditWhere}) AS last_edit_id,
         (SELECT e.recipient_id FROM normal_messages e WHERE ${lastEditWhere}) AS last_edit_recipient_id
       FROM (
         SELECT
           m.conversation_id AS conversation_id,
           (SELECT timestamp FROM normal_messages
             WHERE conversation_id = m.conversation_id AND ${NOT_EDIT_ROW_SQL}
             ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_message_at,
           (SELECT body_text FROM normal_messages
             WHERE conversation_id = m.conversation_id AND ${NOT_EDIT_ROW_SQL}
             ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_message_preview,
           (SELECT message_id FROM normal_messages
             WHERE conversation_id = m.conversation_id AND ${NOT_EDIT_ROW_SQL}
             ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_message_id,
           (SELECT sender_id FROM normal_messages
             WHERE conversation_id = m.conversation_id AND ${NOT_EDIT_ROW_SQL}
             ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_sender_id,
           (SELECT recipient_id FROM normal_messages
             WHERE conversation_id = m.conversation_id AND ${NOT_EDIT_ROW_SQL}
             ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_recipient_id,
           (SELECT COUNT(*) FROM normal_messages m2
             WHERE m2.conversation_id = m.conversation_id
               AND ${NOT_EDIT_ROW_SQL}
               AND m2.sender_id = m.conversation_id
               AND m2.timestamp >
                   COALESCE(
                     (SELECT last_read_at FROM normal_conversation_reads r
                       WHERE r.conversation_id = m.conversation_id),
                     0
                   )
           ) AS unread_count
         FROM normal_messages m
         GROUP BY m.conversation_id
       ) s
       ORDER BY s.last_message_at DESC;`,
    );
    return rows.map((row) => {
      const sealedPreview = sealedPreviewOf(
        row.last_message_id && row.last_sender_id
          ? {
              messageId: row.last_message_id,
              senderId: row.last_sender_id,
              recipientId: row.last_recipient_id ?? '',
              bodyText: row.last_message_preview,
            }
          : null,
        row.last_edit_id && row.last_sender_id
          ? {
              messageId: row.last_edit_id,
              senderId: row.last_sender_id,
              recipientId: row.last_edit_recipient_id ?? '',
              bodyText: row.last_edit_body ?? null,
            }
          : null,
      );
      return {
        conversationId: row.conversation_id,
        peerUserId: row.conversation_id,
        peerDisplayName: null,
        lastMessagePreview:
          sealedPreview !== undefined
            ? row.last_message_preview
            : row.last_message_id && row.last_sender_id
              ? editedPreviewBody(
                  {
                    messageId: row.last_message_id,
                    senderId: row.last_sender_id,
                    bodyText: row.last_message_preview,
                  },
                  row.last_edit_body
                    ? { senderId: row.last_sender_id, bodyText: row.last_edit_body }
                    : null,
                )
              : row.last_message_preview,
        lastMessageAt: row.last_message_at,
        unreadCount: row.unread_count,
        ...(sealedPreview !== undefined && { sealedPreview }),
      };
    });
  }

  async markConversationRead(conversationId: string, now: number): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(
      `INSERT OR REPLACE INTO normal_conversation_reads (conversation_id, last_read_at)
        VALUES (?, ?);`,
      [conversationId, now],
    );
  }

  async advanceConversationRead(conversationId: string, upTo: number): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(
      `INSERT INTO normal_conversation_reads (conversation_id, last_read_at) VALUES (?, ?)
        ON CONFLICT(conversation_id) DO UPDATE
        SET last_read_at = MAX(last_read_at, excluded.last_read_at);`,
      [conversationId, upTo],
    );
  }

  async deleteConversation(conversationId: string): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM normal_messages WHERE conversation_id = ?;`, [
      conversationId,
    ]);
    await database.runAsync(`DELETE FROM normal_conversation_reads WHERE conversation_id = ?;`, [
      conversationId,
    ]);
  }

  async deleteMessage(messageId: string): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM normal_messages WHERE message_id = ?;`, [messageId]);
  }

  async loadMessage(messageId: string): Promise<NormalMessage | null> {
    const database = this.requireDb();
    const row = await database.getFirstAsync<NormalMessageRow>(
      `SELECT message_id, conversation_id, sender_id, recipient_id, body_text, timestamp,
              status, error_message, media_attachment_id, media_content_type,
              media_original_size, envelope_message_number
        FROM normal_messages WHERE message_id = ? LIMIT 1;`,
      [messageId],
    );
    return row === null ? null : rowToMessage(row);
  }

  async hasMessage(messageId: string): Promise<boolean> {
    const database = this.requireDb();
    const row = await database.getFirstAsync<{ one: number }>(
      `SELECT 1 AS one FROM normal_messages WHERE message_id = ? LIMIT 1;`,
      [messageId],
    );
    return row !== null;
  }

  async findEditRowIds(
    conversationId: string,
    targetId: string,
    authorId: string,
    since?: number,
  ): Promise<string[]> {
    const database = this.requireDb();
    // SQL 은 후보만 좁힌다(그 방 · 그 사람 · 수정본 · 대상 id 조각). 확정은 `isOwnEditOf`.
    // `since` 는 (방, 시각) 색인의 범위로 — 없으면 방 전체를 본다(지울 때).
    const rows = await database.getAllAsync<{
      message_id: string;
      sender_id: string;
      body_text: string | null;
    }>(
      `SELECT message_id, sender_id, body_text
        FROM normal_messages WHERE conversation_id = ?
          AND lower(sender_id) = lower(?)
          AND ${EDIT_ROW_SQL}
          AND instr(body_text, ?) > 0${since === undefined ? '' : ' AND timestamp >= ?'};`,
      [
        conversationId,
        authorId,
        editTargetNeedle(targetId),
        ...(since === undefined ? [] : [since]),
      ],
    );
    return rows
      .filter((r) =>
        isOwnEditOf({ senderId: r.sender_id, bodyText: r.body_text }, targetId, authorId),
      )
      .map((r) => r.message_id);
  }

  async wipeAll(): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM normal_messages;`);
    await database.runAsync(`DELETE FROM normal_conversation_reads;`);
  }
}

/**
 * In-memory DAO — SQLCipher 비활성 빌드 · 테스트 · fail-close 진입점. 인터페이스만
 * 동일하고 · rows/reads 를 · JS Map 으로 유지. 로그아웃 시 · 인스턴스 폐기.
 */
export class InMemoryNormalMessageDao implements NormalMessageDao {
  private opened = false;
  private readonly messages = new Map<string, NormalMessage>();
  private readonly reads = new Map<string, number>();

  async open(): Promise<void> {
    this.opened = true;
  }

  async close(): Promise<void> {
    this.opened = false;
  }

  private requireOpen(): void {
    if (!this.opened) throw new Error('NormalMessageDao: not opened — call open() first');
  }

  async insertMessage(message: NormalMessage): Promise<void> {
    this.requireOpen();
    // deep-copy · 외부에서 · 나중에 · 변경해도 · 저장본은 · 불변으로 유지.
    this.messages.set(message.messageId, { ...message });
  }

  async updateBodyText(messageId: string, senderId: string, text: string): Promise<boolean> {
    this.requireOpen();
    const existing = this.messages.get(messageId);
    if (existing === undefined || existing.senderId !== senderId) return false;
    if (existing.mediaAttachmentId !== undefined) return false;
    this.messages.set(messageId, { ...existing, bodyText: text });
    return true;
  }

  async rewriteBodyText(messageId: string, senderId: string, text: string): Promise<boolean> {
    this.requireOpen();
    const existing = this.messages.get(messageId);
    if (existing === undefined || existing.senderId !== senderId) return false;
    this.messages.set(messageId, { ...existing, bodyText: text });
    return true;
  }

  async updateStatus(
    messageId: string,
    status: NormalMessageStatus,
    error?: string,
  ): Promise<void> {
    this.requireOpen();
    const existing = this.messages.get(messageId);
    if (existing === undefined) return;
    const next: NormalMessage = { ...existing, status };
    if (error !== undefined) next.errorMessage = error;
    else delete next.errorMessage;
    this.messages.set(messageId, next);
  }

  async loadByConversation(conversationId: string, limit?: number): Promise<NormalMessage[]> {
    this.requireOpen();
    const filtered = Array.from(this.messages.values())
      .filter((m) => m.conversationId === conversationId)
      .sort((a, b) => {
        if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
        return a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0;
      });
    const trimmed =
      typeof limit === 'number' && limit >= 0 && filtered.length > limit
        ? filtered.slice(filtered.length - limit)
        : filtered;
    // deep-copy · 반환본을 · caller 가 · 수정해도 · 저장본에 · 영향 없게.
    return trimmed.map((m) => ({ ...m }));
  }

  async loadAllConversationSummaries(): Promise<NormalConversationSummary[]> {
    this.requireOpen();
    const byConv = new Map<string, NormalMessage[]>();
    for (const m of this.messages.values()) {
      // 수정본 줄은 목록 요약에 넣지 않는다(SQL 의 `NOT_EDIT_ROW_SQL` 과 같다).
      if (isEditBodyText(m.bodyText)) continue;
      const arr = byConv.get(m.conversationId) ?? [];
      arr.push(m);
      byConv.set(m.conversationId, arr);
    }
    const out: NormalConversationSummary[] = [];
    for (const [conversationId, arr] of byConv.entries()) {
      const sorted = arr
        .slice()
        .sort((a, b) =>
          a.timestamp !== b.timestamp
            ? b.timestamp - a.timestamp
            : a.messageId < b.messageId
              ? 1
              : -1,
        );
      const last = sorted[0];
      const lastReadAt = this.reads.get(conversationId) ?? 0;
      const unreadCount = arr.filter(
        (m) => m.senderId === conversationId && m.timestamp > lastReadAt,
      ).length;
      out.push({
        conversationId,
        peerUserId: conversationId,
        peerDisplayName: null,
        // 마지막 메시지의 수정본을 얹는다(SQL 쪽과 같다). 봉인돼 있으면 원문을 넘기고 목록 훅이 연다.
        ...((): Pick<NormalConversationSummary, 'lastMessagePreview' | 'sealedPreview'> => {
          if (last === undefined) return { lastMessagePreview: null };
          const editRow = this.latestEditOf(last);
          const sealedPreview = sealedPreviewOf(last, editRow);
          return sealedPreview !== undefined
            ? { lastMessagePreview: last.bodyText, sealedPreview }
            : { lastMessagePreview: editedPreviewBody(last, editRow) };
        })(),
        lastMessageAt: last?.timestamp ?? null,
        unreadCount,
      });
    }
    out.sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0));
    return out;
  }

  async markConversationRead(conversationId: string, now: number): Promise<void> {
    this.requireOpen();
    this.reads.set(conversationId, now);
  }

  async advanceConversationRead(conversationId: string, upTo: number): Promise<void> {
    this.requireOpen();
    this.reads.set(conversationId, Math.max(this.reads.get(conversationId) ?? 0, upTo));
  }

  async deleteConversation(conversationId: string): Promise<void> {
    this.requireOpen();
    for (const [id, m] of Array.from(this.messages.entries())) {
      if (m.conversationId === conversationId) this.messages.delete(id);
    }
    this.reads.delete(conversationId);
    // 봉인 기록은 남긴다 (SQLite 구현 주석).
  }

  async deleteMessage(messageId: string): Promise<void> {
    this.requireOpen();
    // idempotent · 없어도 · no-op.
    this.messages.delete(messageId);
  }

  async hasMessage(messageId: string): Promise<boolean> {
    this.requireOpen();
    return this.messages.has(messageId);
  }

  async loadMessage(messageId: string): Promise<NormalMessage | null> {
    this.requireOpen();
    const found = this.messages.get(messageId);
    return found === undefined ? null : { ...found };
  }

  async findEditRowIds(
    conversationId: string,
    targetId: string,
    authorId: string,
    since?: number,
  ): Promise<string[]> {
    this.requireOpen();
    return Array.from(this.messages.values())
      .filter(
        (m) =>
          m.conversationId === conversationId &&
          (since === undefined || m.timestamp >= since) &&
          isOwnEditOf(m, targetId, authorId),
      )
      .map((m) => m.messageId);
  }

  /** 이 메시지를 작성자가 고친 가장 늦은 수정본 — 목록 미리보기용. */
  private latestEditOf(target: NormalMessage): NormalMessage | null {
    let latest: NormalMessage | null = null;
    for (const m of this.messages.values()) {
      if (m.conversationId !== target.conversationId) continue;
      // 못 보낸 수정본은 반영하지 않는다(`foldMessageEdits` 와 같다).
      if (m.status === 'failed' || !isOwnEditOf(m, target.messageId, target.senderId)) continue;
      if (latest === null || m.timestamp >= latest.timestamp) latest = m;
    }
    return latest;
  }

  async wipeAll(): Promise<void> {
    this.requireOpen();
    this.messages.clear();
    this.reads.clear();
  }
}

/**
 * open() 실패 · error 가 · SQLCipher · **key mismatch** (=이전 설치본 파일이 · 새 파생 키로
 * 안 풀림) 인지 · 판정. 재설치/`pm clear` 이후 · SecureStore master 는 바뀌었지만 · DB
 * 파일이 · 이전 봉인 그대로 · 디스크에 남았을 때 · 발생. Signal-Android 도 · 같은 신호를
 * 잡아 · `deleteDatabase()` 후 · 재오픈한다.
 *
 * 매칭 대상 (Android + iOS 모두 · SQLCipher 원문 · SQLite 코드) :
 *   • "file is not a database" (SQLite 26 = SQLITE_NOTADB · SQLCipher 가 · HMAC 실패 시)
 *   • "not a database" / "SQLITE_NOTADB"
 *   • "hmac check failed" (SQLCipher page cipher 원문 로그)
 *   • "error decrypting" (SQLCipher sqlite3Codec 원문 로그)
 *   • 상위 wrap 메시지 "key verification failed" (본 파일 · open() 이 · 표면화)
 *
 * ⚠️ 반드시 · 이 특정 error class 만 · 매칭. 네트워크 · SQLCipher 미활성 · 스키마 · 기타
 * 오류에 · 파일을 · blindly · 지우면 · 유저 데이터가 · 조용히 파괴됨.
 */
function isSqlcipherKeyMismatch(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /file is not a database|not a database|SQLITE_NOTADB|hmac check failed|error decrypting|key verification failed/i.test(
    msg,
  );
}

/**
 * SQLCipher DAO 를 · open 시도 · 성공하면 반환 · 실패면 null (fail-close 진입점).
 * `secret-message-db.ts::sqliteStoreIfEncrypted` 와 · 동일 규율.
 *
 * ─── Self-heal · Phase 1 · uninstall/reinstall · pm clear 복구 (2026-07)
 * · Android 에서 · 앱 재설치 후 · SecureStore master 는 새로 파생되지만 · SQLCipher DB
 *   파일이 · 이전 봉인 그대로 · 디스크에 남아있어 · HMAC page 1 실패 → 매번 fallback →
 *   영구히 · in-memory 로 잔류하는 회귀. 여기서 · **key mismatch 만 정확히 감지**한 뒤
 *   파일을 · 지우고 · 한 번 재오픈한다 (유저 로컬 히스토리는 · 소실 · 서버에 재요청 가능).
 * · 그 외 error 는 · 기존 규율대로 · null 반환 → in-memory fallback (평문 저장 금지).
 */
export async function sqliteNormalMessageDaoIfEncrypted(): Promise<NormalMessageDao | null> {
  const dao = new SqliteNormalMessageDao();
  try {
    await dao.open();
    return dao;
  } catch (err) {
    if (!isSqlcipherKeyMismatch(err)) {
      return null;
    }
    console.warn(
      '[normal-message-db] SQLCipher HMAC mismatch · deleting stale DB · retrying',
      (err as Error).message ?? String(err),
    );
    try {
      await SQLite.deleteDatabaseAsync(NORMAL_MESSAGE_DB_NAME);
    } catch (deleteErr) {
      console.warn(
        '[normal-message-db] delete of stale DB failed:',
        (deleteErr as Error).message ?? String(deleteErr),
      );
      return null;
    }
    try {
      const fresh = new SqliteNormalMessageDao();
      await fresh.open();
      return fresh;
    } catch (retryErr) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn(
          '[normal-message-db] retry after delete failed:',
          (retryErr as Error).message ?? String(retryErr),
        );
      }
      return null;
    }
  }
}

/**
 * Logout · DB 파일 · key 정리. Key 는 · session-store 와 · master 를 공유하므로
 * `clearSessionStoreKey()` 가 · 상위에서 · 이미 · 지운 뒤에도 · 파일은 남을 수
 * 있어 · 여기서 · 파일 자체를 · 명시적으로 · 삭제한다. Best-effort.
 */
export async function deleteNormalMessageDatabase(): Promise<void> {
  try {
    await SQLite.deleteDatabaseAsync(NORMAL_MESSAGE_DB_NAME);
  } catch {
    // best-effort — file may be absent or a handle still open
  }
}
