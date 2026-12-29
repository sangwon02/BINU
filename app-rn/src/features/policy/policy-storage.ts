import { bytesToHex } from '@noble/hashes/utils.js';
import * as SecureStore from 'expo-secure-store';
import { createMMKV } from 'react-native-mmkv';

import { randomBytes } from '@/crypto/normal/primitives/random';

/**
 * 가져온 보안 파일(컴파일한 정책) 저장소 — 계정마다 한 건, 암호화한 MMKV.
 *
 * SecureStore 가 아닌 이유: 카드 100장 + 벡터(≈115KB)라 값 하나 2KB 한도를 넘는다. 대신 MMKV 를
 * AES-256 으로 잠그고, 그 열쇠(16바이트 난수의 16진 32자 = 32바이트)만 SecureStore 에 둔다.
 * 원본 파일과 평문 용어는 애초에 여기 오지 않는다(`compile.ts`).
 */

export const POLICY_STORAGE_KEY_NAME = 'binu.policy.storage-key';
const MMKV_ID = 'binu.policy';
const KEY_HEX = /^[0-9a-f]{32}$/;
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

type PolicyMmkv = ReturnType<typeof createMMKV>;

// 핸들을 붙들어 둔다 — 열쇠를 SecureStore 에서 읽느라 여는 데 await 가 들고, 매번 열 이유도 없다.
let handle: PolicyMmkv | null = null;
let opening: Promise<PolicyMmkv> | null = null;

async function storageKey(): Promise<string> {
  const existing = await SecureStore.getItemAsync(POLICY_STORAGE_KEY_NAME, OPTIONS);
  if (existing !== null && KEY_HEX.test(existing)) return existing;
  const created = bytesToHex(randomBytes(16));
  await SecureStore.setItemAsync(POLICY_STORAGE_KEY_NAME, created, OPTIONS);
  return created;
}

function openPolicyStorage(): Promise<PolicyMmkv> {
  if (handle !== null) return Promise.resolve(handle);
  opening ??= (async () => {
    const encryptionKey = await storageKey();
    handle = createMMKV({ id: MMKV_ID, encryptionKey, encryptionType: 'AES-256' });
    return handle;
  })().finally(() => {
    opening = null;
  });
  return opening;
}

function recordKey(account: string): string {
  return `policy.v1.${account}`;
}

export async function readPolicyJson(account: string): Promise<string | null> {
  const storage = await openPolicyStorage();
  return storage.getString(recordKey(account)) ?? null;
}

export async function writePolicyJson(account: string, json: string): Promise<void> {
  const storage = await openPolicyStorage();
  storage.set(recordKey(account), json);
}

export async function removePolicyJson(account: string): Promise<void> {
  const storage = await openPolicyStorage();
  storage.remove(recordKey(account));
}

/** 전체 삭제 — 모든 계정의 정책 + 열쇠. 다음에 쓰면 새 열쇠로 새로 연다. */
export async function clearPolicyStorage(): Promise<void> {
  const storage = await openPolicyStorage();
  storage.clearAll();
  handle = null;
  await SecureStore.deleteItemAsync(POLICY_STORAGE_KEY_NAME, OPTIONS);
}

export function __resetPolicyStorageForTests(): void {
  handle = null;
  opening = null;
}
