import { gcm } from '@noble/ciphers/aes.js';
import { bytesToUtf8, randomBytes, utf8ToBytes } from '@noble/ciphers/utils.js';

import { fromBase64, toBase64 } from './encoding';

/**
 * AES-256-GCM message body encryption using the room key from the BLE module.
 *
 * Wire format (both fields Base64 NO_WRAP, SEPARATE):
 *   bodyNonce      = base64(random 12-byte nonce)        → contract `body_nonce`
 *   ciphertextBody = base64(ct ‖ tag16)                  → contract `ciphertext_body`
 * The 16-byte GCM tag is appended to the ciphertext (no AAD).
 *
 * Source of truth: app/.../crypto/MessageCrypto.kt — wire format is FROZEN.
 */

const NONCE_SIZE = 12;

export interface EncryptedBody {
  /** base64(ciphertext ‖ tag16) — server field `ciphertext_body`. */
  ciphertextBody: string;
  /** base64(12-byte nonce) — server field `body_nonce`. */
  bodyNonce: string;
}

/** Encrypt arbitrary bytes (binary media envelope). `nonce` is injectable for
 *  deterministic golden vectors; production omits it and a CSPRNG nonce is used. */
export function encryptBytes(
  plaintext: Uint8Array,
  roomKey: Uint8Array,
  nonce: Uint8Array = randomBytes(NONCE_SIZE),
): EncryptedBody {
  const ciphertext = gcm(roomKey, nonce).encrypt(plaintext);
  return { ciphertextBody: toBase64(ciphertext), bodyNonce: toBase64(nonce) };
}

export function encrypt(plaintext: string, roomKey: Uint8Array, nonce?: Uint8Array): EncryptedBody {
  return encryptBytes(utf8ToBytes(plaintext), roomKey, nonce);
}

/** Decrypt to raw bytes — caller decides UTF-8 text vs binary. Null on failure. */
export function decryptToBytes(
  ciphertextBase64: string,
  nonceBase64: string,
  roomKey: Uint8Array,
): Uint8Array | null {
  try {
    const nonce = fromBase64(nonceBase64);
    const ciphertext = fromBase64(ciphertextBase64);
    return gcm(roomKey, nonce).decrypt(ciphertext);
  } catch {
    return null;
  }
}

/** Decrypt to a UTF-8 string. Null on failure (wrong key, tampered, corrupt). */
export function decrypt(
  ciphertextBase64: string,
  nonceBase64: string,
  roomKey: Uint8Array,
): string | null {
  const bytes = decryptToBytes(ciphertextBase64, nonceBase64, roomKey);
  return bytes === null ? null : bytesToUtf8(bytes);
}
