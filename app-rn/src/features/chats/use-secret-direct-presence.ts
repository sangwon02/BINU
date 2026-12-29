import { useEffect } from 'react';
import { AppState } from 'react-native';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { postSignalRequestSchema, type PostSignalRequest } from '@/api/schemas/message-actions';
import type { WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';

import { isSecretDirectRoomId } from './secret-direct-room-id';
import { secretDirectRoomScope, signalConversationId } from './signal-axis';

/**
 * 비밀 1:1 헤더 점 — "나 이 방에 있다 / 나갔다" 를 상대에게 **peer 축**으로도 알린다 (2026-10-24 QA).
 *
 * ## 왜
 *
 * 채팅 소켓의 `room_active` / `room_inactive`(`use-room-presence`)는 서버가 **방 멤버**에게
 * 돌린다(`_push_signal_to_room_peers` · RoomMember). 그런데 비밀 1:1(`sd_…`)은 P2-CD 이후
 * 서버에 방이 없다 — 받을 사람이 없어 신호가 아무에게도 안 갔다. 그래서 두 사람이 한 방에
 * 1분 넘게 있어도 헤더 점은 늘 회색("다른 곳에 있음")이었다(모듈이 붙어 있으면
 * `mergePeerActivity` 가 회색으로 올린다).
 *
 * 다른 1:1 신호(읽음 · 삭제 · 나감 알림)는 이미 peer 축(`POST /signals` · `peer_user_id`, 방 id 는
 * payload 안)으로 옮겨 갔는데 이것만 남아 있었다. 같은 신호를 같은 축으로 한 번 더 보낸다 —
 * 받는 쪽은 기존 `usePeerPresence` 가 그대로 읽는다(옛 앱도 같은 판정이라 점이 켜진다).
 *
 * 채팅 소켓 신호는 그대로 둔다. 서버의 동시 접속 게이트(`active_rooms`)가 그걸로 채워진다.
 *
 * ## 늦게 들어온 쪽
 *
 * 신호는 그 순간 접속해 있는 상대에게만 간다(서버 저장 없음). 먼저 와 있던 사람은 나중에 온
 * 사람의 "들어왔다" 를 받지만, 나중에 온 사람은 먼저 와 있던 사람을 모른다. 그래서 상대의
 * "들어왔다" 를 받으면 내가 방에 있을 때 **한 번** 답한다(`presence_reply`). 답에는 다시 답하지
 * 않는다 — 주고받기가 끝없이 돌지 않는다. 옛 앱은 답하지 않을 뿐 받는 것은 그대로다.
 */

/** 답장 표시 — 서버가 payload 를 WS 프레임 최상위로 펴 준다(`_queue_signal_for_peer`). */
export const PRESENCE_REPLY_KEY = 'presence_reply';

export type RoomPresenceKind = 'room_active' | 'room_inactive';

/** `POST /signals` 본문 — peer 축 · 방 id 는 payload 안(최상위에 두면 방 축으로 가 버린다). */
export function secretDirectPresenceBody(
  kind: RoomPresenceKind,
  roomId: string,
  peerUserId: string,
  reply = false,
): PostSignalRequest {
  return postSignalRequestSchema.parse({
    type: kind,
    local_message_id: roomId,
    peer_user_id: peerUserId,
    payload: { ...secretDirectRoomScope(roomId), ...(reply && { [PRESENCE_REPLY_KEY]: true }) },
  });
}

/** 상대가 **이 방에** 막 들어왔다는 신호인가(답장은 빼고) — 그러면 나도 있다고 답한다. */
export function shouldAnswerPresence(
  signal: WsSignalEvent,
  roomId: string,
  peerUserId: string,
  currentUser: string,
): boolean {
  if (signal.signal_type !== 'room_active') return false;
  const sender = signal.sender?.toLowerCase();
  if (!sender || sender === currentUser.toLowerCase()) return false;
  if (sender !== peerUserId.toLowerCase()) return false;
  if (signalConversationId(signal) !== roomId) return false;
  return (signal as Record<string, unknown>)[PRESENCE_REPLY_KEY] !== true;
}

function post(kind: RoomPresenceKind, roomId: string, peerUserId: string, reply = false): void {
  void apiClient
    .request(endpoints.signals, {
      method: 'POST',
      body: secretDirectPresenceBody(kind, roomId, peerUserId, reply),
    })
    .catch(() => {
      // 조용히 삼킨다 — 점 하나 때문에 화면이 흔들리면 안 된다(상대 오프라인이면 서버가 버린다).
    });
}

/**
 * 비밀 1:1 스레드가 부른다. 들어올 때 · 포그라운드로 돌아올 때 · 소켓이 다시 열릴 때 "있다",
 * 나갈 때 · 백그라운드로 갈 때 "없다". 상대의 "들어왔다" 에는 한 번 답한다.
 */
export function useSecretDirectPresence({
  roomId,
  peerUserId,
  currentUser,
}: {
  roomId: string;
  peerUserId: string;
  currentUser: string;
}): void {
  useEffect(() => {
    // `sd_` 방에서만 — 옛 peer 축 id 방(상대 username)은 payload 에 방 id 가 안 실려, 받는 쪽이
    // 이걸 일반 1:1(같은 username) 신호로 읽고 그 화면 점을 켠다. 옛 방은 예전처럼 안 보낸다.
    if (!roomId || !peerUserId || !currentUser || !isSecretDirectRoomId(roomId)) return undefined;
    let here = true;
    const enter = () => {
      here = true;
      post('room_active', roomId, peerUserId);
    };
    const leave = () => {
      here = false;
      post('room_inactive', roomId, peerUserId);
    };

    enter();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') enter();
      else leave();
    });
    // 소켓이 끊긴 사이 상대가 들어왔을 수 있다 — 다시 알리면 상대가 답한다.
    const offOpen = chatSocket.onType('ws_open', () => {
      if (here) post('room_active', roomId, peerUserId);
    });
    const offSignal = chatSocket.onType('signal', (event) => {
      if (here && shouldAnswerPresence(event as WsSignalEvent, roomId, peerUserId, currentUser)) {
        post('room_active', roomId, peerUserId, true);
      }
    });

    return () => {
      sub.remove();
      offOpen();
      offSignal();
      leave();
    };
  }, [roomId, peerUserId, currentUser]);
}
