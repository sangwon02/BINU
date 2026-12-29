/**
 * NormalGroupMessageDao · Phase 1 M9 · B3 (PROTOCOL_SPEC § 12.1 · § 7)
 *
 * 일반 그룹 채팅 (Sender Keys · E2EE) 로컬 메시지 저장소. SQLCipher 로 봉인된
 * · 별도 파일 (`binu-normal-groups.db`) 에 · **평문** body 를 저장한다.
 * B2 (1:1 · `normal-message-db.ts`) 와 · 동일한 · 재진입 즉시 렌더 규율.
 *
 * ⚠️ 파일 · 키 규율
 *   • DB 파일 : `binu-normal-groups.db` — secret DB · 1:1 DB 와 · 물리적 분리
 *   • DB 키   : `getNormalGroupDbKey()` — passphrase master 에서 · HKDF info-분리 파생
 *   • fail-closed : SQLCipher 미활성 빌드에서는 · open() 이 · reject → 상위
 *     factory 가 · in-memory fallback 으로 · plaintext 가 · 비암호 디스크에
 *     · 절대 · 닿지 않는다.
 *
 * 스키마 — task spec (M9 B3) 그대로:
 *   - `normal_group_messages` : (message_id PK) · group_id · sender_id ·
 *     body_text (plaintext) · timestamp · status · error_message · media 메타
 *     · sender_chain_message_number (Sender Keys 디버깅용).
 *   - `normal_group_summaries` : (group_id PK) · group_name · owner_id ·
 *     member_ids_json (JSON array) · last_read_at.
 *
 * DAO 는 · UI 프레임워크 무관 · 순수 async 인터페이스. zustand store 가 · 이 위에
 * 반응적 · Map 을 · 얹는다 (`normal-group-store.ts`).
 */

import * as SQLite from 'expo-sqlite';

import { toBase64 } from '@/crypto/encoding';
import { getNormalGroupDbKey } from '@/crypto/normal/keys/passphrase';
import type { StoredGroupEpochHeader } from './epoch/group-epoch-chat';

import {
  EDIT_ROW_SQL,
  NOT_EDIT_ROW_SQL,
  editTargetNeedle,
  editedPreviewBody,
  isEditBodyText,
  isOwnEditOf,
} from './message-edit';
import type { MessageCursor } from './message-page';
import type { SealedPreviewRow } from './normal-message-db';
import { isSealedBodyText } from './normal-sealed-envelope';

/** Group message status · Sender Keys fan-out ACK · read receipt · 실패 상태를 · UI 로 표출. */
export type NormalGroupMessageStatus = 'pending' | 'sending' | 'sent' | 'delivered' | 'failed';

/**
 * 저장 · 로드 layer 의 · 도메인 오브젝트. 서버 wire 스키마와 · 분리 —
 * WS handler (`normal-group-ws.ts`) 가 · 이 DAO 로 · 정규화해서 · 밀어넣는다.
 */
export interface NormalGroupMessage {
  messageId: string;
  groupId: string;
  senderId: string;
  /** Plaintext body. null 이면 · media-only 메시지. */
  bodyText: string | null;
  /** ms since epoch. */
  timestamp: number;
  status: NormalGroupMessageStatus;
  errorMessage?: string;
  /** Sender Keys chain 안 · header.messageNumber · replay defense · retry 디버깅용. */
  senderChainMessageNumber?: number;
  mediaAttachmentId?: string;
  mediaContentType?: string;
  mediaOriginalSize?: number;
  /**
   * P2-E · 비밀 그룹 K_author 재봉인 · 잠금 sentinel. K_author 부재 · 복호 실패
   * · SecretGroupMessageDao 가 · row 로드 시 · 이 필드에 · author_user_id 를
   * 세팅해 반환. `bodyText` 는 · null. UI 는 · 이 필드로 · 🔒 placeholder 렌더.
   * 일반 단톡은 DAO 가 세팅하지 않고, 모듈 보호(2026-11-02)로 가린 글에 훅이 화면용으로만 넣는다
   * (`useNormalGroupWithDeps` · `normal-sealed-present`).
   */
  lockedByAuthorId?: string;
  /**
   * 일반 단톡 모듈 보호 — 화면용 겉 정보(훅이 그릴 때만 채운다 · DB 에는 없다). 뜻은 1:1 뷰
   * (`normal-chat-model.ts` 의 같은 이름)와 같다.
   */
  protectedAuthor?: true;
  sealedKind?: 'msg' | 'edit' | 'comment';
  sealedTargetId?: string;
  sealedBroken?: true;
  /** Present on the v4 secret-group profile; public authenticated key context. */
  epochHeader?: StoredGroupEpochHeader;
}

/** 홈 리스트 · settings · aggregation 뷰. */
export interface NormalGroupSummary {
  groupId: string;
  groupName: string | null;
  /** 소유자 user_id. */
  ownerId: string;
  /** 자신을 포함한 · 그룹 전체 멤버 목록. */
  memberIds: string[];
  lastMessagePreview: string | null;
  lastMessageAt: number | null;
  unreadCount: number;
  /**
   * 일반 단톡 모듈 보호(2026-11-02) — 마지막 메시지나 그 수정본이 보호 글이면 미리보기를 여기서 만들지 않고
   * 원문을 넘긴다. 목록이 지금 작성자 모듈 상태로 연다(`presentSummaryPreview`). 단톡에는 받는 사람이 없어
   * `recipientId` 는 ''.
   */
  sealedPreview?: { last: SealedPreviewRow; edit: SealedPreviewRow | null };
}

/** 그룹 메타 저장·조회 입력. `NormalGroupSummary` 의 · 필드 소유 서브셋. */
export interface NormalGroupMetaInput {
  groupId: string;
  groupName: string | null;
  ownerId: string;
  memberIds: string[];
}

export interface NormalGroupMessageDao {
  /** SQLCipher 검증 · 테이블 CREATE. 성공까지 idempotent. */
  open(): Promise<void>;
  close(): Promise<void>;
  insertMessage(message: NormalGroupMessage): Promise<void>;
  updateStatus(messageId: string, status: NormalGroupMessageStatus, error?: string): Promise<void>;
  /**
   * 메시지 한 줄만 삭제. 1:1 DAO(`normal-message-db.ts`)에는 처음부터 있었는데 그룹
   * DAO 에만 없었다 — 그래서 '사라지는 메시지' 가 그룹에서 지울 행을 찾지 못했고,
   * 타이머가 돌아도 아무 일도 일어나지 않았다(사용자는 사라진 줄 안다).
   * 없는 id 를 지우는 것은 no-op 이다.
   *
   * ⚠️ `groupId` 를 **반드시** 함께 받는다. 예전엔 messageId 하나로 지웠는데, 이
   * 프리미티브는 원격 `disappear` 시그널이 타는 경로다 — 같은 방을 공유하는 사람이
   * 아무 방에서나 **다른 그룹의 message_id** 를 실어 보내면 그 방 메시지가 지워졌다
   * (작성자 검증도, 방 소속 검증도 없다). 방 범위를 SQL 에서 강제해 그 경로를 막는다.
   */
  deleteMessage(groupId: string, messageId: string): Promise<void>;
  /**
   * 메시지 수정(일반 단톡 · `normal-edit-body-codec`) — 본문 평문을 바꾼다. **같은 방 · 같은 작성자 ·
   * 미디어가 아닌 행만** 바꾼다(SQL 에서 강제). 바뀌었으면 true. 선택 — 비밀 단톡 DAO 는 재봉인을 쓴다.
   */
  updateBodyText?(
    groupId: string,
    messageId: string,
    senderId: string,
    text: string,
  ): Promise<boolean>;
  /**
   * '모듈 없으면 가리기' 를 작성자가 켜거나 껐을 때(2026-11-03) 받은 줄의 본문을 보호 표시로 싸거나 푼다.
   * `updateBodyText` 와 달리 미디어 줄도 바꾼다(화면은 본문만 보고 그린다). 작성자가 같은 줄만. 선택.
   */
  rewriteBodyText?(
    groupId: string,
    messageId: string,
    senderId: string,
    text: string,
  ): Promise<boolean>;
  /**
   * 이 방에 그 메시지가 이미 있는가. 같은 메시지가 다시 오면(키를 잃은 멤버에게 다시 보낸 것 ·
   * 발신자 재시도) 배지 · 알림 없이 넘기려고 쓴다. 옛 구현이 없을 수 있어 선택이다.
   */
  hasMessage?(groupId: string, messageId: string): Promise<boolean>;
  /**
   * 그 방의 메시지 한 줄 — 화면에 아직 없는 메시지의 사라지는 타이머를 걸지 정할 때 쓴다(일반 단톡 모듈 보호 ·
   * 2026-11-02 · 1:1 DAO 의 같은 이름). 선택 — 없으면 화면에 올라온 뒤에 건다.
   */
  loadMessage?(groupId: string, messageId: string): Promise<NormalGroupMessage | null>;
  /** 오래된 것 먼저 · timestamp ASC · messageId ASC (tiebreak). limit 은 · 최근 N 개만. */
  loadByGroup(groupId: string, limit?: number): Promise<NormalGroupMessage[]>;
  /**
   * `before` 보다 오래된 메시지 최대 `limit` 개 — 오래된 것부터. 비밀방 화면이 위로 올릴 때
   * 한 쪽씩 읽는다(`message-page`). 선택 — 없으면 store 가 `loadByGroup` 의 limit 을 늘려 읽는다.
   */
  loadByGroupBefore?(
    groupId: string,
    before: MessageCursor,
    limit: number,
  ): Promise<NormalGroupMessage[]>;
  /**
   * 내가 보냈는데 아직 안 나간(보내는 중 · 실패) 행 — 오래된 것부터. 쪽 단위 store 는 최근 쪽만
   * 읽어 두므로, 방을 열 때 그 밖의 것까지 다시 보내려고 쓴다. 선택.
   */
  loadOwnUnsentByGroup?(groupId: string, senderId: string): Promise<NormalGroupMessage[]>;
  /**
   * 원본 `targetId` 를 `authorId` 가 고친 수정본 줄 id (2026-10-31 · `message-edit.ts`) — 1:1 DAO 의
   * 같은 이름 메서드와 같다. 원본을 지울 때 수정본도 함께 지우려고 쓴다. 선택(비밀 그룹 DAO 는 없다).
   * `since` 를 주면 그 시각 이후 줄만 — 1:1 과 같다.
   */
  findEditRowIds?(
    groupId: string,
    targetId: string,
    authorId: string,
    since?: number,
  ): Promise<string[]>;
  /** 그룹 메타 upsert (createGroup 성공 시 · WS 로 멤버 갱신 시). */
  upsertGroupMeta(input: NormalGroupMetaInput): Promise<void>;
  /** 홈 · settings 리스트 aggregation. */
  loadAllGroupSummaries(): Promise<NormalGroupSummary[]>;
  markGroupRead(groupId: string, now: number): Promise<void>;
  /** 방 나가기 · 메시지 · 메타 · 읽음정보 모두 삭제. */
  deleteGroup(groupId: string): Promise<void>;
  wipeAll(): Promise<void>;
}

const CREATE_MESSAGES = `CREATE TABLE IF NOT EXISTS normal_group_messages (
  message_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  body_text TEXT,
  timestamp INTEGER NOT NULL,
  status TEXT NOT NULL,
  error_message TEXT,
  sender_chain_message_number INTEGER,
  media_attachment_id TEXT,
  media_content_type TEXT,
  media_original_size INTEGER,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);`;

const CREATE_MESSAGES_INDEX = `CREATE INDEX IF NOT EXISTS idx_normal_group_messages
  ON normal_group_messages(group_id, timestamp DESC);`;

const CREATE_SUMMARIES = `CREATE TABLE IF NOT EXISTS normal_group_summaries (
  group_id TEXT PRIMARY KEY,
  group_name TEXT,
  owner_id TEXT NOT NULL,
  member_ids_json TEXT NOT NULL,
  last_read_at INTEGER
);`;

/** DB 파일 이름 · secret DB · 1:1 DB 와 · 물리 분리. */
export const NORMAL_GROUP_DB_NAME = 'binu-normal-groups.db';

/** PRAGMA key literal · base64 · 따옴표 안전. */
function pragmaKeyLiteral(encryptionKey: Uint8Array): string {
  if (encryptionKey.length === 0) {
    throw new Error('NormalGroupMessageDao: empty encryption key');
  }
  return `'${toBase64(encryptionKey)}'`;
}

/** Row 형태 (JSON-serializable · SQLite <-> app 도메인 변환용). */
interface NormalGroupMessageRow {
  message_id: string;
  group_id: string;
  sender_id: string;
  body_text: string | null;
  timestamp: number;
  status: string;
  error_message: string | null;
  sender_chain_message_number: number | null;
  media_attachment_id: string | null;
  media_content_type: string | null;
  media_original_size: number | null;
}

function rowToMessage(row: NormalGroupMessageRow): NormalGroupMessage {
  const message: NormalGroupMessage = {
    messageId: row.message_id,
    groupId: row.group_id,
    senderId: row.sender_id,
    bodyText: row.body_text,
    timestamp: row.timestamp,
    status: row.status as NormalGroupMessageStatus,
  };
  if (row.error_message !== null) message.errorMessage = row.error_message;
  if (row.sender_chain_message_number !== null) {
    message.senderChainMessageNumber = row.sender_chain_message_number;
  }
  if (row.media_attachment_id !== null) message.mediaAttachmentId = row.media_attachment_id;
  if (row.media_content_type !== null) message.mediaContentType = row.media_content_type;
  if (row.media_original_size !== null) message.mediaOriginalSize = row.media_original_size;
  return message;
}

/**
 * 마지막 메시지 · 그 수정본 중 하나라도 보호 글이면 `{ sealedPreview }` (1:1 `sealedPreviewOf` 와 같음). 수정본은
 * 같은 작성자의 것만 고르므로 보낸 사람은 마지막 메시지와 같다.
 */
function withSealedPreview(
  last: { messageId: string; senderId: string; bodyText: string | null } | null,
  editBody: string | null,
): Pick<NormalGroupSummary, 'sealedPreview'> {
  if (last === null) return {};
  if (!isSealedBodyText(last.bodyText) && !isSealedBodyText(editBody)) return {};
  return {
    sealedPreview: {
      last: {
        messageId: last.messageId,
        senderId: last.senderId,
        recipientId: '',
        bodyText: last.bodyText,
      },
      edit:
        editBody === null
          ? null
          : { messageId: '', senderId: last.senderId, recipientId: '', bodyText: editBody },
    },
  };
}

/** 목록 미리보기 — 마지막 메시지의 수정본이 있으면 고친 글(`editedPreviewBody`). */
function previewOf(
  agg:
    | {
        last_message_preview: string | null;
        last_message_id?: string | null;
        last_sender_id?: string | null;
        last_edit_body?: string | null;
      }
    | undefined,
): string | null {
  if (agg === undefined) return null;
  if (!agg.last_message_id || !agg.last_sender_id) return agg.last_message_preview;
  // 보호 글이면 수정 글을 얹지 않는다 — 봉투가 깨진다. 목록이 `sealedPreview` 로 연다.
  if (isSealedBodyText(agg.last_message_preview) || isSealedBodyText(agg.last_edit_body)) {
    return agg.last_message_preview;
  }
  return editedPreviewBody(
    {
      messageId: agg.last_message_id,
      senderId: agg.last_sender_id,
      bodyText: agg.last_message_preview,
    },
    agg.last_edit_body ? { senderId: agg.last_sender_id, bodyText: agg.last_edit_body } : null,
  );
}

/**
 * SQLCipher 로 봉인된 · normal-groups DB DAO. `normal-message-db.ts` 와 · 동일한
 * fail-closed 게이트 (PRAGMA key · cipher_version · sqlite_master probe).
 */
export class SqliteNormalGroupMessageDao implements NormalGroupMessageDao {
  private db: SQLite.SQLiteDatabase | null = null;
  private readonly encryptionKey: Uint8Array | null;
  private readonly ownKey: boolean;

  constructor(
    private readonly dbName: string = NORMAL_GROUP_DB_NAME,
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
    const key = this.encryptionKey ?? (await getNormalGroupDbKey());
    const database = await SQLite.openDatabaseAsync(this.dbName);
    try {
      await database.execAsync(`PRAGMA key = ${pragmaKeyLiteral(key)};`);
      const cipher = await database.getFirstAsync<{ cipher_version: string | null }>(
        'PRAGMA cipher_version;',
      );
      if (!cipher || !cipher.cipher_version) {
        throw new Error(
          'NormalGroupMessageDao: SQLCipher inactive — refusing to persist to plaintext DB',
        );
      }
      try {
        await database.getAllAsync('SELECT name FROM sqlite_master WHERE type = ?', ['table']);
      } catch (error) {
        throw new Error(
          `NormalGroupMessageDao: key verification failed — ${(error as Error).message}`,
        );
      }
      await database.execAsync(CREATE_MESSAGES);
      await database.execAsync(CREATE_MESSAGES_INDEX);
      await database.execAsync(CREATE_SUMMARIES);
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
      throw new Error('NormalGroupMessageDao: not opened — call open() first');
    }
    return this.db;
  }

  async insertMessage(message: NormalGroupMessage): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(
      `INSERT OR REPLACE INTO normal_group_messages
        (message_id, group_id, sender_id, body_text, timestamp, status,
         error_message, sender_chain_message_number,
         media_attachment_id, media_content_type, media_original_size)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        message.messageId,
        message.groupId,
        message.senderId,
        message.bodyText,
        message.timestamp,
        message.status,
        message.errorMessage ?? null,
        message.senderChainMessageNumber ?? null,
        message.mediaAttachmentId ?? null,
        message.mediaContentType ?? null,
        message.mediaOriginalSize ?? null,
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
      `UPDATE normal_group_messages SET status = ?, error_message = ? WHERE message_id = ?;`,
      [status, error ?? null, messageId],
    );
  }

  async updateBodyText(
    groupId: string,
    messageId: string,
    senderId: string,
    text: string,
  ): Promise<boolean> {
    const database = this.requireDb();
    const result = await database.runAsync(
      `UPDATE normal_group_messages SET body_text = ?
        WHERE message_id = ? AND group_id = ? AND sender_id = ? AND media_attachment_id IS NULL;`,
      [text, messageId, groupId, senderId],
    );
    return result.changes > 0;
  }

  async rewriteBodyText(
    groupId: string,
    messageId: string,
    senderId: string,
    text: string,
  ): Promise<boolean> {
    const database = this.requireDb();
    const result = await database.runAsync(
      `UPDATE normal_group_messages SET body_text = ?
        WHERE message_id = ? AND group_id = ? AND sender_id = ?;`,
      [text, messageId, groupId, senderId],
    );
    return result.changes > 0;
  }

  async deleteMessage(groupId: string, messageId: string): Promise<void> {
    const database = this.requireDb();
    // group_id 를 빼면 원격 시그널이 남의 방 메시지를 지운다(인터페이스 주석 참조).
    await database.runAsync(
      `DELETE FROM normal_group_messages WHERE message_id = ? AND group_id = ?;`,
      [messageId, groupId],
    );
  }

  async hasMessage(groupId: string, messageId: string): Promise<boolean> {
    const database = this.requireDb();
    const row = await database.getFirstAsync<{ one: number }>(
      `SELECT 1 AS one FROM normal_group_messages WHERE message_id = ? AND group_id = ? LIMIT 1;`,
      [messageId, groupId],
    );
    return row !== null;
  }

  async loadMessage(groupId: string, messageId: string): Promise<NormalGroupMessage | null> {
    const database = this.requireDb();
    const row = await database.getFirstAsync<NormalGroupMessageRow>(
      `SELECT message_id, group_id, sender_id, body_text, timestamp, status,
              error_message, sender_chain_message_number,
              media_attachment_id, media_content_type, media_original_size
        FROM normal_group_messages WHERE message_id = ? AND group_id = ? LIMIT 1;`,
      [messageId, groupId],
    );
    return row === null ? null : rowToMessage(row);
  }

  async loadByGroup(groupId: string, limit?: number): Promise<NormalGroupMessage[]> {
    const database = this.requireDb();
    if (typeof limit === 'number' && limit >= 0) {
      const rows = await database.getAllAsync<NormalGroupMessageRow>(
        `SELECT message_id, group_id, sender_id, body_text, timestamp, status,
                error_message, sender_chain_message_number,
                media_attachment_id, media_content_type, media_original_size
          FROM normal_group_messages WHERE group_id = ?
          ORDER BY timestamp DESC, message_id DESC
          LIMIT ?;`,
        [groupId, limit],
      );
      return rows.map(rowToMessage).reverse();
    }
    const rows = await database.getAllAsync<NormalGroupMessageRow>(
      `SELECT message_id, group_id, sender_id, body_text, timestamp, status,
              error_message, sender_chain_message_number,
              media_attachment_id, media_content_type, media_original_size
        FROM normal_group_messages WHERE group_id = ?
        ORDER BY timestamp ASC, message_id ASC;`,
      [groupId],
    );
    return rows.map(rowToMessage);
  }

  async loadByGroupBefore(
    groupId: string,
    before: MessageCursor,
    limit: number,
  ): Promise<NormalGroupMessage[]> {
    const database = this.requireDb();
    // 쪽 단위 — 위로 올릴 때 한 쪽씩 (`message-page`). 정렬 · 경계는 loadByGroup 과 같은 규칙.
    const rows = await database.getAllAsync<NormalGroupMessageRow>(
      `SELECT message_id, group_id, sender_id, body_text, timestamp, status,
              error_message, sender_chain_message_number,
              media_attachment_id, media_content_type, media_original_size
        FROM normal_group_messages
        WHERE group_id = ? AND (timestamp < ? OR (timestamp = ? AND message_id < ?))
        ORDER BY timestamp DESC, message_id DESC
        LIMIT ?;`,
      [groupId, before.timestamp, before.timestamp, before.messageId, limit],
    );
    return rows.map(rowToMessage).reverse();
  }

  async loadOwnUnsentByGroup(groupId: string, senderId: string): Promise<NormalGroupMessage[]> {
    const database = this.requireDb();
    const rows = await database.getAllAsync<NormalGroupMessageRow>(
      `SELECT message_id, group_id, sender_id, body_text, timestamp, status,
              error_message, sender_chain_message_number,
              media_attachment_id, media_content_type, media_original_size
        FROM normal_group_messages
        WHERE group_id = ? AND sender_id = ? AND status IN ('pending', 'sending', 'failed')
        ORDER BY timestamp ASC, message_id ASC;`,
      [groupId, senderId],
    );
    return rows.map(rowToMessage);
  }

  async upsertGroupMeta(input: NormalGroupMetaInput): Promise<void> {
    const database = this.requireDb();
    const memberIdsJson = JSON.stringify(input.memberIds);
    await database.runAsync(
      `INSERT INTO normal_group_summaries
        (group_id, group_name, owner_id, member_ids_json, last_read_at)
        VALUES (?, ?, ?, ?, NULL)
      ON CONFLICT(group_id) DO UPDATE SET
        group_name = excluded.group_name,
        owner_id = excluded.owner_id,
        member_ids_json = excluded.member_ids_json;`,
      [input.groupId, input.groupName, input.ownerId, memberIdsJson],
    );
  }

  async loadAllGroupSummaries(): Promise<NormalGroupSummary[]> {
    const database = this.requireDb();
    interface MetaRow {
      group_id: string;
      group_name: string | null;
      owner_id: string;
      member_ids_json: string;
      last_read_at: number | null;
    }
    interface AggRow {
      group_id: string;
      last_message_at: number | null;
      last_message_preview: string | null;
      last_message_id?: string | null;
      last_sender_id?: string | null;
      last_edit_body?: string | null;
      unread_count: number;
    }
    const metas = await database.getAllAsync<MetaRow>(
      `SELECT group_id, group_name, owner_id, member_ids_json, last_read_at
         FROM normal_group_summaries;`,
    );
    // Aggregation: 각 group 별 · 최신 메시지 · 총 unread (자기 발이 아닌 것).
    // self-id 를 · DAO 가 · 모르므로 · unread 는 · sender_id != owner 가 아니라
    // · timestamp > last_read_at 인 · 모든 메시지 (자기 발 포함) 로 계산 · 상위
    // store 계층에서 · self-id 필터를 · 원하면 · Map 재계산 (Phase 1: 전체 count).
    // 마지막 메시지를 작성자가 고쳤으면 미리보기는 고친 글이다 (2026-10-31 · 1:1 DAO 와 같다).
    const aggs = await database.getAllAsync<AggRow>(
      `SELECT
         a.group_id AS group_id,
         a.last_message_at AS last_message_at,
         a.last_message_preview AS last_message_preview,
         a.last_message_id AS last_message_id,
         a.last_sender_id AS last_sender_id,
         a.unread_count AS unread_count,
         (SELECT e.body_text FROM normal_group_messages e
           WHERE e.group_id = a.group_id
             AND e.timestamp >= a.last_message_at
             AND lower(e.sender_id) = lower(a.last_sender_id)
             AND e.status != 'failed'
             AND ${EDIT_ROW_SQL}
             AND instr(e.body_text, '"messageId":"' || a.last_message_id || '"') > 0
           ORDER BY e.timestamp DESC, e.message_id DESC LIMIT 1) AS last_edit_body
       FROM (
         SELECT
           g.group_id AS group_id,
           (SELECT timestamp FROM normal_group_messages
             WHERE group_id = g.group_id AND ${NOT_EDIT_ROW_SQL}
             ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_message_at,
           (SELECT body_text FROM normal_group_messages
             WHERE group_id = g.group_id AND ${NOT_EDIT_ROW_SQL}
             ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_message_preview,
           (SELECT message_id FROM normal_group_messages
             WHERE group_id = g.group_id AND ${NOT_EDIT_ROW_SQL}
             ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_message_id,
           (SELECT sender_id FROM normal_group_messages
             WHERE group_id = g.group_id AND ${NOT_EDIT_ROW_SQL}
             ORDER BY timestamp DESC, message_id DESC LIMIT 1) AS last_sender_id,
           (SELECT COUNT(*) FROM normal_group_messages m
             WHERE m.group_id = g.group_id
               AND ${NOT_EDIT_ROW_SQL}
               AND m.timestamp >
                   COALESCE(
                     (SELECT last_read_at FROM normal_group_summaries s
                       WHERE s.group_id = g.group_id),
                     0
                   )
           ) AS unread_count
         FROM normal_group_summaries g
       ) a
       ORDER BY a.last_message_at DESC;`,
    );
    const aggByGroup = new Map<string, AggRow>();
    for (const a of aggs) aggByGroup.set(a.group_id, a);
    const out: NormalGroupSummary[] = [];
    for (const meta of metas) {
      const agg = aggByGroup.get(meta.group_id);
      let memberIds: string[] = [];
      try {
        const parsed = JSON.parse(meta.member_ids_json);
        if (Array.isArray(parsed)) {
          memberIds = parsed.filter((m): m is string => typeof m === 'string');
        }
      } catch {
        // corrupt row · treat as empty · next upsert will fix.
      }
      out.push({
        groupId: meta.group_id,
        groupName: meta.group_name,
        ownerId: meta.owner_id,
        memberIds,
        lastMessagePreview: previewOf(agg),
        lastMessageAt: agg?.last_message_at ?? null,
        unreadCount: agg?.unread_count ?? 0,
        ...withSealedPreview(
          agg?.last_message_id && agg.last_sender_id
            ? {
                messageId: agg.last_message_id,
                senderId: agg.last_sender_id,
                bodyText: agg.last_message_preview,
              }
            : null,
          agg?.last_edit_body ?? null,
        ),
      });
    }
    out.sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0));
    return out;
  }

  async findEditRowIds(
    groupId: string,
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
        FROM normal_group_messages WHERE group_id = ?
          AND lower(sender_id) = lower(?)
          AND ${EDIT_ROW_SQL}
          AND instr(body_text, ?) > 0${since === undefined ? '' : ' AND timestamp >= ?'};`,
      [groupId, authorId, editTargetNeedle(targetId), ...(since === undefined ? [] : [since])],
    );
    return rows
      .filter((r) =>
        isOwnEditOf({ senderId: r.sender_id, bodyText: r.body_text }, targetId, authorId),
      )
      .map((r) => r.message_id);
  }

  async markGroupRead(groupId: string, now: number): Promise<void> {
    const database = this.requireDb();
    // 메타 row 가 · 없다면 · 존재하지 않는 그룹 (아직 · upsertGroupMeta 미호출).
    // 새 row 를 · 만들지 않고 · 존재할 때만 · 갱신 (owner_id · member_ids_json 이
    // · 필수라 · 여기서 · 만들 수 없다).
    await database.runAsync(
      `UPDATE normal_group_summaries SET last_read_at = ? WHERE group_id = ?;`,
      [now, groupId],
    );
  }

  async deleteGroup(groupId: string): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM normal_group_messages WHERE group_id = ?;`, [groupId]);
    await database.runAsync(`DELETE FROM normal_group_summaries WHERE group_id = ?;`, [groupId]);
  }

  async wipeAll(): Promise<void> {
    const database = this.requireDb();
    await database.runAsync(`DELETE FROM normal_group_messages;`);
    await database.runAsync(`DELETE FROM normal_group_summaries;`);
  }
}

/**
 * In-memory DAO — SQLCipher 비활성 빌드 · 테스트 · fail-close 진입점.
 */
export class InMemoryNormalGroupMessageDao implements NormalGroupMessageDao {
  private opened = false;
  private readonly messages = new Map<string, NormalGroupMessage>();
  private readonly metas = new Map<string, NormalGroupMetaInput>();
  private readonly reads = new Map<string, number>();

  async open(): Promise<void> {
    this.opened = true;
  }

  async close(): Promise<void> {
    this.opened = false;
  }

  private requireOpen(): void {
    if (!this.opened) throw new Error('NormalGroupMessageDao: not opened — call open() first');
  }

  async insertMessage(message: NormalGroupMessage): Promise<void> {
    this.requireOpen();
    this.messages.set(message.messageId, { ...message });
  }

  async updateStatus(
    messageId: string,
    status: NormalGroupMessageStatus,
    error?: string,
  ): Promise<void> {
    this.requireOpen();
    const existing = this.messages.get(messageId);
    if (existing === undefined) return;
    const next: NormalGroupMessage = { ...existing, status };
    if (error !== undefined) next.errorMessage = error;
    else delete next.errorMessage;
    this.messages.set(messageId, next);
  }

  async updateBodyText(
    groupId: string,
    messageId: string,
    senderId: string,
    text: string,
  ): Promise<boolean> {
    this.requireOpen();
    const existing = this.messages.get(messageId);
    if (existing === undefined || existing.groupId !== groupId || existing.senderId !== senderId) {
      return false;
    }
    if (existing.mediaAttachmentId !== undefined) return false;
    this.messages.set(messageId, { ...existing, bodyText: text });
    return true;
  }

  async rewriteBodyText(
    groupId: string,
    messageId: string,
    senderId: string,
    text: string,
  ): Promise<boolean> {
    this.requireOpen();
    const existing = this.messages.get(messageId);
    if (existing === undefined || existing.groupId !== groupId || existing.senderId !== senderId) {
      return false;
    }
    this.messages.set(messageId, { ...existing, bodyText: text });
    return true;
  }

  async deleteMessage(groupId: string, messageId: string): Promise<void> {
    this.requireOpen();
    // 실 DAO 와 같은 방 범위 강제 — 테스트가 프로덕션보다 느슨하면 공격 경로를 못 잡는다.
    const row = this.messages.get(messageId);
    if (row !== undefined && row.groupId === groupId) this.messages.delete(messageId);
  }

  async hasMessage(groupId: string, messageId: string): Promise<boolean> {
    this.requireOpen();
    return this.messages.get(messageId)?.groupId === groupId;
  }

  async loadMessage(groupId: string, messageId: string): Promise<NormalGroupMessage | null> {
    this.requireOpen();
    const found = this.messages.get(messageId);
    return found === undefined || found.groupId !== groupId ? null : { ...found };
  }

  async findEditRowIds(
    groupId: string,
    targetId: string,
    authorId: string,
    since?: number,
  ): Promise<string[]> {
    this.requireOpen();
    return Array.from(this.messages.values())
      .filter(
        (m) =>
          m.groupId === groupId &&
          (since === undefined || m.timestamp >= since) &&
          isOwnEditOf(m, targetId, authorId),
      )
      .map((m) => m.messageId);
  }

  /** 이 메시지를 작성자가 고친 가장 늦은 수정본 — 목록 미리보기용. */
  private latestEditOf(target: NormalGroupMessage): NormalGroupMessage | null {
    let latest: NormalGroupMessage | null = null;
    for (const m of this.messages.values()) {
      if (m.groupId !== target.groupId) continue;
      // 못 보낸 수정본은 반영하지 않는다(`foldMessageEdits` 와 같다).
      if (m.status === 'failed' || !isOwnEditOf(m, target.messageId, target.senderId)) continue;
      if (latest === null || m.timestamp >= latest.timestamp) latest = m;
    }
    return latest;
  }

  async loadByGroup(groupId: string, limit?: number): Promise<NormalGroupMessage[]> {
    this.requireOpen();
    const filtered = Array.from(this.messages.values())
      .filter((m) => m.groupId === groupId)
      .sort((a, b) => {
        if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
        return a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0;
      });
    const trimmed =
      typeof limit === 'number' && limit >= 0 && filtered.length > limit
        ? filtered.slice(filtered.length - limit)
        : filtered;
    return trimmed.map((m) => ({ ...m }));
  }

  async upsertGroupMeta(input: NormalGroupMetaInput): Promise<void> {
    this.requireOpen();
    this.metas.set(input.groupId, {
      groupId: input.groupId,
      groupName: input.groupName,
      ownerId: input.ownerId,
      memberIds: [...input.memberIds],
    });
  }

  async loadAllGroupSummaries(): Promise<NormalGroupSummary[]> {
    this.requireOpen();
    const out: NormalGroupSummary[] = [];
    for (const [groupId, meta] of this.metas.entries()) {
      // 수정본 줄은 목록 요약에 넣지 않는다(SQL 의 `NOT_EDIT_ROW_SQL` 과 같다).
      const groupMessages = Array.from(this.messages.values()).filter(
        (m) => m.groupId === groupId && !isEditBodyText(m.bodyText),
      );
      const sortedByTs = groupMessages.slice().sort((a, b) => b.timestamp - a.timestamp);
      const last = sortedByTs[0];
      const lastReadAt = this.reads.get(groupId) ?? 0;
      const unreadCount = groupMessages.filter((m) => m.timestamp > lastReadAt).length;
      out.push({
        groupId,
        groupName: meta.groupName,
        ownerId: meta.ownerId,
        memberIds: [...meta.memberIds],
        // 마지막 메시지의 수정본을 얹는다(SQL 쪽과 같다). 보호 글이면 원문 그대로.
        lastMessagePreview:
          last === undefined
            ? null
            : isSealedBodyText(last.bodyText) || isSealedBodyText(this.latestEditOf(last)?.bodyText)
              ? last.bodyText
              : editedPreviewBody(last, this.latestEditOf(last)),
        lastMessageAt: last?.timestamp ?? null,
        unreadCount,
        ...withSealedPreview(
          last ?? null,
          last ? (this.latestEditOf(last)?.bodyText ?? null) : null,
        ),
      });
    }
    out.sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0));
    return out;
  }

  async markGroupRead(groupId: string, now: number): Promise<void> {
    this.requireOpen();
    // 메타가 존재할 때만 · read 마킹 (SQLite 백엔드와 동일 규율).
    if (!this.metas.has(groupId)) return;
    this.reads.set(groupId, now);
  }

  async deleteGroup(groupId: string): Promise<void> {
    this.requireOpen();
    for (const [id, m] of Array.from(this.messages.entries())) {
      if (m.groupId === groupId) this.messages.delete(id);
    }
    this.metas.delete(groupId);
    this.reads.delete(groupId);
  }

  async wipeAll(): Promise<void> {
    this.requireOpen();
    this.messages.clear();
    this.metas.clear();
    this.reads.clear();
  }
}

/**
 * SQLCipher key mismatch 판정 — `normal-message-db.ts::isSqlcipherKeyMismatch` 와
 * · 완전히 동일한 error class 목록. (재설치/`pm clear` 이후 · master 만 새로 파생 ·
 * DB 파일은 · 이전 봉인 그대로 남아있어 · HMAC page 1 실패.)
 */
function isSqlcipherKeyMismatch(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /file is not a database|not a database|SQLITE_NOTADB|hmac check failed|error decrypting|key verification failed/i.test(
    msg,
  );
}

/**
 * SQLCipher DAO 를 · open 시도 · 성공하면 반환 · 실패면 null (fail-close 진입점).
 *
 * Self-heal 규율은 · `normal-message-db.ts::sqliteNormalMessageDaoIfEncrypted` 참고 ·
 * key mismatch 만 · 정확히 감지 → 파일 삭제 · 1회 재오픈 · 그 외는 · null 반환.
 */
export async function sqliteNormalGroupMessageDaoIfEncrypted(): Promise<NormalGroupMessageDao | null> {
  const dao = new SqliteNormalGroupMessageDao();
  try {
    await dao.open();
    return dao;
  } catch (err) {
    if (!isSqlcipherKeyMismatch(err)) {
      return null;
    }
    console.warn(
      '[normal-group-message-db] SQLCipher HMAC mismatch · deleting stale DB · retrying',
      (err as Error).message ?? String(err),
    );
    try {
      await SQLite.deleteDatabaseAsync(NORMAL_GROUP_DB_NAME);
    } catch (deleteErr) {
      console.warn(
        '[normal-group-message-db] delete of stale DB failed:',
        (deleteErr as Error).message ?? String(deleteErr),
      );
      return null;
    }
    try {
      const fresh = new SqliteNormalGroupMessageDao();
      await fresh.open();
      return fresh;
    } catch (retryErr) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn(
          '[normal-group-message-db] retry after delete failed:',
          (retryErr as Error).message ?? String(retryErr),
        );
      }
      return null;
    }
  }
}

/** Logout · DB 파일 삭제 · best-effort. */
export async function deleteNormalGroupDatabase(): Promise<void> {
  try {
    await SQLite.deleteDatabaseAsync(NORMAL_GROUP_DB_NAME);
  } catch {
    // best-effort — file may be absent or a handle still open
  }
}
