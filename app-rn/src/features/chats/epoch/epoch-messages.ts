import { bytesToHex, equalBytes, hexToBytes, randomBytes } from '@noble/ciphers/utils.js';
import { z } from 'zod';

import {
  deriveEpochKey,
  deriveMessageKey,
  encryptWire,
  decryptWire,
  parseWire,
  encryptLocal,
  decryptLocal,
  encodeInnerBody,
  decodeInnerBody,
  type EpochContext,
  type PersonalMessageHeader,
} from '@/crypto/secret-epoch';
import { fromBase64, toBase64 } from '@/crypto/encoding';

import {
  epochStoredHeaderSchema,
  type EpochMessageDatabase,
  type EpochTransaction,
} from './epoch-message-store';
import { epochCacheId } from './epoch-grants';

/** Adapters stage every Signal mutation (including one-time prekey consumption) in tx. */
export interface EpochBodySignal {
  encrypt(
    tx: EpochTransaction,
    header: PersonalMessageHeader,
    body: Uint8Array,
  ): Promise<Uint8Array>;
  decrypt(
    tx: EpochTransaction,
    header: PersonalMessageHeader,
    wire: Uint8Array,
  ): Promise<Uint8Array>;
}
export interface EpochMessageOptions {
  userId: string;
  database: EpochMessageDatabase;
  signal: EpochBodySignal;
  isReady: (roomId: string) => boolean;
  withRoomKey: <T>(roomId: string, consume: (key: Uint8Array) => T) => T;
  withRemoteEpochKey: <T>(context: EpochContext, consume: (key: Uint8Array) => T) => T;
  requestEpoch: (context: EpochContext) => Promise<void>;
  sendWire: (recipientId: string, wire: Uint8Array) => Promise<void>;
}
const rowSchema = z
  .object({
    header: epochStoredHeaderSchema,
    storageRecipient: z.string(),
    nonce: z.string(),
    ciphertext: z.string(),
  })
  .strict();
const outboxSchema = z.object({ header: epochStoredHeaderSchema, wire: z.string() }).strict();
function storedHeader(h: PersonalMessageHeader): z.infer<typeof epochStoredHeaderSchema> {
  return epochStoredHeaderSchema.parse({
    ...h,
    membershipEpoch: h.membershipEpoch.toString(),
    epochId: h.epochId.toString(),
    sentAtMs: h.sentAtMs.toString(),
    messageId: bytesToHex(h.messageId),
    deliveryId: bytesToHex(h.deliveryId),
  });
}
function headerFromStored(h: z.infer<typeof epochStoredHeaderSchema>): PersonalMessageHeader {
  return {
    ...h,
    membershipEpoch: BigInt(h.membershipEpoch),
    epochId: BigInt(h.epochId),
    sentAtMs: BigInt(h.sentAtMs),
    messageId: hexToBytes(h.messageId),
    deliveryId: hexToBytes(h.deliveryId),
  };
}
function axis(...parts: string[]): string {
  return JSON.stringify(parts);
}
function rowKey(h: PersonalMessageHeader): string {
  return `row:${axis(h.roomId, h.authorId, bytesToHex(h.messageId))}`;
}

/** New profile only. No legacy K_author fallback is possible inside this pipeline. */
export class EpochMessages {
  private serial = 0;
  private readonly rendered = new Map<Uint8Array, { authorId: string; roomId: string }>();
  constructor(private readonly options: EpochMessageOptions) {}
  lock(): void {
    this.serial++;
    this.clearPlaintext();
  }
  clearPlaintext(authorId?: string, roomId?: string): void {
    for (const [bytes, scope] of this.rendered) {
      if (
        (authorId === undefined || scope.authorId === authorId) &&
        (roomId === undefined || scope.roomId === roomId)
      ) {
        bytes.fill(0);
        this.rendered.delete(bytes);
      }
    }
  }
  private guard(roomId: string, serial: number): void {
    if (this.serial !== serial || !this.options.isReady(roomId))
      throw new Error('epoch_room_locked');
  }
  private withMessageKey<T>(
    h: PersonalMessageHeader,
    recipient: string,
    consume: (key: Uint8Array) => T,
  ): T {
    const context: EpochContext = { ...h, recipientId: recipient };
    const derive = (epoch: Uint8Array): T => {
      const key = deriveMessageKey(epoch, context, h.messageId);
      try {
        return consume(key);
      } finally {
        key.fill(0);
      }
    };
    if (h.authorId === this.options.userId) {
      return this.options.withRoomKey(h.roomId, (root) => {
        const epoch = deriveEpochKey(root, context);
        try {
          return derive(epoch);
        } finally {
          epoch.fill(0);
        }
      });
    }
    if (recipient !== this.options.userId) throw new Error('epoch_recipient_mismatch');
    return this.options.withRemoteEpochKey(context, derive);
  }
  async send(
    roomId: string,
    recipientId: string,
    secretVersion: number,
    body: Uint8Array,
    sentAtMs: bigint,
    messageIdOverride?: Uint8Array,
  ): Promise<string> {
    const serial = this.serial;
    this.guard(roomId, serial);
    if (recipientId === this.options.userId) throw new Error('epoch_self_recipient');
    if (messageIdOverride !== undefined && messageIdOverride.length !== 16)
      throw new Error('epoch_message_id_invalid');
    const header: PersonalMessageHeader = {
      profile: 'binu-chat-epoch-v1',
      scope: 1,
      transportKind: 1,
      roomId,
      authorId: this.options.userId,
      recipientId,
      secretVersion,
      membershipEpoch: 0n,
      epochId: sentAtMs / 300_000n,
      sentAtMs,
      messageId: messageIdOverride?.slice() ?? randomBytes(16),
      deliveryId: randomBytes(16),
    };
    storedHeader(header);
    const inner = encodeInnerBody(header, body);
    let wire: Uint8Array;
    try {
      wire = await this.options.database.transaction(async (tx) => {
        const lastKey = `last-epoch:${axis(roomId, header.authorId)}`;
        const last = await tx.get(lastKey);
        if (last !== null && header.epochId < BigInt(last)) throw new Error('epoch_clock_rollback');
        const signal = await this.options.signal.encrypt(tx, header, inner);
        let frame: Uint8Array;
        try {
          this.guard(roomId, serial);
          frame = this.withMessageKey(header, recipientId, (key) =>
            encryptWire(key, header, signal),
          );
        } finally {
          signal.fill(0);
        }
        const local = this.withMessageKey(header, header.authorId, (key) =>
          encryptLocal(key, header, header.authorId, inner),
        );
        await tx.set(
          rowKey(header),
          JSON.stringify({
            header: storedHeader(header),
            storageRecipient: header.authorId,
            nonce: toBase64(local.nonce),
            ciphertext: toBase64(local.ciphertext),
          }),
        );
        await tx.set(`permission:${epochCacheId(header)}`, '1');
        await tx.set(
          `outbox:${bytesToHex(header.deliveryId)}`,
          JSON.stringify({ header: storedHeader(header), wire: toBase64(frame) }),
        );
        await tx.set(lastKey, header.epochId.toString());
        this.guard(roomId, serial);
        return frame;
      });
    } finally {
      inner.fill(0);
    }
    this.guard(roomId, serial);
    // A failure here leaves the exact committed bytes for retry; never re-encrypt an outbox.
    await this.options.sendWire(recipientId, wire);
    await this.options.database.transaction((tx) =>
      tx.remove(`outbox:${bytesToHex(header.deliveryId)}`),
    );
    return bytesToHex(header.messageId);
  }
  async retryOutbox(roomId?: string): Promise<void> {
    const serial = this.serial;
    const pending = await this.options.database.transaction((tx) => tx.list('outbox:'));
    for (const item of pending) {
      const data = outboxSchema.parse(JSON.parse(item.value));
      if (data.header.authorId !== this.options.userId)
        throw new Error('epoch_outbox_account_mismatch');
      if (roomId !== undefined && data.header.roomId !== roomId) continue;
      this.guard(data.header.roomId, serial);
      await this.options.sendWire(data.header.recipientId, fromBase64(data.wire));
      await this.options.database.transaction((tx) => tx.remove(item.key));
    }
  }
  /** Persist ciphertext before requesting a grant. ACK only after this method succeeds. */
  async receive(frame: Uint8Array): Promise<void> {
    const parsed = parseWire(frame);
    if (parsed.header.scope !== 1) throw new Error('epoch_personal_frame_required');
    const header = parsed.header;
    if (header.recipientId !== this.options.userId || header.authorId === this.options.userId)
      throw new Error('epoch_recipient_mismatch');
    const serial = this.serial;
    const inboxKey = `inbox:${axis(header.authorId, bytesToHex(header.deliveryId))}`;
    const done = await this.options.database.transaction(async (tx) => {
      const existing = await tx.get(inboxKey);
      const encoded = toBase64(frame);
      if (existing !== null && existing !== encoded && existing !== 'done')
        throw new Error('epoch_delivery_conflict');
      if (existing === null) await tx.set(inboxKey, encoded);
      return existing === 'done';
    });
    if (done) return;
    this.guard(header.roomId, serial);
    await this.options.requestEpoch(header);
    this.guard(header.roomId, serial);
    await this.options.database.transaction(async (tx) => {
      if ((await tx.get(inboxKey)) === 'done') return;
      const outer = this.withMessageKey(header, this.options.userId, (key) =>
        decryptWire(key, frame),
      );
      let inner: Uint8Array | undefined;
      try {
        inner = await this.options.signal.decrypt(tx, header, outer.plaintext);
        this.guard(header.roomId, serial);
        const body = decodeInnerBody(header, inner);
        body.fill(0);
        const existing = await tx.get(rowKey(header));
        if (existing !== null) {
          const previous = rowSchema.parse(JSON.parse(existing));
          const incoming = storedHeader(header);
          if (
            JSON.stringify({ ...previous.header, deliveryId: incoming.deliveryId }) !==
              JSON.stringify(incoming) ||
            previous.storageRecipient !== this.options.userId
          )
            throw new Error('epoch_message_conflict');
          const previousInner = this.withMessageKey(header, this.options.userId, (key) =>
            decryptLocal(key, header, this.options.userId, {
              nonce: fromBase64(previous.nonce),
              ciphertext: fromBase64(previous.ciphertext),
            }),
          );
          try {
            if (!equalBytes(previousInner, inner)) throw new Error('epoch_message_conflict');
          } finally {
            previousInner.fill(0);
          }
        }
        if (existing === null) {
          const local = this.withMessageKey(header, this.options.userId, (key) =>
            encryptLocal(key, header, this.options.userId, inner!, [parseWire(frame).nonce]),
          );
          await tx.set(
            rowKey(header),
            JSON.stringify({
              header: storedHeader(header),
              storageRecipient: this.options.userId,
              nonce: toBase64(local.nonce),
              ciphertext: toBase64(local.ciphertext),
            }),
          );
        }
        await tx.set(inboxKey, 'done');
        this.guard(header.roomId, serial);
      } finally {
        outer.plaintext.fill(0);
        inner?.fill(0);
      }
    });
  }
  /** Acquire history grants separately from rendering; never hold a DB transaction over RPC. */
  async requestReadKeys(roomId: string, onAcquired: () => Promise<void>): Promise<void> {
    const serial = this.serial;
    const records = await this.options.database.transaction((tx) => tx.list('row:'));
    const seen = new Set<string>();
    for (const record of records) {
      this.guard(roomId, serial);
      const row = rowSchema.parse(JSON.parse(record.value));
      if (row.header.roomId !== roomId || row.header.authorId === this.options.userId) continue;
      const header = headerFromStored(row.header);
      const key = epochCacheId(header);
      if (seen.has(key)) continue;
      seen.add(key);
      // Prefer an existing, unexpired view-bound grant. Do not request a key on every poll.
      try {
        this.options.withRemoteEpochKey(header, () => undefined);
        continue;
      } catch {
        this.guard(roomId, serial);
      }
      try {
        await this.options.requestEpoch(header);
      } catch {
        this.guard(roomId, serial);
        continue;
      }
      this.guard(roomId, serial);
      await onAcquired();
    }
  }
  async read(
    roomId: string,
    options: { requestMissingKeys?: boolean } = {},
  ): Promise<{ header: PersonalMessageHeader; body: Uint8Array | null }[]> {
    const serial = this.serial;
    this.clearPlaintext(undefined, roomId);
    const records = await this.options.database.transaction((tx) => tx.list('row:'));
    const result: { header: PersonalMessageHeader; body: Uint8Array | null }[] = [];
    const unavailable = new Set<string>();
    try {
      for (const record of records) {
        const row = rowSchema.parse(JSON.parse(record.value));
        if (row.header.roomId !== roomId) continue;
        const header = headerFromStored(row.header);
        let body: Uint8Array | null = null;
        this.guard(roomId, serial);
        try {
          if (header.authorId !== this.options.userId && options.requestMissingKeys !== false) {
            const contextId = epochCacheId(header);
            if (unavailable.has(contextId)) throw new Error('epoch_grant_unavailable');
            try {
              await this.options.requestEpoch(header);
            } catch (error) {
              unavailable.add(contextId);
              throw error;
            }
          }
          this.guard(roomId, serial);
          body = this.withMessageKey(header, row.storageRecipient, (key) => {
            const inner = decryptLocal(key, header, row.storageRecipient, {
              nonce: fromBase64(row.nonce),
              ciphertext: fromBase64(row.ciphertext),
            });
            try {
              return decodeInnerBody(header, inner);
            } finally {
              inner.fill(0);
            }
          });
        } catch {
          this.guard(roomId, serial);
        }
        if (body !== null)
          this.rendered.set(body, { authorId: header.authorId, roomId: header.roomId });
        result.push({ header, body });
      }
      this.guard(roomId, serial);
      return result;
    } catch (error) {
      for (const row of result) {
        row.body?.fill(0);
        if (row.body) this.rendered.delete(row.body);
      }
      throw error;
    }
  }
  async pendingIds(roomId: string): Promise<Set<string>> {
    return this.options.database.transaction(async (tx) => {
      const result = new Set<string>();
      for (const item of await tx.list('outbox:')) {
        const row = outboxSchema.parse(JSON.parse(item.value));
        if (row.header.roomId === roomId) result.add(row.header.messageId);
      }
      return result;
    });
  }
  /** Call after the durable room-key deletion marker is written. Prekeys are account-wide. */
  async deleteRoom(roomId: string): Promise<void> {
    this.clearPlaintext(undefined, roomId);
    await this.options.database.transaction(async (tx) => {
      for (const item of await tx.list('row:')) {
        const row = rowSchema.parse(JSON.parse(item.value));
        if (row.header.roomId === roomId) await tx.remove(item.key);
      }
      for (const item of await tx.list('outbox:')) {
        if (outboxSchema.parse(JSON.parse(item.value)).header.roomId === roomId)
          await tx.remove(item.key);
      }
      for (const item of await tx.list('inbox:')) {
        // Keep consumed-delivery tombstones to reject replay after deleting a room.
        if (item.value !== 'done' && parseWire(fromBase64(item.value)).header.roomId === roomId)
          await tx.set(item.key, 'done');
      }
      for (const prefix of ['permission:', 'last-epoch:', 'epoch-body-session:']) {
        for (const item of await tx.list(prefix)) {
          const axis: unknown = JSON.parse(item.key.slice(prefix.length));
          const roomIndex = prefix === 'permission:' ? 2 : prefix === 'last-epoch:' ? 0 : 3;
          if (Array.isArray(axis) && axis[roomIndex] === roomId) await tx.remove(item.key);
        }
      }
    });
  }
  async allowed(context: EpochContext, reader: string): Promise<boolean> {
    if (
      context.authorId !== this.options.userId ||
      context.recipientId !== reader ||
      !this.options.isReady(context.roomId)
    )
      return false;
    return this.options.database.transaction(
      async (tx) => (await tx.get(`permission:${epochCacheId(context)}`)) === '1',
    );
  }
}
