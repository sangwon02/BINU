import { hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';

import {
  ENROLL_RESPONSE_FAIL,
  ENROLL_RESPONSE_OK,
  ENROLL_FAIL_REASON,
  ROOM_KEY_VERSION,
  ROOM_OPEN_FAIL_REASON,
  ROOM_OPEN_RESPONSE_FAIL,
  ROOM_OPEN_RESPONSE_OK,
  ROOM_OPEN_ROOM_KEY_SIZE,
} from './ble-constants';

/**
 * Pure BLE wire framing for the module session, ported from the byte-building /
 * response-parsing in `BleModuleSessionRepository.kt`. No BLE/IO here — this is
 * unit-tested with golden vectors so the layout stays firmware-exact.
 */

/**
 * ROOM_OPEN request payload written to the KEK characteristic:
 *
 *   [idLen:1][conversationId:idLen][roomKeyVersion:1][wrapLen:2 BE][wrappedKey:wrapLen]
 *
 * `wrappedRoomKeyForMeHex` is the server's `wrapped_for_me` (hex ECIES blob).
 * Throws on malformed hex / out-of-range lengths (mirrors the Kotlin `require`s).
 */
export function buildRoomOpenPayload(
  conversationId: string,
  wrappedRoomKeyForMeHex: string,
  roomKeyVersion: number = ROOM_KEY_VERSION,
): Uint8Array {
  const idBytes = utf8ToBytes(conversationId);
  if (idBytes.length === 0 || idBytes.length > 255) {
    throw new Error('Conversation id must fit inside a single-byte length field.');
  }
  if (roomKeyVersion < 1 || roomKeyVersion > 255) {
    throw new Error('room_key_version must fit inside a single byte.');
  }
  if (wrappedRoomKeyForMeHex.length % 2 !== 0) {
    throw new Error('Wrapped room key hex has an odd length.');
  }
  let wrapped: Uint8Array;
  try {
    wrapped = hexToBytes(wrappedRoomKeyForMeHex);
  } catch {
    throw new Error('Wrapped room key could not be hex-decoded; secret room meta is corrupted.');
  }
  if (wrapped.length === 0 || wrapped.length > 0xffff) {
    throw new Error('Wrapped room key must fit inside a 16-bit length field.');
  }

  const payload = new Uint8Array(1 + idBytes.length + 1 + 2 + wrapped.length);
  let cursor = 0;
  payload[cursor++] = idBytes.length;
  payload.set(idBytes, cursor);
  cursor += idBytes.length;
  payload[cursor++] = roomKeyVersion;
  payload[cursor++] = (wrapped.length >> 8) & 0xff; // big-endian MSB
  payload[cursor++] = wrapped.length & 0xff; // LSB
  payload.set(wrapped, cursor);
  return payload;
}

export type RoomOpenResponse =
  | { ok: true; roomKey: Uint8Array }
  | { ok: false; reason: number; reasonLabel: string; message: string };

/**
 * Parse a KEK-characteristic notification:
 *   OK:   [0x04][roomKey:32]  (33 bytes)
 *   FAIL: [0x05][reason:1]
 * Anything else → a generic failure (never throws — a bad frame must fail the
 * unlock, not crash the notify handler).
 */
export function parseRoomOpenResponse(data: Uint8Array): RoomOpenResponse {
  if (data.length === 0) {
    return unknownRoomOpen(-1, 'Module returned an empty ROOM_OPEN response.');
  }
  const opcode = data[0];
  if (opcode === ROOM_OPEN_RESPONSE_OK) {
    if (data.length !== 1 + ROOM_OPEN_ROOM_KEY_SIZE) {
      return unknownRoomOpen(
        -1,
        `ROOM_OPEN_OK wrong size ${data.length} (expected ${1 + ROOM_OPEN_ROOM_KEY_SIZE}).`,
      );
    }
    return { ok: true, roomKey: data.slice(1) };
  }
  if (opcode === ROOM_OPEN_RESPONSE_FAIL) {
    const reason = data.length > 1 ? data[1] : 0;
    const label = ROOM_OPEN_FAIL_REASON[reason] ?? `0x${reason.toString(16)}`;
    return { ok: false, reason, reasonLabel: label, message: `ROOM_OPEN failed: ${label}.` };
  }
  return unknownRoomOpen(opcode, `Unexpected ROOM_OPEN opcode 0x${opcode.toString(16)}.`);
}

function unknownRoomOpen(reason: number, message: string): RoomOpenResponse {
  return { ok: false, reason, reasonLabel: 'UNKNOWN', message };
}

export type EnrollResponse =
  | { ok: true }
  | { ok: false; reason: number; reasonLabel: string; message: string };

/**
 * Parse an ENROLL-characteristic notification:
 *   OK:   [0x21]
 *   FAIL: [0x22][reason:1]
 */
export function parseEnrollResponse(data: Uint8Array): EnrollResponse {
  if (data.length === 0) {
    return { ok: false, reason: -1, reasonLabel: 'UNKNOWN', message: 'Empty ENROLL response.' };
  }
  const opcode = data[0];
  if (opcode === ENROLL_RESPONSE_OK) return { ok: true };
  if (opcode === ENROLL_RESPONSE_FAIL) {
    const reason = data.length > 1 ? data[1] : 0;
    const label = ENROLL_FAIL_REASON[reason] ?? `0x${reason.toString(16)}`;
    return { ok: false, reason, reasonLabel: label, message: `ENROLL failed: ${label}.` };
  }
  return {
    ok: false,
    reason: opcode,
    reasonLabel: 'UNKNOWN',
    message: `Unexpected ENROLL opcode 0x${opcode.toString(16)}.`,
  };
}
