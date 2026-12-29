/**
 * X25519 Diffie-Hellman · Phase 1 primitive (PROTOCOL_SPEC § 2.1)
 *
 * RFC 7748 · @noble/curves · clamp 자동.
 * X3DH · Double Ratchet DH · Sealed Sender ECIES 재료.
 */

import { x25519 as nobleX25519 } from '@noble/curves/ed25519.js';

export const X25519_KEY_LEN = 32;

/**
 * X25519 개인키 · CSPRNG.
 * @noble · 32B 랜덤 · clamp 자동 (RFC 7748).
 */
export function x25519GenerateKeyPair(): { priv: Uint8Array; pub: Uint8Array } {
  const priv = nobleX25519.utils.randomSecretKey();
  const pub = nobleX25519.getPublicKey(priv);
  return { priv, pub };
}

/**
 * X25519 DH · 공유 비밀 도출.
 * `shared = clamp(priv) * peerPub` · scalar-point 곱.
 * @param priv 32B (자기 개인키)
 * @param peerPub 32B (상대 공개키)
 * @returns 32B shared secret
 */
export function x25519Dh(priv: Uint8Array, peerPub: Uint8Array): Uint8Array {
  if (priv.length !== X25519_KEY_LEN) {
    throw new Error(`x25519Dh: priv must be ${X25519_KEY_LEN}B, got ${priv.length}`);
  }
  if (peerPub.length !== X25519_KEY_LEN) {
    throw new Error(`x25519Dh: peerPub must be ${X25519_KEY_LEN}B, got ${peerPub.length}`);
  }
  return nobleX25519.getSharedSecret(priv, peerPub);
}

/**
 * priv → pub 재계산 (필요 시).
 */
export function x25519PubFromPriv(priv: Uint8Array): Uint8Array {
  if (priv.length !== X25519_KEY_LEN) {
    throw new Error(`x25519PubFromPriv: priv must be ${X25519_KEY_LEN}B, got ${priv.length}`);
  }
  return nobleX25519.getPublicKey(priv);
}
