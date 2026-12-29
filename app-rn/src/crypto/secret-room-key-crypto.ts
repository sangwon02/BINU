import { gcm } from '@noble/ciphers/aes.js';
import {
  bytesToHex,
  concatBytes,
  hexToBytes,
  randomBytes,
  utf8ToBytes,
} from '@noble/ciphers/utils.js';
import { p256 } from '@noble/curves/nist.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { deriveSharedSecret } from './public-key-crypto';

/**
 * ECIES room-key wrap (P-256 ECDH + HKDF-SHA256 + AES-256-GCM).
 *
 * Wire format (125 bytes → 250 LOWERCASE hex chars), FROZEN:
 *   0x04‖x32‖y32 (ephemeral pubkey, 65) ‖ nonce12 ‖ ct32‖tag16 (48)
 *   sharedX = ECDH raw X (32B)
 *   aesKey  = HKDF-SHA256(ikm=sharedX, salt=32×0x00, info="room_key_wrap", L=32)
 *
 * Source of truth: app/.../crypto/SecretRoomKeyCrypto.kt.
 */

const ROOM_KEY_SIZE = 32;
const NONCE_SIZE = 12;
const EPHEMERAL_LEN = 65; // 0x04 + 32B x + 32B y
const TAG_SIZE = 16;
const BLOB_SIZE = EPHEMERAL_LEN + NONCE_SIZE + ROOM_KEY_SIZE + TAG_SIZE; // 125

const HKDF_SALT = new Uint8Array(32); // 32 zero bytes (explicit, not "absent")
const HKDF_INFO = utf8ToBytes('room_key_wrap');

export interface WrapSeam {
  /** Injected for deterministic golden vectors; production uses a CSPRNG. */
  ephemeralPrivateKey?: Uint8Array;
  nonce?: Uint8Array;
}

export function generateRoomKey(): Uint8Array {
  return randomBytes(ROOM_KEY_SIZE);
}

export function isValidWrapBlob(encoded: string | null | undefined): boolean {
  if (encoded == null || encoded.trim().length === 0) {
    return false;
  }
  if (encoded.length !== BLOB_SIZE * 2) {
    return false;
  }
  if (!/^[0-9a-fA-F]+$/.test(encoded)) {
    return false;
  }
  return parseInt(encoded.slice(0, 2), 16) === 0x04;
}

function deriveWrapKey(sharedX: Uint8Array): Uint8Array {
  return hkdf(sha256, sharedX, HKDF_SALT, HKDF_INFO, ROOM_KEY_SIZE);
}

export function wrapRoomKey(
  roomKey: Uint8Array,
  recipientPublicKey: Uint8Array,
  seam: WrapSeam = {},
): string {
  if (roomKey.length !== ROOM_KEY_SIZE) {
    throw new Error(`Room key must be exactly ${ROOM_KEY_SIZE} bytes.`);
  }
  const ephemeralPrivateKey = seam.ephemeralPrivateKey ?? p256.utils.randomSecretKey();
  const nonce = seam.nonce ?? randomBytes(NONCE_SIZE);

  const sharedX = deriveSharedSecret(ephemeralPrivateKey, recipientPublicKey);
  const aesKey = deriveWrapKey(sharedX);
  const ciphertextWithTag = gcm(aesKey, nonce).encrypt(roomKey);
  const ephemeralUncompressed = p256.getPublicKey(ephemeralPrivateKey, false);

  const blob = concatBytes(ephemeralUncompressed, nonce, ciphertextWithTag);
  if (blob.length !== BLOB_SIZE) {
    throw new Error(`ECIES payload size mismatch: ${blob.length}`);
  }
  return bytesToHex(blob);
}

/**
 * Inverse of {@link wrapRoomKey} — mirrors the nRF module's internal unwrap so
 * the software-only (emulator) path can recover the room key. Throws on a bad
 * blob or a failed GCM tag.
 */
export function unwrapRoomKey(wrappedHex: string, recipientPrivateKey: Uint8Array): Uint8Array {
  if (!isValidWrapBlob(wrappedHex)) {
    throw new Error('Invalid ECIES wrap blob.');
  }
  const blob = hexToBytes(wrappedHex);
  const ephemeral = blob.slice(0, EPHEMERAL_LEN);
  const nonce = blob.slice(EPHEMERAL_LEN, EPHEMERAL_LEN + NONCE_SIZE);
  const ciphertextWithTag = blob.slice(EPHEMERAL_LEN + NONCE_SIZE);

  const sharedX = deriveSharedSecret(recipientPrivateKey, ephemeral);
  const aesKey = deriveWrapKey(sharedX);
  return gcm(aesKey, nonce).decrypt(ciphertextWithTag);
}
