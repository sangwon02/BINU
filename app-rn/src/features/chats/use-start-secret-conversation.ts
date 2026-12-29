import { useCallback, useRef, useState } from 'react';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { postSignalRequestSchema } from '@/api/schemas/message-actions';
import { useAuthStore } from '@/store/auth-store';

import {
  createEpochRoomId,
  isEpochRoomId,
  SECRET_EPOCH_STARTED_SIGNAL,
} from './epoch/epoch-room-id';
import { useSecretPeerConversationsStore } from './secret-peer-conversations-store';

/** Create or resume our new personal room. Password setup owns BLE key creation. */
export function useStartSecretConversation() {
  const username = useAuthStore((s) => s.username);
  const [isPending, setIsPending] = useState(false);
  const [isError, setIsError] = useState(false);

  /**
   * 상대별로 **진행 중인 개설 요청 하나**만 둔다 — 연타 방어.
   *
   * 서버 방 개설이 · 없어졌으므로 · 원 · 중복 방 · 문제는 사라지지만 · MINT · BLE
   * 왕복 · 도 · 최소화 · 위해 · 유지. `start(friendId)` · 를 · 같은 · tick 에 · 두
   * 번 · 누르면 · 두 번째 · 는 · 진행 중 · 약속 · 을 · 그대로 · 돌려받는다.
   */
  const inFlight = useRef(new Map<string, Promise<string | null>>());

  const start = useCallback(
    (friendId: string): Promise<string | null> => {
      const pending = inFlight.current.get(friendId);
      if (pending !== undefined) return pending;

      const started = runStart(friendId, username)
        .then((result) => {
          setIsError(false);
          return result;
        })
        .catch((err) => {
          setIsError(true);
          throw err;
        })
        .finally(() => {
          inFlight.current.delete(friendId);
          setIsPending(false);
        });
      inFlight.current.set(friendId, started);
      setIsPending(true);
      return started;
    },
    [username],
  );

  return { start, isPending, isError };
}

async function runStart(friendId: string, username: string): Promise<string | null> {
  if (friendId === '' || username === '' || friendId === username) return null;
  const session = useAuthStore.getState().token;
  await useSecretPeerConversationsStore.getState().hydrate();
  if (useAuthStore.getState().username !== username || useAuthStore.getState().token !== session) {
    throw new Error('epoch_account_changed');
  }
  const existing = Object.entries(useSecretPeerConversationsStore.getState().records).find(
    ([id, record]) =>
      isEpochRoomId(id) && record.createdBy === username && record.peer === friendId,
  );
  const roomId = existing?.[0] ?? createEpochRoomId();
  useSecretPeerConversationsStore.getState().noteStarted({
    roomId,
    peer: friendId,
    createdBy: username,
  });
  // Invitations are live only. A committed first message also announces the room.
  try {
    await apiClient.request(endpoints.signals, {
      method: 'POST',
      body: postSignalRequestSchema.parse({
        type: SECRET_EPOCH_STARTED_SIGNAL,
        local_message_id: roomId,
        peer_user_id: friendId,
      }),
    });
  } catch {
    // Preserve the locally created room so the user can enter and retry sending.
  }
  if (useAuthStore.getState().username !== username || useAuthStore.getState().token !== session) {
    throw new Error('epoch_account_changed');
  }
  return roomId;
}
