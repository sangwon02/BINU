import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { p256 } from '@noble/curves/nist.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { fromBase64, toBase64 } from './encoding';

/**
 * ECDSA / ECDH over P-256 plus module-binding fingerprints.
 *
 * Keys are raw bytes here: private = 32-byte scalar, public = SEC1 point
 * (uncompressed 0x04‖x‖y, 65B). The Android-Keystore non-extractable signing
 * keypair (gen/load/delete) is intentionally OUT OF SCOPE — it becomes a custom
 * native Expo Module in a later phase.
 *
 * Source of truth: app/.../crypto/PublicKeyCrypto.kt — wire format is FROZEN.
 */

/**
 * Constant X.509 SubjectPublicKeyInfo (SPKI) DER prefix for an uncompressed
 * P-256 public key. Full SPKI = prefix(26) ‖ 0x04‖x32‖y32(65) = 91 bytes.
 * JCE `PublicKey.encoded` IS this SPKI DER, and the fingerprint hashes it — NOT
 * the raw EC point — so we must rebuild it byte-exactly.
 */
export const SPKI_P256_PREFIX: Uint8Array = hexToBytes(
  '3059301306072a8648ce3d020106082a8648ce3d030107034200',
);

/**
 * ECDH shared secret = raw X coordinate (32B), matching JCE
 * `KeyAgreement.generateSecret()`. @noble returns a 33-byte compressed point, so
 * we drop the leading 0x02/0x03 prefix byte.
 */
export function deriveSharedSecret(
  ownPrivateKey: Uint8Array,
  otherPublicKey: Uint8Array,
): Uint8Array {
  return p256.getSharedSecret(ownPrivateKey, otherPublicKey, true).slice(1);
}

export function sharedSecretToAesKey(sharedSecret: Uint8Array): Uint8Array {
  return sharedSecret.slice(0, 32);
}

/** ASCII `info` for the BLE session key derivation — FROZEN (firmware parity). */
const SESSION_KEY_INFO = utf8ToBytes('binu3_session_v1');
const SESSION_CHALLENGE_SIZE = 32;

/**
 * BLE session key derivation (작업 B-0 spec, byte-for-byte with the firmware
 * `auth_session.c` and Kotlin `PublicKeyCrypto.deriveSessionKey`):
 *
 *   salt = SHA-256(phone_challenge ‖ module_challenge)   // this order is FIXED
 *   X    = HKDF-SHA256(salt = salt, IKM = ECDH shared secret,
 *                      info = "binu3_session_v1", L = 32)
 *
 * The challenges are folded into the salt because BOTH the phone's and the
 * module's keypairs are permanent — a raw ECDH would be identical every
 * session, and the session cipher restarts its nonce counter at 0 each time, so
 * without the per-session salt the (nonce, key) pair would repeat and AES-GCM
 * would break. Mixing in the fresh challenges makes the key session-unique and
 * binds it to the mutual-auth handshake.
 *
 * @param sharedSecret raw ECDH X coordinate (32B) from {@link deriveSharedSecret}
 * @param phoneChallenge the challenge the phone wrote to the AUTH_CHALLENGE char (32B)
 * @param moduleChallenge the challenge the module notified back (32B)
 */
export function deriveSessionKey(
  sharedSecret: Uint8Array,
  phoneChallenge: Uint8Array,
  moduleChallenge: Uint8Array,
): Uint8Array {
  if (phoneChallenge.length !== SESSION_CHALLENGE_SIZE) {
    throw new Error(`phone challenge must be ${SESSION_CHALLENGE_SIZE} bytes.`);
  }
  if (moduleChallenge.length !== SESSION_CHALLENGE_SIZE) {
    throw new Error(`module challenge must be ${SESSION_CHALLENGE_SIZE} bytes.`);
  }
  const salt = sha256(concatBytes(phoneChallenge, moduleChallenge));
  return hkdf(sha256, sharedSecret, salt, SESSION_KEY_INFO, 32);
}

/** ECDSA sign (SHA256withECDSA, DER output). `prehash:true` → SHA-256 over data. */
export function sign(data: Uint8Array, privateKey: Uint8Array): Uint8Array {
  return p256.sign(data, privateKey, { format: 'der', prehash: true });
}

/**
 * Verify a DER ECDSA signature. `lowS:false` is REQUIRED — JCE / server / module
 * signatures are not low-S normalized and would be wrongly rejected otherwise.
 */
export function verify(data: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): boolean {
  try {
    return p256.verify(signature, data, publicKey, {
      format: 'der',
      prehash: true,
      lowS: false,
    });
  } catch {
    return false;
  }
}

/** Rebuild the 91-byte X.509 SPKI DER from an uncompressed SEC1 point. */
export function spkiFromUncompressedPoint(point: Uint8Array): Uint8Array {
  if (point.length !== 65 || point[0] !== 0x04) {
    throw new Error('Invalid uncompressed EC point.');
  }
  return concatBytes(SPKI_P256_PREFIX, point);
}

/**
 * Inverse of {@link spkiFromUncompressedPoint}: recover the 65-byte uncompressed
 * SEC1 point from an X.509 SPKI DER. Used to turn a server `device_enc_public_key`
 * back into the point `wrapRoomKey` needs.
 */
export function uncompressedPointFromSpki(spkiDer: Uint8Array): Uint8Array {
  const point = spkiDer.slice(SPKI_P256_PREFIX.length);
  if (point.length !== 65 || point[0] !== 0x04) {
    throw new Error('Invalid SPKI DER for a P-256 public key.');
  }
  return point;
}

/** Decode a Base64 SPKI `device_enc_public_key` to the uncompressed SEC1 point. */
export function devicePublicKeyToPoint(encodedBase64: string): Uint8Array {
  return uncompressedPointFromSpki(fromBase64(encodedBase64));
}

/** SHA-256(SPKI DER) as lowercase hex — string-exact across server and app. */
export function fingerprintOfEncoded(spkiDer: Uint8Array): string {
  return bytesToHex(sha256(spkiDer));
}

export function fingerprintOfUncompressedPoint(point: Uint8Array): string {
  return fingerprintOfEncoded(spkiFromUncompressedPoint(point));
}

export function fingerprintOfEncodedBase64(encodedBase64: string): string {
  return fingerprintOfEncoded(fromBase64(encodedBase64));
}

/** Encode an SPKI DER public key as Base64 NO_WRAP (BLE transport form). */
export function publicKeyToString(spkiDer: Uint8Array): string {
  return toBase64(spkiDer);
}
