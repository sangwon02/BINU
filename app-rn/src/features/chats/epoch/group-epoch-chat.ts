import { bytesToHex, hexToBytes, randomBytes } from '@noble/ciphers/utils.js';
import { z } from 'zod';

import {
  decodeInnerBody,
  decryptLocal,
  decryptWire,
  deriveEpochKey,
  deriveMessageKey,
  encodeInnerBody,
  encryptLocal,
  encryptWire,
  epochAt,
  parseWire,
  type EpochContext,
  type GroupMessageHeader,
  type SealedBytes,
} from '@/crypto/secret-epoch';
import { fromBase64, toBase64 } from '@/crypto/encoding';
import type { EpochRoomRuntime } from '../epoch-room-runtime';
import type { EpochRoomScope } from '../epoch-room-keys';
import {
  EpochGrantAuthor,
  EpochGrantReader,
  epochCacheId,
  newViewSession,
  type EpochControlTransport,
} from './epoch-grants';
import type { EpochMessageDatabase } from './epoch-message-store';

const storedHeaderSchema = z
  .object({
    profile: z.literal('binu-chat-epoch-v1'),
    scope: z.literal(2),
    transportKind: z.union([z.literal(2), z.literal(3)]),
    roomId: z.string().min(1).max(96),
    authorId: z.string().min(1).max(96),
    recipientId: z.string().min(1).max(96),
    secretVersion: z.number().int().min(0).max(0xffff_ffff),
    membershipEpoch: z.string().regex(/^(0|[1-9][0-9]{0,19})$/),
    epochId: z.string().regex(/^(0|[1-9][0-9]{0,19})$/),
    sentAtMs: z.string().regex(/^(0|[1-9][0-9]{0,19})$/),
    messageId: z.string().regex(/^[0-9a-f]{32}$/),
    deliveryId: z.string().regex(/^[0-9a-f]{32}$/),
  })
  .strict();

export type StoredGroupEpochHeader = z.infer<typeof storedHeaderSchema>;

export function storeGroupEpochHeader(header: GroupMessageHeader): StoredGroupEpochHeader {
  return storedHeaderSchema.parse({
    ...header,
    membershipEpoch: header.membershipEpoch.toString(),
    epochId: header.epochId.toString(),
    sentAtMs: header.sentAtMs.toString(),
    messageId: bytesToHex(header.messageId),
    deliveryId: bytesToHex(header.deliveryId),
  });
}

export function restoreGroupEpochHeader(value: unknown): GroupMessageHeader {
  const header = storedHeaderSchema.parse(value);
  return {
    ...header,
    membershipEpoch: BigInt(header.membershipEpoch),
    epochId: BigInt(header.epochId),
    sentAtMs: BigInt(header.sentAtMs),
    messageId: hexToBytes(header.messageId),
    deliveryId: hexToBytes(header.deliveryId),
  };
}

interface GroupView {
  scope: EpochRoomScope;
  id: string;
  membershipEpoch: bigint;
  members: Set<string>;
  secretVersion: number;
}

export interface GroupEpochChatOptions {
  userId: string;
  database: EpochMessageDatabase;
  rooms: EpochRoomRuntime;
  control: EpochControlTransport;
  isReady(): boolean;
  preparePeer(peer: string): Promise<void>;
  monotonicNow(): number;
  onLock(authorId: string, roomId: string): void;
}

export interface GroupEpochSealInput {
  roomId: string;
  recipientId: string;
  membershipEpoch: bigint;
  secretVersion: number;
  sentAtMs: bigint;
  messageId: Uint8Array;
  sealedSender: Uint8Array;
}

function permissionKey(context: EpochContext): string {
  return `group-permission:${JSON.stringify([context.roomId, epochCacheId(context)])}`;
}

function sessionKey(authorId: string, roomId: string): string {
  return JSON.stringify([authorId, roomId]);
}

/** Group Sender Keys remain the inner cipher. This class owns only the epoch outer/local layer. */
export function createGroupEpochChat(options: GroupEpochChatOptions) {
  const views = new Map<string, GroupView>();
  const remoteSessions = new Map<string, string>();
  const receivedWireNonces = new Map<
    string,
    { roomId: string; authorId: string; nonce: Uint8Array }
  >();
  let closed = false;

  function view(roomId: string): GroupView {
    const value = views.get(roomId);
    if (closed || !value || !options.isReady() || !options.rooms.service.isUnlocked(value.scope))
      throw new Error('group_epoch_room_locked');
    return value;
  }

  const reader = new EpochGrantReader({
    userId: options.userId,
    transport: options.control,
    now: options.monotonicNow,
    isReady: () => !closed && options.isReady() && views.size > 0,
    onLock: options.onLock,
  });

  async function authorSession(authorId: string, roomId: string): Promise<string> {
    await options.preparePeer(authorId);
    const response = await options.control.request(authorId, {
      kind: 'describe',
      scope: 2,
      roomId,
    });
    const payload = z
      .object({
        kind: z.literal('view'),
        scope: z.literal(2),
        roomId: z.string(),
        viewId: z.string().regex(/^[0-9a-f]{32}$/),
      })
      .strict()
      .parse(response.payload);
    if (response.senderId !== authorId || payload.roomId !== roomId)
      throw new Error('group_epoch_invalid_view');
    return payload.viewId;
  }

  async function requestEpoch(context: EpochContext): Promise<void> {
    const current = view(context.roomId);
    if (
      (context.scope ?? 1) !== 2 ||
      context.recipientId !== options.userId ||
      !current.members.has(context.authorId) ||
      !current.members.has(options.userId) ||
      context.membershipEpoch > current.membershipEpoch
    )
      throw new Error('group_epoch_membership_rejected');
    const key = sessionKey(context.authorId, context.roomId);
    let authorView = remoteSessions.get(key);
    if (authorView) {
      try {
        reader.withKey(context, current.id, authorView, () => undefined);
        return;
      } catch {
        // The grant expired or the author reopened the room.
      }
    }
    authorView = await authorSession(context.authorId, context.roomId);
    if (views.get(context.roomId) !== current) throw new Error('group_epoch_view_changed');
    remoteSessions.set(key, authorView);
    await reader.acquire(context, current.id, authorView);
  }

  function withMessageKey<T>(
    header: GroupMessageHeader,
    storageRecipient: string,
    consume: (key: Uint8Array) => T,
  ): T {
    const context: EpochContext = { ...header, recipientId: storageRecipient };
    const derive = (epoch: Uint8Array) => {
      const key = deriveMessageKey(epoch, context, header.messageId);
      try {
        return consume(key);
      } finally {
        key.fill(0);
      }
    };
    if (header.authorId === options.userId) {
      const current = view(header.roomId);
      return options.rooms.service.withRoomKey(current.scope, (root) => {
        const epoch = deriveEpochKey(root, context);
        try {
          return derive(epoch);
        } finally {
          epoch.fill(0);
        }
      });
    }
    if (storageRecipient !== options.userId) throw new Error('group_epoch_recipient_mismatch');
    const current = view(header.roomId);
    return reader.withKey(
      context,
      current.id,
      remoteSessions.get(sessionKey(header.authorId, header.roomId)) ?? '',
      derive,
    );
  }

  const author = new EpochGrantAuthor({
    userId: options.userId,
    now: options.monotonicNow,
    session: (roomId) => views.get(roomId)?.id ?? null,
    allowed: async (context, readerId) => {
      const current = views.get(context.roomId);
      if (
        !current ||
        (context.scope ?? 1) !== 2 ||
        context.authorId !== options.userId ||
        context.recipientId !== readerId ||
        !current.members.has(readerId) ||
        context.membershipEpoch > current.membershipEpoch
      )
        return false;
      return (await options.database.transaction((tx) => tx.get(permissionKey(context)))) === '1';
    },
    withRoomKey: (context, consume) =>
      options.rooms.service.withRoomKey(view(context.roomId).scope, consume),
  });

  function leave(roomId: string): void {
    const current = views.get(roomId);
    if (!current) return;
    views.delete(roomId);
    options.rooms.service.lock(current.scope);
    author.clear();
    reader.clear();
    for (const key of [...remoteSessions.keys()]) {
      if (JSON.parse(key)[1] === roomId) remoteSessions.delete(key);
    }
    for (const [key, value] of receivedWireNonces) {
      if (value.roomId !== roomId) continue;
      value.nonce.fill(0);
      receivedWireNonces.delete(key);
    }
  }

  reader.start();
  return {
    hasOpenRoom(): boolean {
      return views.size > 0;
    },
    members(roomId: string): string[] {
      return [...view(roomId).members];
    },
    isOpen(roomId: string): boolean {
      const current = views.get(roomId);
      return current !== undefined && options.rooms.service.isUnlocked(current.scope);
    },
    async inspect(roomId: string): Promise<'setup' | 'locked' | 'open'> {
      const scope = await options.rooms.scopeFor(roomId);
      const metadata = await options.rooms.service.getMetadata(scope);
      if (metadata?.state === 'deleting' || metadata?.state === 'deleted')
        throw new Error('group_epoch_room_deleted');
      if (views.has(roomId) && options.rooms.service.isUnlocked(scope)) return 'open';
      return metadata === null ? 'setup' : 'locked';
    },
    async open(
      roomId: string,
      password: string,
      membershipEpoch: bigint,
      members: readonly string[],
      confirmation?: string,
    ): Promise<void> {
      if (!roomId.startsWith('sg_') || membershipEpoch < 0n)
        throw new Error('group_epoch_invalid_room');
      const unique = new Set(members.filter(Boolean));
      if (!unique.has(options.userId)) throw new Error('group_epoch_not_member');
      for (const peer of unique) if (peer !== options.userId) await options.preparePeer(peer);
      const scope = await options.rooms.scopeFor(roomId);
      if (confirmation === undefined) await options.rooms.unlock(scope, password);
      else await options.rooms.setup(scope, password, confirmation, 1);
      const metadata = await options.rooms.service.getMetadata(scope);
      if (metadata?.state !== 'ready') throw new Error('group_epoch_room_locked');
      views.set(roomId, {
        scope,
        id: newViewSession(),
        membershipEpoch,
        members: unique,
        secretVersion: metadata.secretVersion,
      });
      author.clear();
    },
    updateMembership(roomId: string, membershipEpoch: bigint, members: readonly string[]): void {
      const current = view(roomId);
      const unique = new Set(members.filter(Boolean));
      if (!unique.has(options.userId)) {
        leave(roomId);
        return;
      }
      if (membershipEpoch < current.membershipEpoch) throw new Error('group_epoch_replay');
      if (membershipEpoch !== current.membershipEpoch) {
        current.membershipEpoch = membershipEpoch;
        current.members = unique;
        author.clear();
        reader.clear();
      } else current.members = unique;
    },
    leave,
    async removeRoom(roomId: string, cleanup: () => Promise<void>): Promise<void> {
      const current = views.get(roomId);
      const scope = current?.scope ?? (await options.rooms.scopeFor(roomId));
      leave(roomId);
      await options.rooms.deleteRoom(scope, async () => {
        await cleanup();
        await options.database.transaction(async (tx) => {
          for (const item of await tx.list('group-permission:'))
            if (item.key.includes(JSON.stringify(roomId))) await tx.remove(item.key);
          for (const item of await tx.list('group-outbox:'))
            if (item.value.includes(JSON.stringify(roomId))) await tx.remove(item.key);
        });
      });
    },
    createCommonHeader(
      roomId: string,
      sentAtMs: bigint,
      messageId: Uint8Array,
    ): GroupMessageHeader {
      const current = view(roomId);
      return {
        profile: 'binu-chat-epoch-v1',
        scope: 2,
        transportKind: 2,
        roomId,
        authorId: options.userId,
        recipientId: options.userId,
        secretVersion: current.secretVersion,
        membershipEpoch: current.membershipEpoch,
        epochId: epochAt(sentAtMs),
        sentAtMs,
        messageId,
        deliveryId: randomBytes(16),
      };
    },
    encodeCommonBody(header: GroupMessageHeader, body: Uint8Array): Uint8Array {
      return encodeInnerBody(header, body);
    },
    decodeCommonBody(header: GroupMessageHeader, body: Uint8Array): Uint8Array {
      return decodeInnerBody(header, body);
    },
    async sealWire(input: GroupEpochSealInput): Promise<Uint8Array> {
      const current = view(input.roomId);
      if (
        input.membershipEpoch !== current.membershipEpoch ||
        !current.members.has(input.recipientId) ||
        input.recipientId === options.userId
      )
        throw new Error('group_epoch_recipient_rejected');
      const header: GroupMessageHeader = {
        profile: 'binu-chat-epoch-v1',
        scope: 2,
        transportKind: 2,
        roomId: input.roomId,
        authorId: options.userId,
        recipientId: input.recipientId,
        secretVersion: input.secretVersion,
        membershipEpoch: input.membershipEpoch,
        epochId: epochAt(input.sentAtMs),
        sentAtMs: input.sentAtMs,
        messageId: input.messageId.slice(),
        deliveryId: randomBytes(16),
      };
      await options.database.transaction((tx) => tx.set(permissionKey(header), '1'));
      return withMessageKey(header, input.recipientId, (key) =>
        encryptWire(key, header, input.sealedSender),
      );
    },
    async openWire(
      frame: Uint8Array,
    ): Promise<{ header: GroupMessageHeader; sealedSender: Uint8Array }> {
      const parsed = parseWire(frame);
      if (parsed.header.scope !== 2 || parsed.header.recipientId !== options.userId)
        throw new Error('group_epoch_recipient_mismatch');
      const header = parsed.header;
      await requestEpoch(header);
      const opened = withMessageKey(header, options.userId, (key) => decryptWire(key, frame));
      const deliveryId = bytesToHex(header.deliveryId);
      receivedWireNonces.get(deliveryId)?.nonce.fill(0);
      receivedWireNonces.set(deliveryId, {
        roomId: header.roomId,
        authorId: header.authorId,
        nonce: parsed.nonce.slice(),
      });
      return { header, sealedSender: opened.plaintext };
    },
    async sealLocal(header: GroupMessageHeader, body: Uint8Array): Promise<SealedBytes> {
      const recipient = header.authorId === options.userId ? options.userId : header.recipientId;
      if (header.authorId === options.userId)
        return withMessageKey(header, recipient, (key) =>
          encryptLocal(key, header, recipient, body),
        );
      await requestEpoch(header);
      const deliveryId = bytesToHex(header.deliveryId);
      const received = receivedWireNonces.get(deliveryId);
      if (!received || received.roomId !== header.roomId || received.authorId !== header.authorId)
        throw new Error('group_epoch_wire_nonce_missing');
      try {
        return withMessageKey(header, recipient, (key) =>
          encryptLocal(key, header, recipient, body, [received.nonce]),
        );
      } finally {
        received.nonce.fill(0);
        receivedWireNonces.delete(deliveryId);
      }
    },
    async openLocal(header: GroupMessageHeader, record: SealedBytes): Promise<Uint8Array> {
      const recipient = header.authorId === options.userId ? options.userId : header.recipientId;
      if (header.authorId !== options.userId) await requestEpoch(header);
      return withMessageKey(header, recipient, (key) =>
        decryptLocal(key, header, recipient, record),
      );
    },
    async queueWires(frames: readonly Uint8Array[]): Promise<void> {
      const records = frames.map((frame) => {
        const { header } = parseWire(frame);
        if (header.scope !== 2 || header.authorId !== options.userId)
          throw new Error('group_epoch_outbox_invalid');
        view(header.roomId);
        return {
          key: `group-outbox:${bytesToHex(header.deliveryId)}`,
          value: JSON.stringify({
            roomId: header.roomId,
            messageId: bytesToHex(header.messageId),
            recipientId: header.recipientId,
            wire: toBase64(frame),
          }),
        };
      });
      await options.database.transaction(async (tx) => {
        for (const record of records) await tx.set(record.key, record.value);
      });
    },
    async completeWire(frame: Uint8Array): Promise<void> {
      const { header } = parseWire(frame);
      await options.database.transaction((tx) =>
        tx.remove(`group-outbox:${bytesToHex(header.deliveryId)}`),
      );
    },
    async retryOutbox(
      roomId: string,
      messageId: string,
      send: (recipientId: string, frame: Uint8Array) => Promise<void>,
    ): Promise<number> {
      view(roomId);
      const pending = await options.database.transaction((tx) => tx.list('group-outbox:'));
      let delivered = 0;
      for (const item of pending) {
        const record = z
          .object({
            roomId: z.string(),
            messageId: z.string().regex(/^[0-9a-f]{32}$/),
            recipientId: z.string(),
            wire: z.string(),
          })
          .strict()
          .parse(JSON.parse(item.value));
        if (record.roomId !== roomId || record.messageId !== messageId) continue;
        const frame = fromBase64(record.wire);
        await send(record.recipientId, frame);
        await options.database.transaction((tx) => tx.remove(item.key));
        delivered += 1;
      }
      return delivered;
    },
    async handleControl(peer: string, payload: unknown): Promise<unknown> {
      if (
        payload &&
        typeof payload === 'object' &&
        'kind' in payload &&
        payload.kind === 'describe' &&
        'scope' in payload &&
        payload.scope === 2 &&
        'roomId' in payload &&
        typeof payload.roomId === 'string'
      ) {
        const current = view(payload.roomId);
        if (!current.members.has(peer)) throw new Error('group_epoch_not_member');
        return { kind: 'view', scope: 2, roomId: payload.roomId, viewId: current.id };
      }
      return author.handle(peer, payload);
    },
    isGroupControl(payload: unknown): boolean {
      if (!payload || typeof payload !== 'object') return false;
      if ('scope' in payload && payload.scope === 2) return true;
      if ('context' in payload && payload.context && typeof payload.context === 'object')
        return 'scope' in payload.context && payload.context.scope === 2;
      return false;
    },
    clearRemote(peer?: string): void {
      reader.clear();
      if (peer === undefined) {
        remoteSessions.clear();
        for (const value of receivedWireNonces.values()) value.nonce.fill(0);
        receivedWireNonces.clear();
      } else {
        for (const key of [...remoteSessions.keys()]) {
          if (JSON.parse(key)[0] === peer) remoteSessions.delete(key);
        }
        for (const [key, value] of receivedWireNonces) {
          if (value.authorId !== peer) continue;
          value.nonce.fill(0);
          receivedWireNonces.delete(key);
        }
      }
    },
    close(): void {
      if (closed) return;
      closed = true;
      reader.stop();
      author.clear();
      for (const current of views.values()) options.rooms.service.lock(current.scope);
      views.clear();
      remoteSessions.clear();
      for (const value of receivedWireNonces.values()) value.nonce.fill(0);
      receivedWireNonces.clear();
    },
  };
}

export type GroupEpochChat = ReturnType<typeof createGroupEpochChat>;
