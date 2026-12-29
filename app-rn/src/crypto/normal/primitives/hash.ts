/**
 * Hash primitives · Phase 1 (PROTOCOL_SPEC § 2.1 · § 2.2)
 *
 * SHA-256: Signal 골든 벡터 · HKDF · AD 등
 * SHA-512: Safety Number 5200 반복 (PROTOCOL_SPEC § 9)
 */

import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';
import { sha512 as nobleSha512 } from '@noble/hashes/sha2.js';

import { sha256Impl } from '@/crypto/sha256-impl';

/**
 * 네이티브 해시로 넘기는 최소 크기.
 *
 * 큰 입력에서는 네이티브가 압도적이지만(18MB 다이제스트가 JS 로 수십 초), 작은
 * 입력에서는 JSI 왕복 비용이 해시 자체보다 커서 오히려 손해다. SHA-256 은 Ratchet ·
 * HKDF · AD 처럼 **수십 바이트짜리를 매우 자주** 부르는 자리에도 쓰이므로, 그 경로를
 * 느리게 만들지 않도록 큰 입력만 네이티브로 보낸다.
 *
 * 64KiB 는 "왕복 비용이 확실히 묻히는" 선이다 — 미디어 암호문(MB 단위)은 전부 위쪽,
 * 프로토콜 해시는 전부 아래쪽에 떨어진다.
 */
const NATIVE_SHA256_MIN_BYTES = 64 * 1024;

/** SHA-256 · 32B 출력 */
export function sha256(data: Uint8Array): Uint8Array {
  // 두 구현은 자체 검증으로 **바이트 동일**이 보장된다(`sha256-impl.ts`). 그래서
  // 크기로 갈라도 결과가 달라지지 않는다.
  if (data.length >= NATIVE_SHA256_MIN_BYTES) return sha256Impl.hash(data);
  return nobleSha256(data);
}

/** SHA-512 · 64B 출력 */
export function sha512(data: Uint8Array): Uint8Array {
  return nobleSha512(data);
}
