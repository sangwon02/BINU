/**
 * 앱 전역 읽음 커서 처리 — **열려 있지 않은 방**으로 온 `read_cursor` 를 받는다. 서버 재생
 * 프레임(`cursorReplayed`)은 열린 방 것까지 여기서 기록한다 (2026-10-27).
 *
 * ## 왜
 *
 * 읽음 커서는 방 화면(`use-read-receipts`) 안에서만 받았다. 채팅 목록이나 다른 화면에 있을 때
 * 온 커서는 버려졌고, 1:1 커서는 서버 큐가 없는 라이브 릴레이라 다시 오지도 않았다(지금은 새
 * 서버가 마지막 값 하나만 메모리에서 재생한다 — 아래 "서버 재생"). 그래서
 * 상대가 읽어도 내 화면의 "1" 이 그 방을 다시 열 때까지 남았다. 방에 들어가며 보내는 `req`
 * 도 상대가 **그 순간 같은 방을 열어 둔 경우에만** 답을 받았다.
 *
 * 여기서는 `(app)/_layout` 에 한 번 마운트되어:
 *   1. 열려 있지 않은 방의 커서를 기록한다(`noteRead` · 단조 증가) — 방을 열면 바로 맞는 숫자.
 *   2. 1:1 의 `req` 에는 저장된 내 커서로 한 번 답한다(방마다 10초에 한 번까지).
 *   3. 상대가 꺼져 있어 전달 못 한 1:1 커서를, 상대가 접속하면(`presence_change` · online)
 *      한 번 다시 보낸다(`read-cursor-undelivered`).
 *   4. 서버가 다시 준 1:1 커서는 열린 방 것까지 기록한다(아래 "서버 재생").
 *
 * 라이브 프레임의 열린 방은 건드리지 않는다 — 방 화면이 받고 답한다(`markReadCursorRoomOpen`).
 *
 * ## 서버 재생
 *
 * 새 서버는 내가 꺼져 있을 때 온 1:1 커서의 마지막 값을 기억했다가 /ws 에 붙으면 라이브와 같은
 * 모양으로, `req` 없이 재생 표시(`cursorReplayed`)를 달아 다시 준다(2026-10-27 · server
 * `replay_peer_read_cursors`). 이 빌드가 `/ws` 에 붙을 때 달고 가는 표시(`socket-client`
 * `read_cursor_replay=1`)가 있을 때만이다.
 *
 * 재생은 **열린 방 것까지 여기서만** 기록한다. 방 화면은 재생을 받지 않는다 — 열린 비밀 1:1 방
 * 화면은 방을 지목하지 않은 커서도 받는데(옛 발신 빌드 호환), 일반 1:1 커서의 재생도 방을 지목하지
 * 않아서 비밀 방을 연 채 재접속할 때마다 상대가 일반 방에서 읽은 시각이 비밀 메시지의 "1" 을
 * 지웠다. 여기서는 엄격하게만 판정한다(`resolveReplayedReadCursor`): 비밀 방을 지목했으면 그
 * 방에만, 지목하지 않았으면 일반 1:1 방에만 — 비밀 방으로는 보내지 않는다. 열린 방 화면도 같은
 * 저장소(`useReadReceiptStore`)를 읽으므로 바로 다시 그린다. `req` 에는 답하지 않는다(재생에는
 * 없다 · 지난 요청이다). 재접속마다 다시 와도 커서는 큰 값으로만 오른다.
 *
 * ## 방 판정
 *
 * 방 화면의 판정을 따르되, 방 화면의 **교차 누수**는 따라 하지 않는다: 일반 1:1 방 화면은 상대만
 * 맞으면 받아서, 같은 상대의 비밀 1:1 방에서 읽은 커서가 일반 방 숫자를 내렸다(옛 빌드 — 이
 * 빌드의 방 화면은 비밀 방을 지목한 커서를 거른다). 열린 비밀 1:1 방 화면은 방을 지목하지 않은
 * 라이브 커서를 여전히 받는다(방 필드를 안 싣는 옛 발신 빌드 호환 · 재생은 받지 않는다).
 *
 *   - 비밀 1:1 방(`sd_…`)을 지목한 프레임(방 필드 또는 `local_message_id`) → 그 비밀 방에만.
 *     그 방이 나와 보낸 사람 사이의 두 방(`secretDirectRoomIdsFor`) 중 하나일 때만 — 방 id 는
 *     두 사람 이름에서 누구나 계산할 수 있다.
 *   - 방을 지목하지 않은 1:1(peer 축) 프레임 → 일반 1:1 방(= 보낸 사람).
 *   - 그룹(방 축) 프레임 → 서버가 실어 준 방 id. 그룹의 `req` 에는 여기서 답하지 않는다 —
 *     방 축 커서는 서버 큐가 재접속 때 다시 준다.
 *
 * ## 시계
 *
 * 프레임의 시각과 이 기기 시계를 비교하지 않는다 — 서버와 기기 시계가 어긋나면 멀쩡한 요청을
 * 버리게 된다. 10초 제한은 이 기기 안에서 잰 간격이고, 기기 시계가 뒤로 가면 제한이 끝난 것으로
 * 본다.
 */

import { useEffect } from 'react';

import {
  postSignalRequest,
  type PostSignalResponse,
  type PostSignalVars,
} from '@/api/hooks/useMessages';
import type { WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';
import { onlinePeerFromPresence } from '@/features/module/option-b/offline-peer-secret-lock';
import { useAuthStore } from '@/store/auth-store';

import { readReceiptStorageGeneration, useReadReceiptStore } from './read-receipt-store';
import {
  cursorReplayed,
  cursorRequested,
  cursorTargetRoom,
  isReadCursorRoomOpen,
  READ_CURSOR_SIGNAL,
  type ReadCursorTarget,
  readCursorSignalVars,
} from './read-cursor-signal';
import {
  clearUndeliveredReadCursors,
  noteReadCursorDelivery,
  takeUndeliveredReadCursors,
} from './read-cursor-undelivered';
import { isEpochRoomId } from './epoch/epoch-room-id';
import { isSecretDirectRoomId, secretDirectRoomIdsFor } from './secret-direct-room-id';
import { useSecretPeerConversationsStore } from './secret-peer-conversations-store';
import { roomReadReceiptEnabled } from './use-room-policy';

/** 같은 방의 `req` 에는 이 간격에 한 번만 답한다 — 상대가 방을 들락날락해도 신호가 몰리지 않게. */
export const READ_CURSOR_ANSWER_THROTTLE_MS = 10_000;

export const READ_CURSOR_ROOM_KIND = {
  /** 일반 1:1 — 방 id = 상대 username. */
  direct: 'direct',
  /** 비밀 1:1 — 방 id = `sd_…`. */
  secretDirect: 'secret-direct',
  /** 그룹 — 방 id = 서버 방 id. */
  group: 'group',
} as const;
export type ReadCursorRoomKind = (typeof READ_CURSOR_ROOM_KIND)[keyof typeof READ_CURSOR_ROOM_KIND];

export interface ResolvedReadCursor {
  roomId: string;
  kind: ReadCursorRoomKind;
  sender: string;
  upTo: number;
  /** 보낸 사람이 "네 커서도 알려 줘" 를 달았나. */
  req: boolean;
}

/** 프레임의 방 필드 — 없으면 null. */
function frameRoom(sig: WsSignalEvent): string | null {
  const rawRoom = sig.conversation_id ?? sig.room_id ?? sig.room ?? null;
  return typeof rawRoom === 'string' && rawRoom !== '' ? rawRoom : null;
}

/** 1:1(peer 축) 릴레이 프레임인가 — 서버 `_queue_signal_for_peer` 가 보낸 사람을 싣는다. */
function hasPeerAxis(sig: WsSignalEvent): boolean {
  return typeof sig.peer_user_id === 'string' && sig.peer_user_id !== '';
}

/** 이 `signal` 프레임이 어느 방의 누구 커서인가 — 아니거나 받을 수 없으면 null (파일 상단 "방 판정"). */
export function resolveAppReadCursor(sig: WsSignalEvent, me: string): ResolvedReadCursor | null {
  if (sig.signal_type !== READ_CURSOR_SIGNAL) return null;
  const sender = sig.sender;
  if (typeof sender !== 'string' || sender === '') return null;
  if (me === '' || sender.toLowerCase() === me.toLowerCase()) return null;
  const upTo = Number((sig as { up_to_ts?: unknown }).up_to_ts);
  if (!Number.isFinite(upTo) || upTo <= 0) return null;

  const room = frameRoom(sig);
  const peerAxis = hasPeerAxis(sig);
  const req = cursorRequested(sig);

  const named = cursorTargetRoom(room, sig.local_message_id);
  if (named !== null && isEpochRoomId(named)) {
    if (useSecretPeerConversationsStore.getState().records[named]?.peer !== sender) return null;
    return { roomId: named, kind: READ_CURSOR_ROOM_KIND.secretDirect, sender, upTo, req };
  }
  if (named !== null && isSecretDirectRoomId(named)) {
    if (!secretDirectRoomIdsFor(me, sender).includes(named)) return null;
    return { roomId: named, kind: READ_CURSOR_ROOM_KIND.secretDirect, sender, upTo, req };
  }
  // 방을 지목하지 않은 1:1 — peer 축 프레임이거나, peer_user_id 를 안 싣던 옛 서버의 프레임.
  if (peerAxis || room === null) {
    return { roomId: sender, kind: READ_CURSOR_ROOM_KIND.direct, sender, upTo, req };
  }
  return { roomId: room, kind: READ_CURSOR_ROOM_KIND.group, sender, upTo, req };
}

/**
 * 서버가 다시 준 프레임(`cursorReplayed`)의 방 — 엄격한 판정만 (파일 상단 "서버 재생").
 *
 * 재생은 1:1(peer 축)뿐이다(server `peer_read_cursor_frame`). 비밀 1:1 방을 지목했으면 그 방이
 * 나와 보낸 사람 사이의 두 방 중 하나일 때만 그 방, 방을 지목하지 않았으면 일반 1:1 방(= 보낸
 * 사람) — 비밀 방으로는 보내지 않는다. 그 밖(방 축 · 비밀 방이 아닌 방을 지목한 프레임)은 서버가
 * 만들지 않는 모양이라 버린다. `req` 는 늘 false 다 — 재생에는 답하지 않는다.
 */
export function resolveReplayedReadCursor(
  sig: WsSignalEvent,
  me: string,
): ResolvedReadCursor | null {
  if (!hasPeerAxis(sig)) return null;
  const cursor = resolveAppReadCursor(sig, me);
  if (cursor === null) return null;
  if (cursor.kind === READ_CURSOR_ROOM_KIND.secretDirect) return { ...cursor, req: false };
  if (cursor.kind !== READ_CURSOR_ROOM_KIND.direct) return null;
  if (cursorTargetRoom(frameRoom(sig), sig.local_message_id) !== null) return null;
  return { ...cursor, req: false };
}

export interface AppReadCursorDeps {
  /** 내 username. */
  me: string;
  post: (vars: PostSignalVars) => Promise<PostSignalResponse | undefined>;
  /** 테스트용 시계 — 기본 `Date.now`. */
  now?: () => number;
}

export interface AppReadCursorHandler {
  onSignal(sig: WsSignalEvent): void;
  onPresence(event: unknown): void;
}

/**
 * 프레임 처리기를 만든다 — 훅은 소켓에 매달기만 한다. 만든 순간의 저장 세대를 기억해, 그 뒤
 * `clearAll`(계정 전환 정리)이 돌았으면 아무것도 하지 않는다. 로그아웃 정리 중에도 마찬가지다.
 */
export function createAppReadCursorHandler(deps: AppReadCursorDeps): AppReadCursorHandler {
  const { me, post } = deps;
  const now = deps.now ?? Date.now;
  const generation = readReceiptStorageGeneration();
  /** 방(소문자) → 마지막으로 `req` 에 답한 시각. */
  const lastAnswered = new Map<string, number>();

  const inactive = () =>
    useAuthStore.getState().signingOut || readReceiptStorageGeneration() !== generation;

  const send = (target: ReadCursorTarget & { signalTargetId: string }, upTo: number) => {
    void post(readCursorSignalVars(target, upTo, false))
      .then((response) => {
        if (readReceiptStorageGeneration() !== generation) return;
        noteReadCursorDelivery(
          { roomId: target.conversationId, peer: target.signalTargetId, upTo },
          response,
        );
      })
      .catch((err: unknown) => {
        console.warn(
          '[read-cursor] 방 밖 전송 실패 · room:',
          target.conversationId,
          (err as Error)?.message ?? err,
        );
      });
  };

  /** 저장된 내 커서 — 저장본을 읽기 전이면 모른다(0). */
  const myCursor = (roomId: string): number => {
    const state = useReadReceiptStore.getState();
    if (!state.hydrated) return 0;
    return state.cursors[roomId]?.[me.toLowerCase()] ?? 0;
  };

  const answer = (cursor: ResolvedReadCursor) => {
    if (!roomReadReceiptEnabled(cursor.roomId)) return;
    const mine = myCursor(cursor.roomId);
    if (mine <= 0) return;
    const key = cursor.roomId.toLowerCase();
    const at = now();
    const last = lastAnswered.get(key);
    // 시계가 뒤로 갔으면(수동 변경 · NTP 보정) 간격이 음수다 — 지난 것으로 본다. 아니면 되돌린
    // 시간만큼 그 방의 req 에 답하지 않는다.
    if (last !== undefined && at >= last && at - last < READ_CURSOR_ANSWER_THROTTLE_MS) return;
    lastAnswered.set(key, at);
    send(
      { conversationId: cursor.roomId, signalAxis: 'peer', signalTargetId: cursor.sender },
      mine,
    );
  };

  return {
    onSignal(sig) {
      if (inactive()) return;
      if (cursorReplayed(sig)) {
        // 서버 재생 — 방 화면은 받지 않으니 열린 방도 여기서 기록한다. 답하지 않는다(파일 상단
        // "서버 재생"). 열린 방 화면은 저장소를 구독하므로 이 기록으로 다시 그린다.
        const replayed = resolveReplayedReadCursor(sig, me);
        if (replayed === null) return;
        useReadReceiptStore.getState().noteRead(replayed.roomId, replayed.sender, replayed.upTo);
        return;
      }
      const cursor = resolveAppReadCursor(sig, me);
      if (cursor === null) return;
      // 열린 방은 방 화면이 받고 답한다 — 여기서 또 하면 `req` 에 두 번 답한다.
      if (isReadCursorRoomOpen(cursor.roomId)) return;
      useReadReceiptStore.getState().noteRead(cursor.roomId, cursor.sender, cursor.upTo);
      if (!cursor.req || cursor.kind === READ_CURSOR_ROOM_KIND.group) return;
      answer(cursor);
    },
    onPresence(event) {
      if (inactive()) return;
      const peer = onlinePeerFromPresence(event, me);
      if (peer === null) return;
      for (const entry of takeUndeliveredReadCursors(peer)) {
        if (!roomReadReceiptEnabled(entry.roomId)) continue;
        // 그 사이 더 읽었으면 그 값까지 — 커서는 큰 값이 앞의 것을 대신한다.
        const upTo = Math.max(entry.upTo, myCursor(entry.roomId));
        send(
          { conversationId: entry.roomId, signalAxis: 'peer', signalTargetId: entry.peer },
          upTo,
        );
      }
    },
  };
}

/** `(app)/_layout` 에 한 번. 로그아웃(이름이 비면) · 계정이 바뀌면 처리기를 새로 만든다. */
export function useAppReadCursorHandler(username: string): void {
  useEffect(() => {
    if (username === '') return undefined;
    const handler = createAppReadCursorHandler({ me: username, post: postSignalRequest });
    const offSignal = chatSocket.onType('signal', (event) =>
      handler.onSignal(event as WsSignalEvent),
    );
    // 친구 접속 알림 구독은 `useOfflinePeerSecretLock` 이 소켓이 열릴 때마다 보낸다.
    const offPresence = chatSocket.onType('presence_change', (event) => handler.onPresence(event));
    return () => {
      offSignal();
      offPresence();
      // 이전 계정이 전달 못 한 커서를 다음 계정이 보내지 않게.
      clearUndeliveredReadCursors();
    };
  }, [username]);
}
