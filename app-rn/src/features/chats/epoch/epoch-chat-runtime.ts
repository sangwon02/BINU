import { z } from 'zod';
import { bytesToHex, bytesToUtf8, utf8ToBytes } from '@noble/ciphers/utils.js';

import { fromBase64, toBase64 } from '@/crypto/encoding';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import { parseWire } from '@/crypto/secret-epoch';
import {
  getEpochPrekeyResetPending,
  clearEpochPrekeyResetPending,
} from '@/features/module/option-b/epoch-prekey-reset-pending';
import { getSecretModuleClient } from '@/features/module/option-b/secret-module-provider';
import { registerModuleIdentityPub } from '@/features/module/option-b/module-identity-api';

import { createEpochRoomRuntime, type EpochRoomRuntime } from '../epoch-room-runtime';
import type { EpochRoomScope } from '../epoch-room-keys';
import { createEpochBodyPrekeys } from './epoch-body-prekeys';
import { createEpochControlChannel } from './epoch-control-channel';
import { createGroupEpochChat, type GroupEpochChat } from './group-epoch-chat';
import { createPersonalEpochChat } from './personal-epoch-chat';
import { revokeEpochAuthor } from './epoch-lifecycle';
import type { EpochMessageDatabase } from './epoch-message-store';
import { createEpochRelay, type EpochChatApi, type EpochRelayOptions } from './epoch-chat-network';

export interface EpochUiMessage {
  id: string;
  authorId: string;
  text: string | null;
  sentAtMs: number;
  pending?: boolean;
}
export interface EpochConversationSnapshot {
  roomId: string | null;
  peerId: string | null;
  phase: 'preparing' | 'setup' | 'locked' | 'open' | 'error';
  messages: EpochUiMessage[];
  error: string | null;
  busy: boolean;
  loadingMessages: boolean;
}
export const EMPTY_EPOCH_CONVERSATION: EpochConversationSnapshot = {
  roomId: null,
  peerId: null,
  phase: 'preparing',
  messages: [],
  error: null,
  busy: false,
  loadingMessages: false,
};
export interface EpochChatRuntimeOptions {
  userId: string;
  token: string;
  database: EpochMessageDatabase;
  identityProvider: IdentityKeyProvider;
  identityLookup(peer: string): Promise<Uint8Array | null>;
  api: EpochChatApi;
  isReady(): boolean;
  peerFor(roomId: string): string | null;
  noteIncoming(roomId: string, peer: string): void;
  removeRecord(roomId: string): void | Promise<void>;
  roomRuntime?: EpochRoomRuntime;
  relayFactory?: typeof createEpochRelay;
  prekeysFactory?: typeof createEpochBodyPrekeys;
  controlFactory?: typeof createEpochControlChannel;
  chatFactory?: typeof createPersonalEpochChat;
}
/** One foreground text conversation; keys and control state are scoped to this unlocked view. */
export function createEpochChatRuntime(options: EpochChatRuntimeOptions) {
  let closed = false;
  let revision = 0;
  let readRevision = 0;
  let roomId: string | null = null;
  let peerId: string | null = null;
  let scope: EpochRoomScope | null = null;
  let viewId: string | null = null;
  let snapshot = EMPTY_EPOCH_CONVERSATION;
  const listeners = new Set<() => void>();
  let refreshPending: Promise<void> | null = null;
  let pollPending: Promise<void> | null = null;
  let syncPending: Promise<void> | null = null;
  let lastSync = Number.NEGATIVE_INFINITY;
  let lastDiscovery = Number.NEGATIVE_INFINITY;
  const identities = new Map<string, Uint8Array>();
  // Load/pin outside body transactions. Signal callbacks must never nest DB transactions.
  const identityLookup = async (peer: string) => identities.get(peer)?.slice() ?? null;
  async function preparePeer(peer: string): Promise<void> {
    if (identities.has(peer)) return;
    const key = `epoch-peer-identity:${JSON.stringify([options.userId, peer])}`;
    const stored = await options.database.transaction((tx) => tx.get(key));
    const bytes = stored === null ? await options.identityLookup(peer) : fromBase64(stored);
    if (!bytes || bytes.length !== 32) throw new Error('epoch_peer_identity_missing');
    if (!ready()) throw new Error('epoch_room_locked');
    const encoded = toBase64(bytes);
    await options.database.transaction(async (tx) => {
      const previous = await tx.get(key);
      if (previous !== null && previous !== encoded) throw new Error('epoch_peer_identity_changed');
      if (previous === null) await tx.set(key, encoded);
    });
    if (!ready()) throw new Error('epoch_room_locked');
    identities.set(peer, bytes.slice());
  }
  const ready = () => !closed && options.isReady();
  function publish(change: Partial<EpochConversationSnapshot>): void {
    snapshot = { ...snapshot, ...change };
    for (const listener of listeners) listener();
  }
  function invalidate(author?: string, room?: string): void {
    if (room && room !== roomId) return;
    readRevision++;
    if (!author) {
      revision++;
      viewId = null;
      publish({
        phase: snapshot.phase === 'setup' ? 'setup' : 'locked',
        messages: [],
        busy: false,
        loadingMessages: false,
      });
    } else {
      publish({
        messages: snapshot.messages.map((message) =>
          message.authorId === author ? { ...message, text: null } : message,
        ),
      });
    }
  }
  const rooms =
    options.roomRuntime ??
    createEpochRoomRuntime({
      onLock: (s) => {
        if (viewId && s.roomId === roomId) invalidate(undefined, s.roomId);
      },
    });
  let group: GroupEpochChat;
  const relayOptions: EpochRelayOptions = {
    token: options.token,
    isCurrent: ready,
    onDisconnect: () => {
      control?.clear();
      group?.clearRemote();
      if (peerId) revokeEpochAuthor(peerId);
    },
    onPeerOffline: (peer) => {
      control.clear(peer);
      group?.clearRemote(peer);
      revokeEpochAuthor(peer);
    },
    onMessages: () => {
      void poll().catch(report);
    },
  };
  const relay = (options.relayFactory ?? createEpochRelay)(relayOptions);
  const prekeys = (options.prekeysFactory ?? createEpochBodyPrekeys)({
    userId: options.userId,
    database: options.database,
    identityProvider: options.identityProvider,
    identityLookup,
    isReady: ready,
    now: Date.now,
    recovery: options.prekeysFactory
      ? undefined
      : {
          pending: async () => {
            const marker = await getEpochPrekeyResetPending(options.userId);
            if (!marker) return null;
            const moduleClient = getSecretModuleClient();
            const modulePub = await moduleClient.getModuleIdentityPub();
            await registerModuleIdentityPub(modulePub);
            return {
              profile: 'binu-chat-epoch-v1',
              module_identity_pub_base64: toBase64(modulePub),
              reset_id: marker.resetId,
            };
          },
          complete: (resetId) => clearEpochPrekeyResetPending(options.userId, resetId),
        },
  });
  const control = (options.controlFactory ?? createEpochControlChannel)({
    userId: options.userId,
    identityProvider: options.identityProvider,
    identityLookup,
    wire: relay,
    isReady: () => ready() && (viewId !== null || group?.hasOpenRoom()) && relay.isReady(),
    now: () => performance.now(),
    onPeerReset: (peer) => revokeEpochAuthor(peer),
    handleRequest: async (peer, payload) => {
      if (group?.isGroupControl(payload)) return group.handleControl(peer, payload);
      if (
        !ready() ||
        !scope ||
        !viewId ||
        !rooms.service.isUnlocked(scope) ||
        peer !== peerId ||
        options.peerFor(scope.roomId) !== peer
      )
        throw new Error('epoch_room_locked');
      if (
        payload &&
        typeof payload === 'object' &&
        'kind' in payload &&
        payload.kind === 'describe'
      ) {
        if (!('roomId' in payload) || payload.roomId !== scope.roomId)
          throw new Error('epoch_room_mismatch');
        return { kind: 'view', roomId: scope.roomId, viewId };
      }
      return chat.handleControl(peer, payload);
    },
  });
  const chat = (options.chatFactory ?? createPersonalEpochChat)({
    userId: options.userId,
    roomKeys: rooms.service,
    database: { transaction: (work) => options.database.transaction(work), close: async () => {} },
    bodySignal: prekeys.signal,
    control: control.transport,
    authorSession: async (author, room) => {
      const response = await control.request(author, { kind: 'describe', roomId: room });
      const payload = z
        .object({
          kind: z.literal('view'),
          roomId: z.string(),
          viewId: z.string().regex(/^[0-9a-f]{32}$/),
        })
        .parse(response.payload);
      if (response.senderId !== author || payload.roomId !== room)
        throw new Error('epoch_invalid_view_response');
      return payload.viewId;
    },
    recipientAllowed: async (context) =>
      ready() &&
      context.roomId === roomId &&
      context.recipientId === peerId &&
      options.peerFor(context.roomId) === peerId,
    sendWire: async (recipient, frame) => {
      if (!ready()) throw new Error('epoch_room_locked');
      const { header } = parseWire(frame);
      await options.api.send(
        recipient,
        header.roomId,
        bytesToHex(header.deliveryId),
        toBase64(frame),
      );
    },
    monotonicNow: () => performance.now(),
    onInvalidate: invalidate,
    clearControlState: () => control.clear(),
  });
  group = createGroupEpochChat({
    userId: options.userId,
    database: options.database,
    rooms,
    control: control.transport,
    isReady: () => ready() && relay.isReady(),
    preparePeer,
    monotonicNow: () => performance.now(),
    onLock: (authorId, lockedRoomId) => {
      group.clearRemote(authorId);
      if (lockedRoomId === roomId) invalidate(authorId, lockedRoomId);
    },
  });
  function report(error: unknown): void {
    console.warn(
      '[epoch-chat] runtime error',
      error instanceof Error ? error.message : String(error),
    );
    if (ready())
      publish({ error: error instanceof Error ? error.message : 'epoch_operation_failed' });
  }
  function guard(expected: number): void {
    if (!ready() || revision !== expected) throw new Error('epoch_room_locked');
  }
  async function synchronize(force = false): Promise<void> {
    if (syncPending) return syncPending;
    if (!force && Date.now() - lastSync < 60_000) return;
    const operation = prekeys.synchronize().then(() => {
      lastSync = Date.now();
    });
    syncPending = operation;
    try {
      await operation;
    } finally {
      if (syncPending === operation) syncPending = null;
    }
  }
  async function refresh(): Promise<void> {
    if (refreshPending) return refreshPending;
    if (!scope || !viewId || !ready() || !rooms.service.isUnlocked(scope)) return;
    const requested = revision;
    const room = scope.roomId;
    const reading = readRevision;
    const operation = (async () => {
      // Local/root and currently authorized remote rows are immediately renderable.
      // Missing grants are fetched by poll(), never on the UI/send critical path.
      const rows = await chat.messages.read(room, { requestMissingKeys: false });
      try {
        const pending = await chat.messages.pendingIds(room);
        guard(requested);
        if (reading !== readRevision) return;
        publish({
          messages: rows
            .map(({ header, body }) => ({
              id: `${header.authorId}:${bytesToHex(header.messageId)}`,
              authorId: header.authorId,
              text: body === null ? null : bytesToUtf8(body),
              sentAtMs: Number(header.sentAtMs),
              pending: pending.has(bytesToHex(header.messageId)),
            }))
            .sort((a, b) => a.sentAtMs - b.sentAtMs),
        });
      } finally {
        for (const row of rows) row.body?.fill(0);
      }
    })();
    refreshPending = operation;
    try {
      await operation;
    } finally {
      if (refreshPending === operation) refreshPending = null;
    }
  }
  async function poll(): Promise<void> {
    if (pollPending) return pollPending;
    if (!ready()) return;
    const discovery = Date.now() - lastDiscovery >= 60_000;
    const activeRoom = roomId && viewId ? roomId : undefined;
    if (!discovery && !activeRoom) return;
    const requested = revision;
    if (activeRoom) publish({ loadingMessages: true });
    const operation = (async () => {
      const pending = await options.api.pending(discovery ? undefined : activeRoom);
      if (discovery) lastDiscovery = Date.now();
      if (!ready() || revision !== requested) return;
      for (const message of pending) {
        if (!ready() || revision !== requested) return;
        try {
          const frame = fromBase64(message.envelope_base64);
          if (toBase64(frame) !== message.envelope_base64) throw new Error('epoch_invalid_base64');
          const { header } = parseWire(frame);
          if (
            header.authorId !== message.sender_id ||
            header.recipientId !== options.userId ||
            header.roomId !== message.room_id ||
            bytesToHex(header.deliveryId) !== message.delivery_id ||
            header.sentAtMs > BigInt(Number.MAX_SAFE_INTEGER)
          )
            throw new Error('epoch_delivery_metadata_mismatch');
          const incomingScope = await rooms.scopeFor(header.roomId);
          const metadata = await rooms.service.getMetadata(incomingScope);
          if (!ready() || revision !== requested) return;
          if (metadata?.state === 'deleted' || metadata?.state === 'deleting') {
            await options.api.acknowledge(message.receipt_id);
            continue;
          }
          const peer = options.peerFor(header.roomId);
          if (peer !== null && peer !== header.authorId)
            throw new Error('epoch_room_peer_mismatch');
          if (peer === null) options.noteIncoming(header.roomId, header.authorId);
          if (header.roomId !== roomId || !viewId || !rooms.service.isUnlocked(incomingScope))
            continue;
          await chat.messages.receive(frame);
          if (!ready() || revision !== requested) return;
          await options.api.acknowledge(message.receipt_id);
          if (
            snapshot.error &&
            [
              'epoch_control_timeout',
              'epoch_control_handshake_timeout',
              'epoch_control_cleared',
              'epoch_control_send_failed',
              'epoch_control_remote_rejected',
              'epoch_response_timeout',
            ].includes(snapshot.error)
          )
            publish({ error: null });
          await refresh();
        } catch (error) {
          if (revision !== requested) return;
          report(error);
        }
      }
      if (!ready() || revision !== requested) return;
      if (activeRoom)
        await chat.messages.requestReadKeys(activeRoom, async () => {
          guard(requested);
          await refresh();
        });
      if (!ready() || revision !== requested) return;
      await refresh();
    })();
    pollPending = operation;
    try {
      await operation;
    } catch (error) {
      // A late failure belongs to the abandoned view, not the next entry.
      if (requested === revision) throw error;
    } finally {
      if (pollPending === operation) pollPending = null;
      if (requested === revision && ready()) publish({ loadingMessages: false });
    }
  }
  function lock(): void {
    revision++;
    // Old view work is invalidated by revision/crypto serial. A new entry must not
    // join that view's outstanding RPC timeout or cached read promise.
    refreshPending = null;
    pollPending = null;
    const current = roomId;
    viewId = null;
    if (current) chat.leave(current);
    if (scope) rooms.service.lock(scope);
    publish({ phase: 'locked', messages: [], busy: false, loadingMessages: false });
  }
  async function enter(room: string, peer: string): Promise<void> {
    lock();
    roomId = room;
    peerId = peer;
    scope = null;
    publish({ ...EMPTY_EPOCH_CONVERSATION, roomId: room, peerId: peer });
    const requested = revision;
    try {
      if (
        !/^se_[0-9a-f]{32}$/.test(room) ||
        options.peerFor(room) !== peer ||
        peer === options.userId
      )
        throw new Error('epoch_room_peer_mismatch');
      const nextScope = await rooms.scopeFor(room);
      const metadata = await rooms.service.getMetadata(nextScope);
      guard(requested);
      scope = nextScope;
      if (metadata?.state === 'deleting' || metadata?.state === 'deleted')
        throw new Error('epoch_room_deleted');
      if (metadata?.state === 'initializing' && !metadata.passwordCheck)
        throw new Error('epoch_room_setup_incomplete');
      await preparePeer(peer);
      guard(requested);
      publish({ phase: metadata === null ? 'setup' : 'locked', error: null });
    } catch (error) {
      if (requested === revision && ready()) {
        console.warn(
          '[epoch-chat] enter failed',
          error instanceof Error ? error.message : 'epoch_operation_failed',
        );
        publish({
          phase: 'error',
          error: error instanceof Error ? error.message : 'epoch_operation_failed',
        });
      }
    }
  }
  async function open(password: string, confirmation?: string): Promise<void> {
    if (!scope || snapshot.busy) throw new Error('epoch_room_busy');
    const currentScope = scope;
    const requested = revision;
    publish({ busy: true, error: null });
    try {
      await synchronize();
      guard(requested);
      if (confirmation !== undefined) await rooms.setup(currentScope, password, confirmation, 1);
      else await rooms.unlock(currentScope, password);
      guard(requested);
      viewId = chat.enter(currentScope);
      publish({ phase: 'open', busy: false });
      await refresh();
      guard(requested);
      // Password work finishes without waiting for an offline/locked peer.
      // The foreground polling loop retries ciphertext/grants independently.
      void retry(false).catch((error) => {
        if (requested === revision) report(error);
      });
    } catch (error) {
      console.warn(
        '[epoch-chat] open failed',
        error instanceof Error ? error.message : 'epoch_operation_failed',
      );
      if (requested === revision) report(error);
      throw error;
    } finally {
      if (requested === revision) publish({ busy: false });
    }
  }
  async function retry(forceSync = true): Promise<void> {
    if (!ready()) throw new Error('epoch_room_locked');
    const requested = revision;
    publish({ error: null });
    if (!viewId && roomId && peerId && snapshot.phase === 'error') {
      await enter(roomId, peerId);
      return;
    }
    await retryDeletions();
    guard(requested);
    await synchronize(forceSync);
    guard(requested);
    if (roomId && viewId) {
      let failure: unknown;
      try {
        await chat.messages.retryOutbox(roomId);
        guard(requested);
      } catch (error) {
        if (requested !== revision) return;
        failure = error;
        report(error);
      }
      try {
        await poll();
        guard(requested);
      } catch (error) {
        if (requested !== revision) return;
        failure = error;
        report(error);
      }
      await refresh();
      if (failure) throw failure;
    }
  }
  async function cleanupDeletedRoom(deleted: EpochRoomScope): Promise<void> {
    if (!ready()) throw new Error('epoch_room_locked');
    if (roomId === deleted.roomId) lock();
    await chat.messages.deleteRoom(deleted.roomId);
    if (!ready()) throw new Error('epoch_room_locked');
    await options.removeRecord(deleted.roomId);
    if (!ready()) throw new Error('epoch_room_locked');
  }
  async function retryDeletions(): Promise<void> {
    if (!ready()) return;
    await rooms.retryPendingDeletions(cleanupDeletedRoom);
  }
  const timer = setInterval(() => {
    if (!ready()) return;
    void retryDeletions().catch(report);
    if (Date.now() - lastSync > 60_000) void synchronize().catch(report);
    if (roomId && viewId) void chat.messages.retryOutbox(roomId).catch(report);
    void poll().catch(report);
  }, 5000);
  rooms.start();
  void retryDeletions().catch(report);
  relay.start();
  void synchronize().catch(report);
  return {
    group,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    async receiveInvitation(room: string, peer: string): Promise<void> {
      if (!ready()) throw new Error('epoch_room_locked');
      if (!/^se_[0-9a-f]{32}$/.test(room) || !peer || peer === options.userId) return;
      const target = await rooms.scopeFor(room);
      const metadata = await rooms.service.getMetadata(target);
      if (!ready()) throw new Error('epoch_room_locked');
      if (metadata?.state === 'deleting' || metadata?.state === 'deleted') return;
      if (options.peerFor(room) === null) options.noteIncoming(room, peer);
    },
    enter,
    setup: (password: string, confirmation: string) => open(password, confirmation),
    unlock: (password: string) => open(password),
    retry,
    lock,
    leave() {
      lock();
      roomId = null;
      peerId = null;
      scope = null;
    },
    async send(text: string, messageId?: Uint8Array): Promise<void> {
      if (!scope || !peerId || !viewId || snapshot.busy) throw new Error('epoch_room_locked');
      const body = utf8ToBytes(text);
      if (!text.trim() || body.length > 8192) {
        body.fill(0);
        throw new Error('epoch_text_size');
      }
      const currentScope = scope;
      const currentPeer = peerId;
      const requested = revision;
      publish({ busy: true, error: null });
      let before: Set<string> | null = null;
      try {
        before = await chat.messages.pendingIds(currentScope.roomId);
        guard(requested);
        const metadata = await rooms.service.getMetadata(currentScope);
        guard(requested);
        if (metadata?.state !== 'ready') throw new Error('epoch_room_locked');
        if (messageId === undefined)
          await chat.messages.send(
            currentScope.roomId,
            currentPeer,
            metadata.secretVersion,
            body,
            BigInt(Date.now()),
          );
        else
          await chat.messages.send(
            currentScope.roomId,
            currentPeer,
            metadata.secretVersion,
            body,
            BigInt(Date.now()),
            messageId,
          );
      } catch (error) {
        report(error);
        // A committed ciphertext is accepted locally. Retry its bytes; don't leave a duplicate draft.
        if (before === null || !ready() || requested !== revision) throw error;
        const after = await chat.messages.pendingIds(currentScope.roomId);
        if (![...after].some((id) => !before!.has(id))) throw error;
      } finally {
        body.fill(0);
        if (requested === revision) {
          publish({ busy: false });
          await refresh().catch(report);
        }
      }
    },
    async removeRoom(targetRoomId?: string): Promise<void> {
      const target = targetRoomId ?? scope?.roomId;
      if (!target || !/^se_[0-9a-f]{32}$/.test(target) || !options.peerFor(target) || !ready())
        throw new Error('epoch_room_locked');
      lock();
      const current = scope?.roomId === target ? scope : await rooms.scopeFor(target);
      await rooms.deleteRoom(current, cleanupDeletedRoom);
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      revision++;
      clearInterval(timer);
      chat.lock();
      group.close();
      relay.close();
      control.close();
      prekeys.close();
      identities.clear();
      rooms.stop();
      await chat.close();
      listeners.clear();
    },
  };
}
export type EpochChatRuntime = ReturnType<typeof createEpochChatRuntime>;
