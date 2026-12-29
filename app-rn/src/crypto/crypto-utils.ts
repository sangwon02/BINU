import { gcm } from '@noble/ciphers/aes.js';
import { bytesToUtf8, concatBytes, randomBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { fromBase64, toBase64 } from './encoding';

/**
 * AES-256-GCM utility that wraps DEK_r under the KEK at rest.
 *
 * Wire format (SINGLE Base64 NO_WRAP blob, IV PREPENDED INLINE — this is the key
 * difference from MessageCrypto, which keeps the nonce as a separate field):
 *   combined = iv12 ‖ ciphertext ‖ tag16
 * deriveKeyFromString = SHA-256(utf8(input)). decrypt THROWS on failure.
 *
 * Source of truth: app/.../crypto/CryptoUtils.kt — wire format is FROZEN.
 */

const IV_LENGTH = 12;
const KEY_SIZE = 32;

export class CryptoError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'CryptoError';
  }
}

/** Deterministically derive an AES-256 key from a string (e.g. Room ID). */
export function deriveKeyFromString(input: string): Uint8Array {
  return sha256(utf8ToBytes(input));
}

export function keyToString(key: Uint8Array): string {
  return toBase64(key);
}

export function stringToKey(keyString: string): Uint8Array {
  return fromBase64(keyString);
}

export function bytesToKey(keyBytes: Uint8Array): Uint8Array {
  if (keyBytes.length !== KEY_SIZE) {
    throw new CryptoError(`KEK must be ${KEY_SIZE} bytes (got ${keyBytes.length})`);
  }
  return keyBytes;
}

/** Encrypt to base64(iv ‖ ct ‖ tag). `iv` is injectable for golden vectors. */
export function encrypt(
  plaintext: string,
  key: Uint8Array,
  iv: Uint8Array = randomBytes(IV_LENGTH),
): string {
  try {
    const ciphertext = gcm(key, iv).encrypt(utf8ToBytes(plaintext));
    return toBase64(concatBytes(iv, ciphertext));
  } catch (error) {
    throw new CryptoError('Encryption failed', { cause: error });
  }
}

export function decrypt(encryptedText: string, key: Uint8Array): string {
  try {
    const combined = fromBase64(encryptedText);
    const iv = combined.slice(0, IV_LENGTH);
    const ciphertext = combined.slice(IV_LENGTH);
    return bytesToUtf8(gcm(key, iv).decrypt(ciphertext));
  } catch (error) {
    throw new CryptoError('Decryption failed', { cause: error });
  }
}

/** Heuristic: decodes as base64 and is longer than the IV. */
export function isEncrypted(text: string): boolean {
  try {
    return fromBase64(text).length > IV_LENGTH;
  } catch {
    return false;
  }
}
