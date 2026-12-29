import type { SecretInboundFrame } from './secret-room-model';

/**
 * Local persistence of secret messages — CIPHERTEXT ONLY. A persisted row mirrors
 * a `SecretInboundFrame` (ciphertext_body + body_nonce + metadata); plaintext is
 * NEVER written to disk (CLAUDE.md §5). Decryption happens only at render via the
 * module key, so a re-entered room re-decrypts (or locks, module_off) without any
 * plaintext ever resting on disk. (The SQLite-backed store additionally encrypts
 * these ciphertext rows at rest via SQLCipher — defense in depth.)
 */
export interface SecretMessageRow {
  room_id: string;
  message_id: string;
  sender_user_id: string;
  sender_label: string;
  ciphertext_body: string;
  body_nonce: string;
  ts: string | null;
  /** Reply linkage — the referenced message id ONLY (never the quoted plaintext). */
  reply_to_message_id: string | null;
}

export function frameToRow(roomId: string, frame: SecretInboundFrame): SecretMessageRow {
  return {
    room_id: roomId,
    message_id: frame.id,
    sender_user_id: frame.senderUserId,
    sender_label: frame.senderLabel,
    ciphertext_body: frame.ciphertextBody,
    body_nonce: frame.bodyNonce,
    ts: frame.ts,
    reply_to_message_id: frame.replyToMessageId ?? null,
  };
}

export function rowToFrame(row: SecretMessageRow): SecretInboundFrame {
  return {
    id: row.message_id,
    senderUserId: row.sender_user_id,
    senderLabel: row.sender_label,
    ciphertextBody: row.ciphertext_body,
    bodyNonce: row.body_nonce,
    ts: row.ts,
    ...(row.reply_to_message_id ? { replyToMessageId: row.reply_to_message_id } : {}),
  };
}

export interface SecretMessageStore {
  /** Persist one inbound ciphertext frame (idempotent by room + message id). */
  append(roomId: string, frame: SecretInboundFrame): Promise<void>;
  /** Load all persisted ciphertext frames for a room (oldest first). */
  loadRoom(roomId: string): Promise<SecretInboundFrame[]>;
  /** Drop a room's persisted messages (e.g. on blast / leave). */
  clearRoom(roomId: string): Promise<void>;
  /** Drop ALL persisted secret rows across every room (logout wipe). */
  clearAll(): Promise<void>;
  /** Drop ONE persisted message (secret delete — local + inbound `delete` signal). */
  removeMessage(roomId: string, messageId: string): Promise<void>;
}

/**
 * In-memory store — used in tests and as a fallback when SQLite is unavailable.
 * Holds the same ciphertext-only rows the SQLite store does.
 */
export class InMemorySecretMessageStore implements SecretMessageStore {
  private rows: SecretMessageRow[] = [];

  async append(roomId: string, frame: SecretInboundFrame): Promise<void> {
    const row = frameToRow(roomId, frame);
    const exists = this.rows.some((r) => r.room_id === roomId && r.message_id === row.message_id);
    if (!exists) this.rows.push(row);
  }

  async loadRoom(roomId: string): Promise<SecretInboundFrame[]> {
    return this.rows.filter((r) => r.room_id === roomId).map(rowToFrame);
  }

  async clearRoom(roomId: string): Promise<void> {
    this.rows = this.rows.filter((r) => r.room_id !== roomId);
  }

  async clearAll(): Promise<void> {
    this.rows = [];
  }

  async removeMessage(roomId: string, messageId: string): Promise<void> {
    this.rows = this.rows.filter((r) => !(r.room_id === roomId && r.message_id === messageId));
  }

  /** Test helper: inspect raw persisted rows (assert ciphertext-only at rest). */
  rawRows(): readonly SecretMessageRow[] {
    return this.rows;
  }
}

/** Resolves the encrypted store if available, else null (caller fails closed). */
export type SecretStoreFactory = () => Promise<SecretMessageStore | null>;

/**
 * Fail-closed store selector. Uses the encrypted (SQLCipher) store ONLY if it is
 * actually available; otherwise persists to memory only — it never falls back to
 * an unencrypted on-disk database. The choice is made once, lazily, and cached.
 */
export class FailClosedSecretMessageStore implements SecretMessageStore {
  private resolved: Promise<SecretMessageStore> | null = null;

  constructor(
    private readonly tryEncrypted: SecretStoreFactory,
    private readonly fallback: SecretMessageStore = new InMemorySecretMessageStore(),
  ) {}

  private resolve(): Promise<SecretMessageStore> {
    if (this.resolved === null) {
      this.resolved = this.tryEncrypted()
        .then((store) => store ?? this.fallback)
        .catch(() => this.fallback);
    }
    return this.resolved;
  }

  async append(roomId: string, frame: SecretInboundFrame): Promise<void> {
    return (await this.resolve()).append(roomId, frame);
  }

  async loadRoom(roomId: string): Promise<SecretInboundFrame[]> {
    return (await this.resolve()).loadRoom(roomId);
  }

  async clearRoom(roomId: string): Promise<void> {
    return (await this.resolve()).clearRoom(roomId);
  }

  async clearAll(): Promise<void> {
    return (await this.resolve()).clearAll();
  }

  async removeMessage(roomId: string, messageId: string): Promise<void> {
    return (await this.resolve()).removeMessage(roomId, messageId);
  }
}
