/**
 * BINU3 security-module BLE constants, ported 1:1 from the Kotlin
 * `BleGattClient.kt` + `BleModuleSessionRepository.kt` (and cross-checked against
 * `firmware/`). These MUST match the firmware byte-for-byte — do not "tidy" them.
 *
 * The GATT service exposes one characteristic per handshake step; the opcode of
 * a message is implicit in WHICH characteristic it is written to / notified on,
 * except ROOM_OPEN/ENROLL responses which carry a leading opcode byte.
 */

/** Advertised + primary GATT service. */
export const SERVICE_UUID = '12345678-1234-1234-1234-1234567890ab';

/** Characteristic UUIDs (differ only in the last byte). */
export const CHAR_UUID = {
  /** Generic notify (unused in the current flow). */
  notify: '12345678-1234-1234-1234-1234567890ac',
  /** Public-key (cert) exchange — also the liveness read target. */
  authCert: '12345678-1234-1234-1234-1234567890ad',
  /** Challenge exchange. */
  authChallenge: '12345678-1234-1234-1234-1234567890ae',
  /** Signature exchange. */
  authSignature: '12345678-1234-1234-1234-1234567890af',
  /** ROOM_OPEN/CLOSE payload + response (a.k.a. KEK). */
  kek: '12345678-1234-1234-1234-1234567890b0',
  /** Phase-2 ENROLL_BIND request + response. */
  enroll: '12345678-1234-1234-1234-1234567890b1',
} as const;

/** Standard CCCD descriptor + its notification-enable value. */
export const CCCD_UUID = '00002902-0000-1000-8000-00805f9b34fb';

/** Characteristics whose notifications are enabled, in the exact Kotlin order.
 *
 * `notify` is appended last (not in the Kotlin order) — it carries only the
 * firmware's DETACH_IMMINENT push, which did not exist in the Kotlin build.
 * Subscribing after the handshake channels keeps the original setup sequence
 * byte-for-byte intact for firmware that predates the signal. */
export const NOTIFY_SETUP_ORDER: string[] = [
  CHAR_UUID.authCert,
  CHAR_UUID.authChallenge,
  CHAR_UUID.authSignature,
  CHAR_UUID.kek,
  CHAR_UUID.enroll,
  CHAR_UUID.notify,
];

export const REQUESTED_MTU = 247;

// --- ROOM_OPEN (KEK char) response opcodes -----------------------------------
export const ROOM_OPEN_RESPONSE_OK = 0x04;
export const ROOM_OPEN_RESPONSE_FAIL = 0x05;
export const ROOM_OPEN_ROOM_KEY_SIZE = 32;
/**
 * ROOM_OPEN payload `room_key_version` — selects the HKDF info string used by
 * both sides of ECIES unwrap. Cryptographic domain separation between 1:1
 * secret rooms and group KEK wraps.
 *   v1 → HKDF info "room_key_wrap"   (1:1 secret, secret-room-key-crypto.ts)
 *   v2 → HKDF info "binu-gkek-wrap"  (secret group GKEK, group-kek.ts)
 * Firmware `opcodes.h` mirrors these (binu3_room_key_version_t) — bump both.
 */
export const ROOM_KEY_VERSION_LEGACY = 1;
export const ROOM_KEY_VERSION_GROUP_KEK = 2;
/** Back-compat default for 1:1 flows that call buildRoomOpenPayload without a version. */
export const ROOM_KEY_VERSION = ROOM_KEY_VERSION_LEGACY;

/** ROOM_OPEN_FAIL reason codes (firmware `opcodes.h`) → for diagnostics. */
export const ROOM_OPEN_FAIL_REASON: Record<number, string> = {
  0x01: 'INVALID_STATE',
  0x02: 'INVALID_PAYLOAD',
  0x03: 'UNSUPPORTED_VERSION',
  0x04: 'PLACEHOLDER_KEY',
  0x05: 'UNWRAP_GENERIC',
  0x06: 'UNWRAP_HEADER_INVALID',
  0x07: 'UNWRAP_EPHEMERAL_PARSE',
  0x08: 'UNWRAP_ECDH',
  0x09: 'UNWRAP_GCM_DECRYPT',
  0x0a: 'UNWRAP_RAW_SIZE_EXCEEDED',
  0x0b: 'UNWRAP_BASE64_FAIL',
  0x0c: 'UNWRAP_VERSION_MISMATCH',
  0x0d: 'UNWRAP_EPHEMERAL_LEN_ZERO',
  0x0e: 'UNWRAP_OFFSET_OVERFLOW',
  0x0f: 'UNWRAP_CIPHERTEXT_LEN',
  0x10: 'MODULE_NOT_BOUND',
  0x11: 'PHONE_MISMATCH',
  // (B) KEK session-encryption failures (firmware opcode_dispatch.c).
  0x12: 'SESSION_NOT_READY',
  0x13: 'SESSION_DECRYPT',
};

/**
 * (B) The one ROOM_OPEN_FAIL the module is allowed to send as PLAINTEXT: it has
 * not derived a session key yet, so it cannot GCM-seal a reply. Every other
 * plaintext KEK response is rejected fail-closed. Wire: `[0x05][0x12]`.
 */
export const ROOM_OPEN_FAIL_SESSION_NOT_READY = 0x12;

// --- ENROLL (enroll char) opcodes --------------------------------------------
export const ENROLL_OPCODE_BIND = 0x20;
export const ENROLL_RESPONSE_OK = 0x21;
export const ENROLL_RESPONSE_FAIL = 0x22;

export const ENROLL_FAIL_REASON: Record<number, string> = {
  0x01: 'AUTH_NOT_COMPLETE',
  0x02: 'ALREADY_BOUND',
  0x03: 'FINGERPRINT_UNAVAILABLE',
  0x04: 'PERSIST_FAILED',
};

// --- crypto sizes ------------------------------------------------------------
export const CHALLENGE_SIZE = 32;
export const MODULE_PUBKEY_DER_SIZE = 91; // SPKI DER (26-byte prefix + 65-byte point)

// --- timeouts / retries (ms) — from BleModuleSessionRepository ---------------
export const TIMEOUTS = {
  /** GATT single op (BleGattClient OP_TIMEOUT_MS). */
  gattOp: 5000,
  /** First-enrollment scan window (no cached address). */
  discovery: 12000,
  /** Whole auth+binding preparation. */
  sessionPreparation: 15000,
  /** ROOM_OPEN response wait per phase. */
  roomOpen: 3000,
  /** Liveness probe response wait. */
  liveness: 2000,
  /** Liveness poll interval. */
  livenessInterval: 800,
  /** Rescan backoff after a failure. */
  rescanBackoff: 5000,
} as const;

// Tolerate transient BLE read hiccups (notification traffic, on-chip crypto,
// PHY switches) instead of tearing the session down on the first missed probe.
export const MAX_CONSECUTIVE_LIVENESS_FAILURES = 3;

/** 모듈이 자석 분리 직후 notify 채널로 밀어주는 "분리 임박" opcode.
 * 프레임은 세션 암호화되어 있고 복호 후 첫 바이트가 이 값이다. */
export const OPCODE_DETACH_IMMINENT = 0x30;

// 링크 드롭 → module_off 송신까지의 유예. 자동 재연결(rescanBackoff 5s 루프)이
// 이 안에 READY 를 되찾으면 module_off 는 취소된다 — 순간 하이컵마다 서버가
// 이 유저를 차단(peer 403)했다 풀었다 하는 flapping 노이즈의 원천 차단.
// 진짜 분리(자석 뗌)는 재연결이 없으므로 이 유예 후 정상 송신된다.
export const MODULE_OFF_DEBOUNCE_MS = 6000;

/** 링크 손실 직후 "모듈이 아직 광고 중인가" 를 확인하는 스캔 창.
 * 모듈은 disconnect 시 곧바로 빠른 광고(100~150ms)로 돌아오므로 2초면
 * 살아있는 모듈은 반드시 잡힌다. 안 잡히면 전원이 끊긴 것으로 확정. */
export const MODULE_ABSENCE_PROBE_MS = 2000;
