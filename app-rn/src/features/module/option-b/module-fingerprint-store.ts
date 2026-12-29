/**
 * Option B · 모듈 TOFU · pairing_fingerprint 저장소.
 *
 * ## TOFU (Trust On First Use) 개요
 *
 * BINU 모듈은 최초 부팅 시 TRNG 로 16B `pairing_fingerprint` 를 생성해 NVS 에
 * 저장하고, Mutual Auth Init (op 0x10) 응답의 뒤 16B 로 반환한다. 이 값은 그
 * 모듈의 고유 식별자 (공개해도 안전). 앱은 최초 페어링 시 이 값을 SecureStore
 * 에 저장하고, 이후 모든 스캔에서 저장된 값과 일치하는 모듈에만 연결한다.
 *
 * ## 왜 TOFU 인가
 *
 * 근처에서 다른 사용자의 BINU 모듈이 광고 중일 때, 앱이 실수로 그 모듈에
 * 연결하는 사고를 방지. 최초 페어링은 "믿는다" (사용자가 자기 모듈이 근처에
 * 있는 상태로 페어링 개시했다고 가정), 이후로는 fingerprint 로 강제.
 *
 * ## 저장 정책
 *
 * - Key: `binu.module.fingerprint.v1` (v1 스키마, 향후 변경 시 v2 migration).
 * - Value: 16B pairing_fingerprint 를 hex 문자열 (32 chars) 로 인코딩.
 * - keychainAccessible: AFTER_FIRST_UNLOCK (재부팅 후 최초 unlock 이후 접근
 *   가능, 다른 SecureStore 항목과 동일 정책).
 * - App 삭제 시 SecureStore 도 wipe → fresh TOFU (허용 · 사용자가 명시적으로
 *   앱 데이터 지운 상황).
 *
 * ## 보안 노트
 *
 * - fingerprint 는 공개 식별자 (BLE 광고에 노출 가능) 이지만 로그에는 남기지
 *   않음 · zero-knowledge 원칙 · 필요 없는 정보 유출 최소화.
 * - 이 저장소는 identity 확인 용이지 · 비밀키가 아님. 유출돼도 · 그 모듈에
 *   연결할 수 있게 되는 것이지 · 복호화 등에는 무관.
 */

import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';
import * as SecureStore from 'expo-secure-store';

/** SecureStore key · v1 스키마. */
const SS_MODULE_FINGERPRINT_KEY = 'binu.module.fingerprint.v1';

/** pairing_fingerprint 길이 · 16B (firmware `BINU_OB_PAIRING_FP_LEN`). */
export const MODULE_FINGERPRINT_LEN = 16;

/**
 * 저장된 pairing_fingerprint 를 · Uint8Array 로 반환. 저장된 값이 없으면 null.
 *
 * @throws Error · SecureStore 값이 · 손상 (hex 길이 불일치) · 된 경우.
 */
export async function getStoredFingerprint(): Promise<Uint8Array | null> {
  const hex = await SecureStore.getItemAsync(SS_MODULE_FINGERPRINT_KEY);
  if (hex === null) return null;
  if (hex.length !== MODULE_FINGERPRINT_LEN * 2) {
    // 손상된 값 · 방어적으로 지우고 · null 반환 (TOFU 처음부터 재시작).
    await SecureStore.deleteItemAsync(SS_MODULE_FINGERPRINT_KEY);
    return null;
  }
  return hexToBytes(hex);
}

/**
 * pairing_fingerprint 를 · SecureStore 에 저장. 이미 값이 있으면 · 덮어씀
 * (호출자가 · TOFU 정책상 · 언제 저장할지 · 결정).
 */
export async function setStoredFingerprint(fingerprint: Uint8Array): Promise<void> {
  if (fingerprint.length !== MODULE_FINGERPRINT_LEN) {
    throw new Error(
      `module fingerprint must be ${MODULE_FINGERPRINT_LEN}B, got ${fingerprint.length}B`,
    );
  }
  const hex = bytesToHex(fingerprint);
  await SecureStore.setItemAsync(SS_MODULE_FINGERPRINT_KEY, hex, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
  });
}

/**
 * 저장된 pairing_fingerprint 를 · 제거. 이후 다음 페어링이 · 새 TOFU 로 시작.
 *
 * Phase 3 · UX · "믿은 모듈 잊기" · 버튼에서 호출 예정. 테스트도 이 함수로
 * 상태 리셋.
 */
export async function clearStoredFingerprint(): Promise<void> {
  await SecureStore.deleteItemAsync(SS_MODULE_FINGERPRINT_KEY);
}

/**
 * 두 fingerprint 를 · 상수시간 비교. 어차피 공개 식별자이지만 · 크립토 위생상
 * timing-safe 로 · 통일.
 */
export function fingerprintsEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}
