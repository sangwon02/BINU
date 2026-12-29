/**
 * HKDF-SHA256 · Phase 1 primitive (PROTOCOL_SPEC § 2.2 · § 2.3)
 *
 * RFC 5869 · Signal 규격 · info 문자열 도메인 분리 필수.
 * BINU info 접두 · `"binu-e2ee-*-v1"`.
 */

import { hkdf as nobleHkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

/**
 * HKDF-SHA256 extract + expand · 한 번에.
 * @param ikm    입력 keying material
 * @param salt   salt · 재사용 안전 (HKDF 특성) · 규격 · `0x00×32` 자주 사용
 * @param info   도메인 분리 문자열 · `"binu-e2ee-*-v1"` 접두 필수 · 또는 raw bytes (RFC 5869 골든 벡터 호환)
 * @param length 출력 바이트 수 (일반 32)
 * @returns HKDF output
 */
export function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string,
  length: number,
): Uint8Array;
export function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length: number,
): Uint8Array;
export function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string | Uint8Array,
  length: number,
): Uint8Array {
  const infoBytes = typeof info === 'string' ? new TextEncoder().encode(info) : info;
  return nobleHkdf(sha256, ikm, salt, infoBytes, length);
}

/** 32B `0x00` salt · Signal 관례 (HKDF salt 자리에서 자주 씀) */
export const ZERO_SALT_32 = new Uint8Array(32);
