/**
 * Option B · 모듈 identity_pub · one-shot 부트스트랩 등록 · Phase 2.
 *
 * ## 목적
 *
 * 부팅 시 · Option B 모듈 · `ready` 상태가 되면 · 자기 모듈의 Ed25519 identity_pub
 * (32B) 을 서버 `/module_identity/register` 에 upsert. 이후 상대 폰들이 GET 으로
 * 조회해서 · K_author 원거리 릴레이 (KAUTHOR_ACCEPT) 서명 검증에 사용한다.
 *
 * ## 캐시 정책
 *
 * BLE + 네트워크 왕복은 매 부팅마다 필요 없다. SecureStore 에 마지막 업로드한 hex
 * 값을 저장 · 같은 값이면 · BLE 요청 · 네트워크 요청 · 둘 다 스킵. pub 값 자체는
 * 공개값 (16B fingerprint 와 동급) 이지만 · SecureStore 통일 · TOFU 정책과 · 같은
 * 라이프사이클 · 관리 편의.
 *
 * ## 오류 정책
 *
 * 앱 부트에 · 영향 주지 않도록 · 실패는 · `console.warn` · 삼킴. 다음 부팅에서 ·
 * 캐시 miss 로 · 재시도. 이 파이프라인이 · 실패해도 · 자기 로컬 방 · 사용에는
 * 지장 없음 (KAUTHOR_ACCEPT 는 상대측 폰이 · 서버에서 · 자기 pub 을 · 조회해야
 * 유용하다).
 */

import * as SecureStore from 'expo-secure-store';
import { bytesToHex } from '@noble/ciphers/utils.js';

import { registerModuleIdentityPub } from './module-identity-api';
import type { SecretModuleClient } from './secret-module-client';

/** SecureStore key · v1 스키마 (별도 · TOFU fingerprint 와 · 충돌 방지). */
const SS_LAST_UPLOADED_MODULE_IDENTITY_PUB_HEX = 'binu.module.identity_pub.uploaded.v1';

/**
 * 모듈에서 · BLE (op 0x33) · identity_pub 획득 · 캐시 miss 면 · 서버 등록.
 *
 * @param client · Option B · secret module client (ready 상태 전제).
 * @returns · true · 실제 · 서버 · 등록 수행 · false · 캐시 hit · 스킵.
 */
export async function ensureModuleIdentityRegistered(client: SecretModuleClient): Promise<boolean> {
  let pub: Uint8Array;
  try {
    pub = await client.getModuleIdentityPub();
  } catch (err) {
    console.warn('[option-b] module identity · BLE fetch failed · skip', err);
    return false;
  }
  if (pub.length !== 32) {
    console.warn(`[option-b] module identity · unexpected length=${pub.length} · skip`);
    return false;
  }

  const currentHex = bytesToHex(pub);
  let cachedHex: string | null = null;
  try {
    cachedHex = await SecureStore.getItemAsync(SS_LAST_UPLOADED_MODULE_IDENTITY_PUB_HEX);
  } catch (err) {
    console.warn('[option-b] module identity · SecureStore read failed', err);
    cachedHex = null;
  }
  if (cachedHex === currentHex) {
    return false; // 이미 · 서버에 · 같은 값 · 등록 · 됐다고 · 판단 · 스킵.
  }

  try {
    await registerModuleIdentityPub(pub);
  } catch (err) {
    console.warn('[option-b] module identity · server register failed', err);
    return false;
  }

  try {
    await SecureStore.setItemAsync(SS_LAST_UPLOADED_MODULE_IDENTITY_PUB_HEX, currentHex, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    });
  } catch (err) {
    // 캐시 실패 · 다음 부팅에 · 재등록 · 부작용 없음.
    console.warn('[option-b] module identity · SecureStore write failed', err);
  }
  console.log('[option-b] module identity · registered (32B pub)');
  return true;
}

/**
 * 캐시된 · "마지막 · 업로드한 · pub hex" · 를 · 삭제. 모듈 교체 · TOFU 초기화 등
 * 재부팅 · 첫 · ready · 이후 · 강제 · 재등록 필요할 때 · 호출.
 */
export async function clearUploadedModuleIdentityCache(): Promise<void> {
  await SecureStore.deleteItemAsync(SS_LAST_UPLOADED_MODULE_IDENTITY_PUB_HEX);
}

/**
 * 이 기기에서 내 모듈을 등록한 적이 있나 — 마지막으로 올린 identity_pub 가 남아 있으면 그렇다. 일반 채팅 모듈
 * 보호(2026-11-01 · UI 방식)가 "모듈을 등록하면 내 글을 보호 표시로 보낸다" 를 정하는 데 쓴다. 모듈 초기화 ·
 * 로그아웃 때 지워진다({@link clearUploadedModuleIdentityCache}).
 */
export async function hasUploadedModuleIdentity(): Promise<boolean> {
  try {
    const hex = await SecureStore.getItemAsync(SS_LAST_UPLOADED_MODULE_IDENTITY_PUB_HEX);
    return typeof hex === 'string' && hex.length > 0;
  } catch {
    return false;
  }
}
