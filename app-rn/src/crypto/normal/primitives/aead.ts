/**
 * AES-256-GCM AEAD · Phase 1 primitive (PROTOCOL_SPEC § 2.4)
 *
 * ⚠️ Nonce 재사용 절대 금지 (T-CRYPTO-2). 같은 key + 같은 nonce · 2회 사용 시 · 치명.
 *
 * Signal Double Ratchet · chain 안 매 message_key 가 유일하므로 · nonce = `0x00×12` 안전.
 * 봉투당 유일 key (미디어 · Sealed Sender ECIES) · nonce = 랜덤 12B.
 */

import { aesGcm } from '@/crypto/aes-gcm';

export const AES_GCM_KEY_LEN = 32; // 256-bit key
export const AES_GCM_NONCE_LEN = 12; // 96-bit nonce
export const AES_GCM_TAG_LEN = 16; // 128-bit tag (ciphertext 뒤에 포함)

/**
 * AES-256-GCM 봉인.
 * @param key   32B
 * @param nonce 12B (재사용 금지)
 * @param plaintext 원본
 * @param aad Associated Data (인증만 · 봉인 안 됨) · 없으면 빈 배열
 * @returns ciphertext || tag (16B)
 * @throws {Error} 파라미터 크기 오류
 */
export function aeadEncrypt(
  key: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array = new Uint8Array(0),
): Uint8Array {
  if (key.length !== AES_GCM_KEY_LEN) {
    throw new Error(`aeadEncrypt: key must be ${AES_GCM_KEY_LEN}B, got ${key.length}`);
  }
  if (nonce.length !== AES_GCM_NONCE_LEN) {
    throw new Error(`aeadEncrypt: nonce must be ${AES_GCM_NONCE_LEN}B, got ${nonce.length}`);
  }
  // `@/crypto/aes-gcm` 의 선택 구현 — 기기에선 quick-crypto(JSI→OpenSSL) 네이티브,
  // Jest/web 은 @noble JS. 예전엔 여기서 @noble 을 직접 불러 **미디어(수십 MB)** 복호가
  // 순수 JS 로 돌았다 — 일반채팅 미디어 다운로드가 느리던 주범(2026-08-05).
  return aesGcm.seal(key, nonce, plaintext, aad);
}

/**
 * AES-256-GCM 복호.
 * @returns plaintext · tag 검증 실패 시 null (fail-closed 호출측에서 처리)
 */
export function aeadDecrypt(
  key: Uint8Array,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  aad: Uint8Array = new Uint8Array(0),
): Uint8Array | null {
  if (key.length !== AES_GCM_KEY_LEN) {
    throw new Error(`aeadDecrypt: key must be ${AES_GCM_KEY_LEN}B, got ${key.length}`);
  }
  if (nonce.length !== AES_GCM_NONCE_LEN) {
    throw new Error(`aeadDecrypt: nonce must be ${AES_GCM_NONCE_LEN}B, got ${nonce.length}`);
  }
  try {
    return aesGcm.open(key, nonce, ciphertext, aad);
  } catch {
    // GCM tag verify fail · fail-closed
    return null;
  }
}
