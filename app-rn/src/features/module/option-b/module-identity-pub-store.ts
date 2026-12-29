/**
 * Option B · 모듈 TOFU · module_identity_pub (Ed25519) 저장소.
 *
 * ## 개요
 *
 * Mutual Auth 실 실장 (2026-07-26) 시 · Init 응답의 `sig` 를 검증하려면 · 그
 * 모듈의 · Ed25519 · identity_pub 이 · 필요하다. 이 · pub · 은 · 모듈 · 부팅 · 시
 * · NVS · 에 · 저장된 · identity_priv · 와 · 쌍인 · 값 · Init · 응답 · payload · 에
 * · 함께 · 실려 · 온다. 최초 · 페어링 · 시 · TOFU · 캐시 · 이후 · 매 세션 ·
 * 캐시된 · pub · 과 · byte 일치 · 검증 · 후 · 그 · pub · 으로 · sig · 검증.
 *
 * ## fingerprint · 저장소와의 · 관계
 *
 * `module-fingerprint-store.ts` 는 · 16B · pairing_fingerprint · 저장. 별개의 · 자산.
 * fingerprint · 는 · 짧은 · 임의 · 지문 · identity_pub · 은 · sig 검증 · 실질 · 재료.
 * 두 · 값 · 모두 · TOFU · 로 · 캐시하고 · 검증한다 (다중 · 앵커 · 강화).
 *
 * ## 서버 · 등록 · 저장소 · (별개)
 *
 * `binu.module.identity_pub.uploaded.v1` · 는 · 서버에 · 이 · pub · 을 · 업로드
 * 완료했는지 · 여부 · flag. 이 · 파일 · 은 · `.trusted.v1` · 을 · 다룸 · TOFU · 검증.
 * 두 · 키는 · 겹치지 · 않도록 · 별도.
 *
 * ## 저장 정책
 *
 * - Key: `binu.module.identity_pub.trusted.v1`.
 * - Value: 32B Ed25519 pub · hex 문자열 (64 chars).
 * - keychainAccessible: AFTER_FIRST_UNLOCK.
 */

import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';
import * as SecureStore from 'expo-secure-store';

/** SecureStore key · TOFU 캐시. */
const SS_TRUSTED_IDENTITY_PUB_KEY = 'binu.module.identity_pub.trusted.v1';

/** Ed25519 pub · 32B. */
export const MODULE_IDENTITY_PUB_LEN = 32;

/**
 * 저장된 · trusted · identity_pub · Uint8Array 반환. 없으면 · null.
 */
export async function getStoredTrustedIdentityPub(): Promise<Uint8Array | null> {
  const hex = await SecureStore.getItemAsync(SS_TRUSTED_IDENTITY_PUB_KEY);
  if (hex === null) return null;
  if (hex.length !== MODULE_IDENTITY_PUB_LEN * 2) {
    // 손상된 값 · 방어적으로 지우고 · null 반환.
    await SecureStore.deleteItemAsync(SS_TRUSTED_IDENTITY_PUB_KEY);
    return null;
  }
  return hexToBytes(hex);
}

/** identity_pub · SecureStore · 저장. 이미 있으면 · 덮어씀. */
export async function setStoredTrustedIdentityPub(pub: Uint8Array): Promise<void> {
  if (pub.length !== MODULE_IDENTITY_PUB_LEN) {
    throw new Error(`identity_pub must be ${MODULE_IDENTITY_PUB_LEN}B, got ${pub.length}B`);
  }
  const hex = bytesToHex(pub);
  await SecureStore.setItemAsync(SS_TRUSTED_IDENTITY_PUB_KEY, hex, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
  });
}

/** trusted identity_pub · 제거 · (Phase 3 · UX · "믿은 모듈 잊기"). */
export async function clearStoredTrustedIdentityPub(): Promise<void> {
  await SecureStore.deleteItemAsync(SS_TRUSTED_IDENTITY_PUB_KEY);
}

/** 두 · pub · 를 · constant-time · 비교. */
export function identityPubsEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}
