import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import * as SecureStore from 'expo-secure-store';

import { randomBytes } from '@/crypto/normal/primitives/random';

/**
 * 용어 해시 솔트 — 설치마다 16바이트 난수, 보안 저장소에만(규격 2절). 계정이 아니라 기기 것이다:
 * 계정마다 저장한 정책은 `saltId` 로 이 솔트에 묶인다. 전체 삭제 때 지운다.
 * 다른 기기로 옮겨 가지 않게 THIS_DEVICE_ONLY — 백업에서 되살린 정책은 솔트가 달라 버려진다.
 */

export const POLICY_SALT_KEY = 'binu.policy.salt';
const SALT_BYTES = 16;
const SALT_HEX = /^[0-9a-f]{32}$/;
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

/** 만드는 중인 솔트 — 겹쳐 부르면 같은 것을 기다린다(둘이 따로 만들면 먼저 쓴 해시가 틀어진다). */
let creating: Promise<Uint8Array> | null = null;

export async function loadPolicySalt(): Promise<Uint8Array | null> {
  const hex = await SecureStore.getItemAsync(POLICY_SALT_KEY, OPTIONS);
  return hex !== null && SALT_HEX.test(hex) ? hexToBytes(hex) : null;
}

export function getOrCreatePolicySalt(): Promise<Uint8Array> {
  creating ??= (async () => {
    const existing = await loadPolicySalt();
    if (existing !== null) return existing;
    const salt = randomBytes(SALT_BYTES);
    await SecureStore.setItemAsync(POLICY_SALT_KEY, bytesToHex(salt), OPTIONS);
    return salt;
  })().finally(() => {
    creating = null;
  });
  return creating;
}

export async function deletePolicySalt(): Promise<void> {
  await SecureStore.deleteItemAsync(POLICY_SALT_KEY, OPTIONS);
}
