import { bytesToHex, hexToBytes, randomBytes } from '@noble/ciphers/utils.js';
import { p256 } from '@noble/curves/nist.js';
import * as SecureStore from 'expo-secure-store';

import {
  fingerprintOfUncompressedPoint,
  sign,
  spkiFromUncompressedPoint,
  verify,
} from '@/crypto/public-key-crypto';

import { CHALLENGE_SIZE } from './ble-constants';

/**
 * The phone's long-term identity keypair + the mutual-auth crypto for the BLE
 * handshake, ported from `BleCertAuthManager.kt` (which used a non-extractable
 * Android-Keystore key). RN has no JS-accessible non-extractable ECDSA signer,
 * so the P-256 scalar is generated once and kept in `expo-secure-store`
 * (Keychain/Keystore-backed at rest). The ECDSA/fingerprint math is the SAME
 * merged `public-key-crypto` the server + Kotlin agree on.
 */

const IDENTITY_KEY = 'binu.module.identity.privkey.hex';

export interface ModuleIdentity {
  /** 32B P-256 scalar (secret). */
  privateKey: Uint8Array;
  /** 65B uncompressed SEC1 point (0x04‖x‖y) — sent to the module as our cert. */
  publicPoint: Uint8Array;
  /** 91B X.509 SPKI DER (what the module parses / the server stores). */
  spkiDer: Uint8Array;
}

/** Load the persisted identity, or create + persist one on first use. */
export async function getModuleIdentity(): Promise<ModuleIdentity> {
  let hex = await SecureStore.getItemAsync(IDENTITY_KEY);
  if (hex === null) {
    hex = bytesToHex(p256.utils.randomSecretKey());
    await SecureStore.setItemAsync(IDENTITY_KEY, hex);
  }
  const privateKey = hexToBytes(hex);
  const publicPoint = p256.getPublicKey(privateKey, false); // uncompressed
  return { privateKey, publicPoint, spkiDer: spkiFromUncompressedPoint(publicPoint) };
}

/** Fresh 32B challenge (128-bit+ entropy) sent to the module. */
export function generateChallenge(): Uint8Array {
  return randomBytes(CHALLENGE_SIZE);
}

/**
 * Sign the challenge the MODULE sent us: ECDSA-P256 over SHA-256(challenge),
 * DER-encoded (prehash inside `sign`). The module verifies this against our cert.
 */
export function signModuleChallenge(
  moduleChallenge: Uint8Array,
  privateKey: Uint8Array,
): Uint8Array {
  return sign(moduleChallenge, privateKey);
}

/**
 * Verify the module's signature over SHA-256(ourChallenge) using the module's
 * public point. Non-throwing (bad sig → false). `verify` uses lowS:false because
 * firmware signatures are not low-S normalized.
 */
export function verifyModuleSignature(
  ourChallenge: Uint8Array,
  moduleSignatureDer: Uint8Array,
  modulePublicPoint: Uint8Array,
): boolean {
  return verify(ourChallenge, moduleSignatureDer, modulePublicPoint);
}

/** SHA-256(SPKI DER) hex of the module's public point — the binding fingerprint. */
export function moduleFingerprint(modulePublicPoint: Uint8Array): string {
  return fingerprintOfUncompressedPoint(modulePublicPoint);
}
