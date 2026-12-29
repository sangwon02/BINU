/**
 * Ed25519 · Phase 1 primitive (PROTOCOL_SPEC § 2.1 · § 2.5)
 *
 * RFC 8032 · @noble/curves.
 * Identity · Signed Prekey signature · Sender Keys · Sender Cert 서명.
 * Signature 반환 · raw 64B (r || s) · DER 아님.
 *
 * X3DH 시 · identity keypair (Ed25519) → X25519 변환 필요 · § 5.4.
 * @noble/curves 2.x · `ed25519.utils.toMontgomery` · `ed25519.utils.toMontgomerySecret` 제공.
 */

import { ed25519 as nobleEd25519 } from '@noble/curves/ed25519.js';

export const ED25519_KEY_LEN = 32;
export const ED25519_SIG_LEN = 64;

/** Ed25519 keypair 생성 · CSPRNG */
export function ed25519GenerateKeyPair(): { priv: Uint8Array; pub: Uint8Array } {
  const priv = nobleEd25519.utils.randomSecretKey();
  const pub = nobleEd25519.getPublicKey(priv);
  return { priv, pub };
}

/** Ed25519 서명 · raw 64B (r || s) */
export function ed25519Sign(priv: Uint8Array, message: Uint8Array): Uint8Array {
  if (priv.length !== ED25519_KEY_LEN) {
    throw new Error(`ed25519Sign: priv must be ${ED25519_KEY_LEN}B, got ${priv.length}`);
  }
  return nobleEd25519.sign(message, priv);
}

/**
 * Ed25519 서명 검증.
 * @returns true = valid · false = invalid (fail-closed 호출측에서 처리)
 */
export function ed25519Verify(
  pub: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  if (pub.length !== ED25519_KEY_LEN) {
    throw new Error(`ed25519Verify: pub must be ${ED25519_KEY_LEN}B, got ${pub.length}`);
  }
  if (signature.length !== ED25519_SIG_LEN) {
    throw new Error(`ed25519Verify: sig must be ${ED25519_SIG_LEN}B, got ${signature.length}`);
  }
  try {
    return nobleEd25519.verify(signature, message, pub);
  } catch {
    return false;
  }
}

/** priv → pub 재계산 */
export function ed25519PubFromPriv(priv: Uint8Array): Uint8Array {
  if (priv.length !== ED25519_KEY_LEN) {
    throw new Error(`ed25519PubFromPriv: priv must be ${ED25519_KEY_LEN}B, got ${priv.length}`);
  }
  return nobleEd25519.getPublicKey(priv);
}

/**
 * Ed25519 pub → X25519 pub 변환 (Edwards y → Montgomery u).
 * PROTOCOL_SPEC § 5.4 · X3DH DH2 재료 (상대 identity_pub 을 · X25519 로 변환 후 DH).
 */
export function ed25519PubToX25519(edPub: Uint8Array): Uint8Array {
  if (edPub.length !== ED25519_KEY_LEN) {
    throw new Error(`ed25519PubToX25519: pub must be ${ED25519_KEY_LEN}B, got ${edPub.length}`);
  }
  return nobleEd25519.utils.toMontgomery(edPub);
}

/**
 * Ed25519 priv → X25519 priv 변환.
 * PROTOCOL_SPEC § 5.4 · X3DH DH1 재료 (자기 identity_priv 을 X25519 로 변환 후 DH).
 */
export function ed25519PrivToX25519(edPriv: Uint8Array): Uint8Array {
  if (edPriv.length !== ED25519_KEY_LEN) {
    throw new Error(`ed25519PrivToX25519: priv must be ${ED25519_KEY_LEN}B, got ${edPriv.length}`);
  }
  return nobleEd25519.utils.toMontgomerySecret(edPriv);
}
