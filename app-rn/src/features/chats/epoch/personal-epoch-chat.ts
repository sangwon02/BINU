import type { EpochContext } from '@/crypto/secret-epoch';

import type { EpochRoomKeys, EpochRoomScope } from '../epoch-room-keys';
import {
  EpochGrantAuthor,
  EpochGrantReader,
  newViewSession,
  type EpochControlTransport,
} from './epoch-grants';
import { registerEpochLifecycle } from './epoch-lifecycle';
import { EpochMessages, type EpochBodySignal } from './epoch-messages';
import type { EpochMessageDatabase } from './epoch-message-store';

export interface PersonalEpochChatOptions {
  userId: string;
  roomKeys: EpochRoomKeys;
  database: EpochMessageDatabase;
  bodySignal: EpochBodySignal;
  /** A distinct live Signal session, never the body/normal session or persistent outbox. */
  control: EpochControlTransport;
  /** Reads an authenticated peer's current view/attachment session. No server hint fallback. */
  authorSession(authorId: string, roomId: string): Promise<string>;
  /** Current recipient permission in addition to the committed original-recipient ledger. */
  recipientAllowed(context: EpochContext): Promise<boolean>;
  sendWire(recipientId: string, frame: Uint8Array): Promise<void>;
  monotonicNow(): number;
  onInvalidate(authorId?: string, roomId?: string): void;
  clearControlState(): void;
}

/** Composition root for the new personal profile. Group and legacy stores are never accessed. */
export function createPersonalEpochChat(options: PersonalEpochChatOptions) {
  const views = new Map<string, { scope: EpochRoomScope; id: string }>();
  const remoteSessions = new Map<string, string>();
  // One unavailable author must not cost another timeout for every historical epoch.
  // This stores no key/grant and never extends a grant's authorization deadline.
  const retryAfter = new Map<string, { viewId: string; at: number; error: unknown }>();
  const sessionPending = new Map<string, { viewId: string; promise: Promise<string> }>();
  let closed = false;
  const view = (roomId: string) => {
    const current = views.get(roomId);
    if (closed || !current || !options.roomKeys.isUnlocked(current.scope))
      throw new Error('epoch_room_locked');
    return current;
  };
  const sessionKey = (c: EpochContext) => JSON.stringify([c.authorId, c.roomId]);
  const reader = new EpochGrantReader({
    userId: options.userId,
    transport: options.control,
    now: options.monotonicNow,
    isReady: () =>
      !closed && [...views.values()].some((current) => options.roomKeys.isUnlocked(current.scope)),
    onLock: (authorId, roomId) => {
      messages.clearPlaintext(authorId, roomId);
      options.onInvalidate(authorId, roomId);
    },
  });
  const messages = new EpochMessages({
    userId: options.userId,
    database: options.database,
    signal: options.bodySignal,
    isReady: (roomId) => {
      try {
        view(roomId);
        return true;
      } catch {
        return false;
      }
    },
    withRoomKey: (roomId, consume) => options.roomKeys.withRoomKey(view(roomId).scope, consume),
    withRemoteEpochKey: (context, consume) =>
      reader.withKey(
        context,
        view(context.roomId).id,
        remoteSessions.get(sessionKey(context)) ?? '',
        consume,
      ),
    requestEpoch: async (context) => {
      const current = view(context.roomId);
      const cachedSession = remoteSessions.get(sessionKey(context));
      if (cachedSession) {
        try {
          reader.withKey(context, current.id, cachedSession, () => undefined);
          return;
        } catch {
          /* Obtain a fresh authenticated view and grant after expiry/revoke. */
        }
      }
      const key = sessionKey(context);
      const failed = retryAfter.get(key);
      if (failed?.viewId === current.id && options.monotonicNow() < failed.at) throw failed.error;
      try {
        let lookup = sessionPending.get(key);
        if (lookup?.viewId !== current.id) {
          lookup = {
            viewId: current.id,
            promise: options.authorSession(context.authorId, context.roomId),
          };
          sessionPending.set(key, lookup);
        }
        let authorSession: string;
        try {
          authorSession = await lookup.promise;
        } finally {
          if (sessionPending.get(key) === lookup) sessionPending.delete(key);
        }
        if (view(context.roomId) !== current) throw new Error('epoch_view_changed');
        remoteSessions.set(key, authorSession);
        await reader.acquire(context, current.id, authorSession);
        if (view(context.roomId) !== current) throw new Error('epoch_view_changed');
        retryAfter.delete(key);
      } catch (error) {
        if (
          views.get(context.roomId) === current &&
          error instanceof Error &&
          [
            'epoch_control_timeout',
            'epoch_control_handshake_timeout',
            'epoch_control_cleared',
            'epoch_control_send_failed',
            'epoch_control_remote_rejected',
            'epoch_response_timeout',
          ].includes(error.message)
        )
          retryAfter.set(key, {
            viewId: current.id,
            at: options.monotonicNow() + 5000,
            error,
          });
        throw error;
      }
    },
    sendWire: options.sendWire,
  });
  const author = new EpochGrantAuthor({
    userId: options.userId,
    now: options.monotonicNow,
    session: (roomId) => {
      try {
        return view(roomId).id;
      } catch {
        return null;
      }
    },
    allowed: async (context, peer) =>
      (await messages.allowed(context, peer)) && (await options.recipientAllowed(context)),
    withRoomKey: (context, consume) =>
      options.roomKeys.withRoomKey(view(context.roomId).scope, consume),
  });
  const lockAll = () => {
    // Invalidate pending async work before notifying renderers or closing database handles.
    messages.lock();
    reader.clear();
    author.clear();
    remoteSessions.clear();
    retryAfter.clear();
    sessionPending.clear();
    views.clear();
    options.roomKeys.flushAll();
    options.clearControlState();
    options.onInvalidate();
  };
  const unregister = registerEpochLifecycle({
    lockAll,
    revoke: (authorId, roomId) => {
      reader.revoke(authorId, roomId);
      messages.clearPlaintext(authorId, roomId);
      options.onInvalidate(authorId, roomId);
    },
  });
  reader.start();
  return {
    messages,
    /** Call after setup/unlock has authenticated the immutable password check. */
    enter(scope: EpochRoomScope): string {
      if (closed || scope.authorId !== options.userId || !options.roomKeys.isUnlocked(scope))
        throw new Error('epoch_room_locked');
      const current = views.get(scope.roomId);
      if (current) return current.id;
      const id = newViewSession();
      views.set(scope.roomId, { scope: { ...scope }, id });
      return id;
    },
    leave(roomId: string): void {
      const current = views.get(roomId);
      if (!current) return;
      views.delete(roomId);
      for (const key of remoteSessions.keys())
        if (JSON.parse(key)[1] === roomId) remoteSessions.delete(key);
      retryAfter.clear();
      sessionPending.clear();
      options.roomKeys.lock(current.scope);
      // Author clears cached grants across rooms; roots in other views stay independent.
      author.clear();
      messages.lock();
      reader.clear();
      options.clearControlState();
      options.onInvalidate(undefined, roomId);
    },
    handleControl(authenticatedSender: string, payload: unknown): Promise<unknown> {
      return author.handle(authenticatedSender, payload);
    },
    lock: lockAll,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      unregister();
      reader.stop();
      await options.database.close();
    },
  };
}
