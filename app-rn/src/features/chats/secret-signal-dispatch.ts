import type { WsSignalEvent } from '@/api/ws/events';

import { peerActivityUpdate, type PeerActivity } from './peer-presence';
import { isMessageDeleteSignal, isRoomTeardownSignal } from './secret-room-model';
import { signalConversationId } from './signal-axis';

/**
 * Pure router for a secret-room WS `signal` frame. Lifts the 4-way branch +
 * target/room guards out of `secret-chat-thread`'s `onType('signal')` so the
 * classification is render-free and unit-testable — the seam R-4/R-3 could not
 * reach via jest-mount. The component injects the effectful handlers; this makes
 * ZERO state changes itself (mirrors executeDestructiveAction #97 / performLogout #79).
 */
export interface SecretSignalHandlers {
  /** A `room_blast` targeting THIS room → tear the open thread down. */
  onRoomBlast: () => void;
  /** A peer (or my other device) deleted ONE message in THIS room. */
  onMessageDelete: (messageId: string) => void;
  /** A context-gate signal (module / room presence) → key-state via applyContextSignal. */
  onContextSignal: (signal: WsSignalEvent) => void;
  /** A peer presence change for the header dot.
   *
   * `sender` 는 신호를 보낸 상대의 username 이다. 방 진입 경로에 따라 route 의
   * `peer` 파라미터가 비어 있을 수 있는데(게이트가 `peer ?? ''` 로 넘긴다), 동시
   * 접속 게이트는 "누구의 키를 잠글지" 를 알아야 하므로 신호에 실린 발신자를
   * 권위 있는 출처로 함께 넘긴다. */
  onPresence: (activity: PeerActivity, sender: string) => void;
}

/** 방 축 · peer 축 공통 해석 (`signal-axis`). 비밀 1:1 은 peer 축이라 방 필드가 없다. */
function roomTarget(signal: WsSignalEvent): string | null {
  return signalConversationId(signal);
}

/**
 * Route the frame:
 *  - room_blast for THIS room → onRoomBlast (a blast for another room is ignored).
 *  - delete for THIS room carrying a message id → onMessageDelete.
 *  - otherwise → onContextSignal (always) + onPresence (when peerActivityUpdate yields one).
 */
export function dispatchSecretSignal(
  signal: WsSignalEvent,
  roomId: string,
  currentUser: string,
  handlers: SecretSignalHandlers,
): void {
  if (isRoomTeardownSignal(signal.signal_type)) {
    if (roomTarget(signal) === roomId) handlers.onRoomBlast();
    return;
  }
  if (isMessageDeleteSignal(signal.signal_type)) {
    const messageId = signal.local_message_id;
    if (roomTarget(signal) === roomId && messageId) handlers.onMessageDelete(messageId);
    return;
  }
  handlers.onContextSignal(signal);
  const activity = peerActivityUpdate(signal, roomId, currentUser);
  // peerActivityUpdate 가 non-null 을 주었다는 것은 sender 가 있고 내가 아니라는
  // 뜻이다 (그 안에서 이미 걸러진다) — 그래서 여기서 sender 를 그대로 쓸 수 있다.
  if (activity) handlers.onPresence(activity, signal.sender ?? '');
}

/** Per-frame removal effects (persisted store + live state + cached pending list). */
export interface SecretFrameRemoval {
  fromStore: () => void;
  fromLiveInbound: () => void;
  fromPersistedCache: () => void;
}

/** Drop one secret frame everywhere it lives, in a fixed order (store → live → cache). */
export function removeSecretFrame(removal: SecretFrameRemoval): void {
  removal.fromStore();
  removal.fromLiveInbound();
  removal.fromPersistedCache();
}
