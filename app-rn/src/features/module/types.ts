/**
 * Security-module session abstraction, ported from the legacy
 * `module/repo/ModuleSessionRepository.kt` (+ Software/Ble implementations).
 *
 * This is the pure-TS interface plus shared state types. The real BLE/native
 * implementation (GATT, scanning, mutual auth, on-chip unwrap) needs a dev
 * build and lands in a separate ticket; `FakeModuleSession` provides an
 * in-memory implementation so Phase-5 screens can build against this contract.
 *
 * `enum` is banned by the conventions, so the state spaces are `as const` maps.
 * String values are UI-internal (never serialized to the wire).
 */

/** Module connection lifecycle (legacy `ModuleUiStatus`). */
export const MODULE_STATUS = {
  off: 'off',
  discovering: 'discovering',
  connecting: 'connecting',
  connected: 'connected',
  authenticating: 'authenticating',
  awaitingEnrollment: 'awaiting_enrollment',
  ready: 'ready',
  error: 'error',
} as const;
export type ModuleStatus = (typeof MODULE_STATUS)[keyof typeof MODULE_STATUS];

/** Per-conversation secret-room gate stage (legacy `GateStage`). */
export const GATE_STAGE = {
  moduleOff: 'module_off',
  connecting: 'connecting',
  authenticating: 'authenticating',
  ready: 'ready',
  failed: 'failed',
} as const;
export type GateStage = (typeof GATE_STAGE)[keyof typeof GATE_STAGE];

export interface ModuleSession {
  /** Magnet attach: discovering → connecting → authenticating → ready. */
  connect(): Promise<void>;
  /** Magnet detach / module_off: zeroize all room keys and go OFF (S15). */
  disconnect(): void;

  /**
   * Enter a secret room. Performs ROOM_OPEN twice — self (K_A, required) then
   * peer (K_B, optional → self-only fallback if the peer is blocked/absent).
   * Unwraps each `wrapped_room_key_for_me` via SecretRoomKeyCrypto.
   */
  unlockConversation(conversationId: string): Promise<void>;
  /** Lock one room: zeroize its keys, gate → CONNECTING. */
  lockConversation(conversationId: string): void;
  /** Lock every room (background/screen-off relock): zeroize all keys. */
  lockAllRooms(): void;
  /** True once at least this user's own sender key (K_A) is in memory. */
  isConversationUnlocked(conversationId: string): boolean;

  /** Per-sender room key (K_A/K_B) for message decryption. */
  getSenderRoomKey(conversationId: string, sender: string): Uint8Array | null;
  /** Peer module_off: zeroize that sender's key only (keep own). */
  lockSenderRoomKey(conversationId: string, sender: string): void;
  /** Peer heartbeat recovery: re-unwrap and restore that sender's key. */
  refillSenderRoomKey(conversationId: string, sender: string): void;

  /** Full teardown (equivalent to disconnect). */
  resetSession(): void;
}
