/**
 * `crypto/normal/primitives` · 진입점
 *
 * Phase 1 시그널 이식용 primitive 어댑터.
 * `@noble/*` 를 감싸 · 프로토콜 규격 준수 강제.
 */

export { randomBytes } from './random';
export { sha256, sha512 } from './hash';
export { hkdfSha256, ZERO_SALT_32 } from './hkdf';
export {
  aeadEncrypt,
  aeadDecrypt,
  AES_GCM_KEY_LEN,
  AES_GCM_NONCE_LEN,
  AES_GCM_TAG_LEN,
} from './aead';
export { x25519GenerateKeyPair, x25519Dh, x25519PubFromPriv, X25519_KEY_LEN } from './x25519';
export {
  ed25519GenerateKeyPair,
  ed25519Sign,
  ed25519Verify,
  ed25519PubFromPriv,
  ed25519PubToX25519,
  ed25519PrivToX25519,
  ED25519_KEY_LEN,
  ED25519_SIG_LEN,
} from './ed25519';
export { zeroize } from './zeroize';
