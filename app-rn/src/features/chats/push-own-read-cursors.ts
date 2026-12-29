/**
 * 이 휴대폰만 아는 내 읽은 곳을 서버에 올린다 (2026-12-11).
 *
 * 읽음 커서는 방이 열려 있는 동안만 보내고 재시도한다(`use-read-receipts`). 인터넷이 끊긴 채 읽고 방을 나가면
 * 서버는 끝내 모르고 내 PC 에 안 읽음이 남는다. 기기 소켓이 열릴 때 서버가 아는 값과 견줘 모자란 방만 올린다.
 */

import { ApiRequestError } from '@/api/client';
import { postSignalRequest } from '@/api/hooks/useMessages';
import { isGroupConversationId, isSecretGroupId } from '@/crypto/group/group-identity';

import { isEpochRoomId } from './epoch/epoch-room-id';
import { readCursorSignalVars } from './read-cursor-signal';
import { noteReadCursorDelivery } from './read-cursor-undelivered';
import { readReceiptStorageGeneration, useReadReceiptStore } from './read-receipt-store';
import { isSecretDirectRoomId } from './secret-direct-room-id';
import { roomReadReceiptEnabled } from './use-room-policy';

/** 이번 실행에서 이미 올려 본 값(계정/방 → 시각) — 서버가 안 받는 방을 접속마다 다시 올리지 않게. */
const tried = new Map<string, number>();

/** `known` = 서버가 아는 내 읽은 곳(방 id 소문자 → 메시지 시각). */
export async function pushOwnReadCursors(
  me: string,
  known: ReadonlyMap<string, number>,
): Promise<void> {
  await useReadReceiptStore.getState().hydrate();
  const generation = readReceiptStorageGeneration();
  for (const [roomId, readers] of Object.entries(useReadReceiptStore.getState().cursors)) {
    // 비밀방은 휴대폰끼리만 안다 — PC 로 가는 길에 올리지 않는다.
    if (isSecretDirectRoomId(roomId) || isEpochRoomId(roomId) || isSecretGroupId(roomId)) continue;
    if (!roomReadReceiptEnabled(roomId)) continue;
    const upTo = readers[me.toLowerCase()] ?? 0;
    const key = `${me}/${roomId}`;
    if (upTo <= Math.max(known.get(roomId.toLowerCase()) ?? 0, tried.get(key) ?? 0)) continue;
    const signalAxis = isGroupConversationId(roomId) ? 'room' : 'peer';
    try {
      const response = await postSignalRequest(
        readCursorSignalVars({ conversationId: roomId, signalAxis }, upTo, false),
      );
      if (readReceiptStorageGeneration() !== generation) return; // 그 사이 로그아웃했다
      if (signalAxis === 'peer') noteReadCursorDelivery({ roomId, peer: roomId, upTo }, response);
    } catch (err) {
      // 친구가 아닌 사이 · 나간 방은 건너뛰고, 연결 · 로그인 문제면 다음에 붙을 때 다시 한다.
      const status = err instanceof ApiRequestError ? err.status : 0;
      if (status !== 400 && status !== 403 && status !== 404) return;
    }
    tried.set(key, upTo);
  }
}
