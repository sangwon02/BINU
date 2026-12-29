import { concatBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

/**
 * Sender-Key Ratchet — HKDF-SHA256 chain producing per-message subkeys from a
 * per-member sender key K_S. Provides Forward Secrecy: once a message is
 * encrypted with k_msg, the caller MUST zeroize k_msg immediately; recovering
 * it later requires K_S itself (which the module gate destroys on module_off).
 *
 *   k_msg = HKDF-SHA256(
 *     ikm=K_S,
 *     salt=32×0x00,
 *     info="binu-msg-" ‖ counter_be8,   // 8-byte big-endian counter (JS safe int)
 *     L=32,
 *   )
 *
 * The 8-byte counter tolerates JS's 2^53 safe-integer ceiling — well beyond any
 * realistic message count within a single K_S lifetime.
 *
 * See docs/SECRET_GROUP_CHAT_DESIGN.md §3.2 Ratchet 유도.
 */

const SUBKEY_SIZE = 32;
const SENDER_KEY_SIZE = 32;
const COUNTER_BYTES = 8;
const HKDF_SALT = new Uint8Array(32);
const INFO_PREFIX = utf8ToBytes('binu-msg-');

function encodeCounter(counter: number): Uint8Array {
  if (!Number.isInteger(counter) || counter < 0) {
    throw new Error('Ratchet counter must be a non-negative integer.');
  }
  if (counter > Number.MAX_SAFE_INTEGER) {
    throw new Error('Ratchet counter exceeds JS safe integer range.');
  }
  const out = new Uint8Array(COUNTER_BYTES);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  out[0] = (high >>> 24) & 0xff;
  out[1] = (high >>> 16) & 0xff;
  out[2] = (high >>> 8) & 0xff;
  out[3] = high & 0xff;
  out[4] = (low >>> 24) & 0xff;
  out[5] = (low >>> 16) & 0xff;
  out[6] = (low >>> 8) & 0xff;
  out[7] = low & 0xff;
  return out;
}

export function deriveMessageKey(senderKey: Uint8Array, counter: number): Uint8Array {
  if (senderKey.length !== SENDER_KEY_SIZE) {
    throw new Error(`Sender key must be exactly ${SENDER_KEY_SIZE} bytes.`);
  }
  const info = concatBytes(INFO_PREFIX, encodeCounter(counter));
  return hkdf(sha256, senderKey, HKDF_SALT, info, SUBKEY_SIZE);
}
