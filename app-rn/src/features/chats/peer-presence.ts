import type { WsSignalEvent } from '@/api/ws/events';
import { palette } from '@/theme/colors';

import { signalConversationId } from './signal-axis';

/**
 * Peer-presence (legacy `PeerActivity`) shown as a small dot on the chat header.
 * Derived from the v3 context-gate WS signals the secret thread already receives:
 *  - room_active     → ACTIVE_HERE  (peer in THIS room, heartbeat alive)  → lime
 *  - room_inactive   → ACTIVE_OTHER (peer attached but viewing elsewhere)  → away gray
 *  - module_heartbeat→ ACTIVE_OTHER (peer alive; room unknown)
 *  - module_off      → INACTIVE     (peer magnet detached / timeout)       → no dot
 * Pure + unit-tested (RNTL #16).
 */
export const PEER_ACTIVITY = {
  activeHere: 'ACTIVE_HERE',
  activeOther: 'ACTIVE_OTHER',
  inactive: 'INACTIVE',
  unknown: 'UNKNOWN',
} as const;
export type PeerActivity = (typeof PEER_ACTIVITY)[keyof typeof PEER_ACTIVITY];

/**
 * Dot color for the activity, or null when no dot is shown (legacy: inactive/unknown).
 * `hereColor` — 방에 있음(온라인) 색. 채팅방은 설정의 마스티콘 색을 넘긴다(2026-10-02).
 */
export function peerActivityDotColor(
  activity: PeerActivity,
  hereColor: string = palette.binuLime,
): string | null {
  if (activity === PEER_ACTIVITY.activeHere) return hereColor;
  if (activity === PEER_ACTIVITY.activeOther) return palette.binuChatStatusAway;
  return null;
}

/**
 * Map a PEER's context-gate signal to a presence activity, or null when the signal
 * doesn't change presence (own signals must be filtered by the caller — never let
 * our own module_off mark the peer inactive).
 */
export function peerActivityFromSignal(signalType: string | null | undefined): PeerActivity | null {
  switch (signalType) {
    case 'room_active':
      return PEER_ACTIVITY.activeHere;
    case 'room_inactive':
      return PEER_ACTIVITY.activeOther;
    case 'module_heartbeat':
      return PEER_ACTIVITY.activeOther;
    case 'module_off':
      return PEER_ACTIVITY.inactive;
    default:
      return null;
  }
}

/**
 * 상대의 **모듈 부착 여부** 를 방 presence 위에 겹친다 (Option B 전용).
 *
 * WHY · 라이브 Option B 스택에서는 `module_heartbeat` / `module_off` 를 아무도 보내지
 * 않는다 (software-module-session 이 WS heartbeat 를 걷어냈고 BleModuleSession 은
 * 생성 자체가 막혀 있다). 대신 같은 사실이 `/kauthor/relay` 소켓의
 * `restore_kauthor` / `revoke_kauthor` 로 도착한다 — 그 판정을 여기서 합친다.
 * `moduleState` 문자열 리터럴을 받는 이유는 features/chats 가 option-b 타입을
 * import 하지 않게 하기 위함 (`PeerModuleState` 와 값이 동일).
 *
 * 규칙:
 *   - `detached` → INACTIVE. fail-closed — 모듈이 떨어진 상대는 방에 있든 없든 비밀방
 *     에서 아무것도 못 한다. 점을 켜 두면 "읽을 수 있는데 안 읽는 중" 으로 오해된다.
 *   - `attached` → 최소 ACTIVE_OTHER. 방 신호가 더 구체적이면(ACTIVE_HERE) 그쪽이 이긴다.
 *   - `unknown` → 방 신호 그대로 (기존 동작 유지).
 */
export function mergePeerActivity(
  roomActivity: PeerActivity,
  moduleState: 'attached' | 'detached' | 'unknown',
): PeerActivity {
  if (moduleState === 'detached') return PEER_ACTIVITY.inactive;
  if (moduleState !== 'attached') return roomActivity;
  if (roomActivity === PEER_ACTIVITY.activeHere) return PEER_ACTIVITY.activeHere;
  return PEER_ACTIVITY.activeOther;
}

/** Minimal shape of a WS `signal` frame this needs (WsSignalEvent satisfies it). */
export interface PresenceSignal {
  signal_type?: string | null;
  sender?: string | null;
  conversation_id?: string | null;
  room_id?: string | null;
  room?: string | null;
}

const ROOM_SCOPED = new Set(['room_active', 'room_inactive']);

/**
 * Resolve a presence update for THIS room from a peer's signal, or null for no
 * change. Room-scoping guard (R-3 #102): `room_active`/`room_inactive` carry a
 * room id and must target THIS room — a peer's activity in a DIFFERENT room must
 * not light this room's dot. `module_*` are the peer's device state across all
 * rooms, so they stay GLOBAL (no room filter). Our own / sender-less signals are
 * never applied (never let our own module_off mark the peer away).
 */
export function peerActivityUpdate(
  signal: PresenceSignal,
  roomId: string,
  currentUser: string,
): PeerActivity | null {
  if (!signal.sender || signal.sender.toLowerCase() === currentUser.toLowerCase()) return null;
  const activity = peerActivityFromSignal(signal.signal_type);
  if (activity === null) return null;
  if (signal.signal_type && ROOM_SCOPED.has(signal.signal_type)) {
    // 1:1 은 peer 축이라 방 필드가 없다 — 방 필드만 보면 헤더 접속 점이 1:1 에서
    // 영영 갱신되지 않는다.
    const target = signalConversationId(signal as WsSignalEvent);
    if (target !== roomId) return null;
  }
  return activity;
}
