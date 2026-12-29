import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';
import { z } from 'zod';

import { createApiClient, serverBaseUrl } from '@/api/client';
import { chatSocket } from '@/api/ws/socket-client';
import { fromBase64, toBase64 } from '@/crypto/encoding';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

import { useSecretPeerConversationsStore } from '../secret-peer-conversations-store';
import { createEpochChatApi } from './epoch-chat-network';
import {
  createEpochChatRuntime,
  EMPTY_EPOCH_CONVERSATION,
  type EpochChatRuntime,
} from './epoch-chat-runtime';
import { isEpochRoomId, SECRET_EPOCH_STARTED_SIGNAL } from './epoch-room-id';
import type { GroupEpochChat } from './group-epoch-chat';
import { hasEpochMediaPicker } from './epoch-media-picker-lease';
export type { EpochUiMessage } from './epoch-chat-runtime';

const useRuntimeStore = create<{ runtime: EpochChatRuntime | null; error: string | null }>(() => ({
  runtime: null,
  error: null,
}));
const subscribeNothing = () => () => {};
const emptySnapshot = () => EMPTY_EPOCH_CONVERSATION;

/** The list's delete action uses the same BLE deletion/DB cleanup as the open room. */
export async function deleteEpochConversation(roomId: string): Promise<void> {
  const runtime = useRuntimeStore.getState().runtime;
  if (!runtime) throw new Error('epoch_module_not_ready');
  await runtime.removeRoom(roomId);
}

/** Secret-group send/receive/storage paths share the single authenticated epoch runtime. */
export function getGroupEpochChat(): GroupEpochChat | null {
  return useRuntimeStore.getState().runtime?.group ?? null;
}

export async function deleteGroupEpochRoom(roomId: string): Promise<void> {
  const group = getGroupEpochChat();
  if (group === null) throw new Error('epoch_module_not_ready');
  await group.removeRoom(roomId, async () => undefined);
}

/** Mounted once by the authenticated app layout; the module vault owns the database handle. */
export function useEpochChatBootstrap(): void {
  const username = useAuthStore((state) => state.username);
  const token = useAuthStore((state) => state.token);
  const status = useAuthStore((state) => state.status);
  const database = useSecretVaultStore((state) => state.epochDatabase);
  const identity = useCryptoStore((state) => state.identityProvider);
  const moduleReady = useSecretModuleStore(
    (state) => state.phase === 'ready' && !state.enrollmentFlowActive,
  );
  const moduleClient = useSecretModuleStore((state) => state.client);
  const pendingInvitations = useRef(new Map<string, { peer: string; token: string }>());
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  useEffect(() => {
    let pickerTimeout: ReturnType<typeof setTimeout> | null = null;
    const subscription = AppState.addEventListener('change', (state) => {
      if (pickerTimeout !== null) {
        clearTimeout(pickerTimeout);
        pickerTimeout = null;
      }
      if (state === 'active') {
        setForeground(true);
        return;
      }
      if (hasEpochMediaPicker()) {
        // Android DocumentsUI/Photo Picker briefly owns the foreground. Keep
        // this room only for the scoped picker round trip, never indefinitely.
        pickerTimeout = setTimeout(() => {
          pickerTimeout = null;
          useRuntimeStore.getState().runtime?.lock();
          setForeground(false);
        }, 30_000);
        return;
      }
      useRuntimeStore.getState().runtime?.lock();
      setForeground(false);
    });
    return () => {
      subscription.remove();
      if (pickerTimeout !== null) clearTimeout(pickerTimeout);
    };
  }, []);
  useEffect(() => {
    if (!username || !token || status !== 'authenticated') return;
    const invitations = pendingInvitations.current;
    let disposed = false;
    let flushing = false;
    const flushInvitations = async () => {
      if (flushing || disposed) return;
      const runtime = useRuntimeStore.getState().runtime;
      if (!runtime) return;
      flushing = true;
      try {
        for (const [room, invitation] of invitations) {
          if (disposed || useAuthStore.getState().token !== token) return;
          if (invitation.token !== token) continue;
          try {
            await runtime.receiveInvitation(room, invitation.peer);
            if (
              !disposed &&
              useRuntimeStore.getState().runtime === runtime &&
              invitations.get(room) === invitation
            )
              invitations.delete(room);
          } catch {
            // Retain the invitation across temporary BLE/storage failures.
          }
        }
      } finally {
        flushing = false;
      }
    };
    const retryTimer = setInterval(() => {
      void flushInvitations();
    }, 5000);
    const unsubscribe = chatSocket.onType('signal', (signal) => {
      if (
        signal.signal_type !== SECRET_EPOCH_STARTED_SIGNAL ||
        signal.room_id ||
        signal.room ||
        signal.conversation_id
      )
        return;
      const peer = signal.peer_user_id ?? signal.sender;
      const room = signal.local_message_id;
      if (
        typeof peer !== 'string' ||
        !peer ||
        peer === username ||
        typeof room !== 'string' ||
        !isEpochRoomId(room)
      )
        return;
      void useSecretPeerConversationsStore
        .getState()
        .hydrate()
        .then(() => {
          if (disposed || useAuthStore.getState().token !== token) return;
          if (invitations.has(room) || invitations.size < 256) {
            // Resolve deletion tombstones with the connected module before adding a room.
            invitations.set(room, { peer, token });
            void flushInvitations();
          }
        });
    });
    return () => {
      disposed = true;
      clearInterval(retryTimer);
      invitations.clear();
      unsubscribe();
    };
  }, [username, token, status]);
  useEffect(() => {
    if (
      !username ||
      !token ||
      status !== 'authenticated' ||
      !database ||
      !identity ||
      !moduleReady ||
      !foreground
    )
      return;
    let disposed = false;
    let runtime: EpochChatRuntime | null = null;
    const isReady = () => {
      const auth = useAuthStore.getState();
      const module = useSecretModuleStore.getState();
      return (
        !disposed &&
        AppState.currentState === 'active' &&
        auth.token === token &&
        auth.username === username &&
        auth.status === 'authenticated' &&
        useSecretVaultStore.getState().epochDatabase === database &&
        module.client === moduleClient &&
        module.phase === 'ready' &&
        !module.enrollmentFlowActive
      );
    };
    const boundApi = createApiClient({ baseUrl: serverBaseUrl, getToken: () => token });
    useRuntimeStore.setState({ error: null });
    void useSecretPeerConversationsStore
      .getState()
      .hydrate()
      .then(async () => {
        if (!isReady()) return;
        await database.transaction(async (tx) => {
          const owner = await tx.get('epoch-database-owner');
          if (owner !== null && owner !== username)
            throw new Error('epoch_database_account_mismatch');
          if (owner === null) await tx.set('epoch-database-owner', username);
          if (!isReady()) throw new Error('epoch_session_changed');
        });
        if (!isReady()) return;
        runtime = createEpochChatRuntime({
          userId: username,
          token,
          database,
          identityProvider: identity,
          isReady,
          api: createEpochChatApi(token, isReady, boundApi),
          identityLookup: async (peer) => {
            if (!isReady()) throw new Error('epoch_session_changed');
            const response = await boundApi.request(`/identity/${encodeURIComponent(peer)}`, {
              schema: z.object({ identity_pub_base64: z.string() }),
              skipUnauthorizedHandler: true,
            });
            if (!isReady()) throw new Error('epoch_session_changed');
            const bytes = fromBase64(response.identity_pub_base64);
            if (bytes.length !== 32 || toBase64(bytes) !== response.identity_pub_base64)
              throw new Error('epoch_invalid_peer_identity');
            return bytes;
          },
          peerFor: (room) => useSecretPeerConversationsStore.getState().records[room]?.peer ?? null,
          noteIncoming: (room, peer) =>
            useSecretPeerConversationsStore
              .getState()
              .noteStarted({ roomId: room, peer, createdBy: peer }),
          removeRecord: (room) => useSecretPeerConversationsStore.getState().removeDurably(room),
        });
        useRuntimeStore.setState({ runtime, error: null });
      })
      .catch((error: unknown) => {
        if (isReady()) {
          console.warn(
            '[epoch-chat] bootstrap failed',
            error instanceof Error ? error.message : 'epoch_start_failed',
          );
          useRuntimeStore.setState({
            error: error instanceof Error ? error.message : 'epoch_start_failed',
          });
        }
      });
    return () => {
      disposed = true;
      if (useRuntimeStore.getState().runtime === runtime)
        useRuntimeStore.setState({ runtime: null });
      void runtime?.close().catch(() => undefined);
    };
  }, [username, token, status, database, identity, moduleReady, moduleClient, foreground]);
}
export function useEpochConversation(roomId: string, peerUserId: string) {
  const runtime = useRuntimeStore((state) => state.runtime);
  const bootstrapError = useRuntimeStore((state) => state.error);
  const snapshot = useSyncExternalStore(
    runtime?.subscribe ?? subscribeNothing,
    runtime?.getSnapshot ?? emptySnapshot,
    emptySnapshot,
  );
  useEffect(() => {
    if (!runtime) return;
    void runtime.enter(roomId, peerUserId);
    return () => runtime.leave();
  }, [runtime, roomId, peerUserId]);
  const actions = useMemo(() => {
    const requireRuntime = () => {
      if (!runtime) throw new Error('epoch_module_not_ready');
      return runtime;
    };
    return {
      setup: (password: string, confirmation: string) =>
        requireRuntime().setup(password, confirmation),
      unlock: (password: string) => requireRuntime().unlock(password),
      send: (text: string, messageId?: Uint8Array) => requireRuntime().send(text, messageId),
      retry: () => requireRuntime().retry(),
      removeRoom: () => requireRuntime().removeRoom(),
      lock: () => runtime?.lock(),
    };
  }, [runtime]);
  return {
    ...(snapshot.roomId === roomId && snapshot.peerId === peerUserId
      ? snapshot
      : EMPTY_EPOCH_CONVERSATION),
    ...(bootstrapError ? { phase: 'error' as const, error: bootstrapError } : {}),
    ...actions,
  };
}
