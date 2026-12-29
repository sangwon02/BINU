/**
 * 로그인 · 시점 · 자기 · Device row · 서버 · 등록 · one-shot.
 *
 * ## 왜 필요
 *
 * 서버 · `POST /conversations/direct` · type=secret · 상대방 · Device row · 존재 여부 ·
 * 확인 후 · 없으면 · 404 "상대방이 · 모듈 · 등록 · 안 함". 즉 · **양쪽 · 모두** · Device
 * 등록 · 완료 · 상태에서만 · 비밀 채팅 방 · 생성 · 가능. 이 등록 · 로그인 · 첫 · 부팅 시
 * · 한 번만 · 하면 · 서버 · idempotent · upsert · 안전.
 *
 * ## 이전 배선의 문제
 *
 * `SoftwareModuleSession.connect()` · 가 · 아래 · 3가지 · 를 · 한꺼번에 · 실행:
 *   1. host ECIES 키 생성 · SecureStore 저장
 *   2. `registerDeviceKey()` · POST /devices/register
 *   3. `startModuleHeartbeat()` · 15초 · WS heartbeat 시작
 *
 * Option B · 는 · BLE Char 6 · Liveness Ping (SessionAEAD · 4초 · 주기) · 이 · 실 하드웨어
 * · 상태 · 반영 · 하므로 · 서버 heartbeat 필요 없음. 기존 · WS heartbeat 는 · 옛 · K_A/K_B
 * · module_off_users · 서버 상태 · 관리용 · Option B 는 · 이 · 상태 · 안 씀.
 *
 * 또한 · `SoftwareModuleSession.connect()` · 는 · `setEnabled(true)` · 등 · module store
 * · 상태 · 강제 조작 · UI · "연결됨" · 거짓말 · 원인 · (`feedback_ui_honesty_over_fake`).
 *
 * ## 새 배선
 *
 * 이 파일 · 는 · 순수 · Device 등록 · 만 · 담당:
 *   - host ECIES 키 · 없으면 · 생성 (SecureStore · 재부팅 · 유지)
 *   - 서버 · POST /devices/register · 호출 · idempotent
 *   - **module store · 조작 없음** · **heartbeat 시작 안 함**
 *
 * 성공 · SecureStore · dedupe 마커 · 저장 · 같은 · 부팅 · 중 · 여러 번 · 호출 · 서버 · 왕복
 * · skip. 다음 · 부팅 · 재실행 (idempotent · 서버 · 200 OK).
 *
 * Phase 3 · Full native · 이관 · 시 · 이 파일 · 폐기 · 실 하드웨어 · Device 등록 (module
 * 이 · 자기 · pub · 서버에 · attest) · 로 · 교체.
 */

import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';
import { p256 } from '@noble/curves/nist.js';
import * as SecureStore from 'expo-secure-store';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { deviceRegisterRequestSchema, deviceRegisterResponseSchema } from '@/api/schemas/devices';
import { toBase64 } from '@/crypto/encoding';
import { spkiFromUncompressedPoint } from '@/crypto/public-key-crypto';

import { getOrCreateDeviceId } from './ble/module-binding';
import { getModuleIdentity, moduleFingerprint } from './ble/module-identity';

/** SecureStore · host ECIES · privkey · hex. `SoftwareModuleSession` · 와 · 공유. */
const SOFT_ENC_KEY = 'binu.softmodule.enc.privkey.hex';

/** SecureStore · 마지막 · 등록 · 사용자 · 마커. 같은 · 부팅 · 재요청 · 방지. */
const SS_LAST_REGISTERED_USER = 'binu.device.registered.user.v1';

async function ensureHostEncKey(): Promise<{ point: Uint8Array; fingerprint: string }> {
  let hex = await SecureStore.getItemAsync(SOFT_ENC_KEY);
  if (hex === null) {
    hex = bytesToHex(p256.utils.randomSecretKey());
    await SecureStore.setItemAsync(SOFT_ENC_KEY, hex);
  }
  const priv = hexToBytes(hex);
  const point = p256.getPublicKey(priv, false); // 65B uncompressed SEC1
  priv.fill(0);
  const fingerprint = moduleFingerprint(point);
  return { point, fingerprint };
}

/**
 * 로그인 · 첫 · 부팅 · one-shot · Device 등록. 같은 · 사용자 · 재요청 · SecureStore ·
 * 마커 · hit · 서버 · 왕복 · skip. 실패 · throw · caller · 재시도 · 정책 · 결정.
 */
export async function registerModuleDeviceOnce(username: string): Promise<void> {
  if (username.length === 0) return;

  // 같은 · 부팅 · 중 · 재요청 · skip. 다른 · 사용자 · 재로그인 · 마커 · 갱신 · 서버 ·
  // 왕복 · 재실행 (fresh · signOut · cleanup · 이미 · SecureStore · 클리어).
  const lastRegistered = await SecureStore.getItemAsync(SS_LAST_REGISTERED_USER);
  if (lastRegistered === username) {
    if (__DEV__) {
      console.log('[device-register] cache hit · 이미 · 등록됨 · skip', username);
    }
    return;
  }

  const { point, fingerprint } = await ensureHostEncKey();
  const encPublicKeyB64 = toBase64(spkiFromUncompressedPoint(point));
  const deviceId = await getOrCreateDeviceId();
  const identity = await getModuleIdentity();
  const phoneBindingPublicKeyHex = bytesToHex(identity.spkiDer);

  await apiClient.request(endpoints.devicesRegister, {
    method: 'POST',
    body: deviceRegisterRequestSchema.parse({
      device_name: 'BINU 소프트웨어 모듈 (테스트)',
      device_enc_public_key: encPublicKeyB64,
      phone_binding_public_key: phoneBindingPublicKeyHex,
      device_id: deviceId,
      module_id: fingerprint,
      module_public_key_fingerprint: fingerprint,
    }),
    schema: deviceRegisterResponseSchema,
  });

  await SecureStore.setItemAsync(SS_LAST_REGISTERED_USER, username);
  if (__DEV__) {
    console.log('[device-register] ✅ POST /devices/register · 성공', username);
  }
}

/**
 * signOut · cleanup · 시 · 호출. 다음 · 재로그인 · Device · 재등록 · 유도.
 */
export async function clearDeviceRegisteredMarker(): Promise<void> {
  await SecureStore.deleteItemAsync(SS_LAST_REGISTERED_USER);
}
