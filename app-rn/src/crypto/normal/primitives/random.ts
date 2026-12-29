/**
 * CSPRNG · Phase 1 primitive
 *
 * @noble/hashes/utils.js · randomBytes 는 · crypto.getRandomValues 위임.
 * React Native / Expo 는 · getRandomValues polyfill 자동 (expo-crypto 활성 시).
 */

import { randomBytes as nobleRandomBytes } from '@noble/hashes/utils.js';

/**
 * 지정한 길이의 랜덤 바이트 반환.
 * @throws {Error} CSPRNG 사용 불가 시
 */
export function randomBytes(length: number): Uint8Array {
  if (length <= 0 || !Number.isInteger(length)) {
    throw new Error(`randomBytes: invalid length ${length}`);
  }
  return nobleRandomBytes(length);
}
