/**
 * Option B · 신뢰 모듈의 **BLE 장치 식별자** 저장소 — 대기 연결용.
 *
 * ## 무엇을 푸는가
 *
 * 앱이 스캔하지 않아도, 전에 연결한 주변기기에 연결 요청을 걸어 두면 OS(블루투스
 * 컨트롤러)가 그 기기의 광고를 기다렸다가 곧바로 연결한다 — iOS 는 CoreBluetooth 연결 요청,
 * 안드로이드는 autoConnect 연결이고 둘 다 시간 제한이 없다. AirPods 같은 액세서리가 다시 붙는
 * 방식이고, 앱이 스캔을 켜 두는 것과 달리 배터리를 거의 쓰지 않는다. 그 요청에 넣을 식별자를
 * 여기 둔다.
 *
 * 식별자는 iOS 에서는 폰마다 정해지는 UUID, 안드로이드에서는 MAC 주소다. 같은 모듈에 대해서는
 * 유지된다(모듈은 재부팅해도 같은 static 주소로 광고한다). 안드로이드는 블루투스 스택이 그
 * 주소를 이번 켜짐 동안 본 적이 있어야 대기 연결이 붙는다 — `android-link-cache.ts`.
 *
 * ## 힌트일 뿐이다 — 인증이 아니다
 *
 * 이 식별자로 붙은 장치도 다른 경로와 똑같이 상호 인증과 TOFU 앵커 대조를 거친다.
 *
 * ## 앵커에 묶는다
 *
 * 식별자를 **어느 fingerprint 앵커의 모듈에서 얻었는지**까지 저장한다. 앵커가 바뀌거나
 * 지워지면(모듈 교체 · 초기화 · 로그아웃) 맞지 않아 자동으로 무시된다.
 *
 * ## 실패해도 연결은 막지 않는다
 *
 * 읽기·쓰기 오류는 삼킨다. 식별자가 없으면 스캔으로 찾을 뿐이다.
 *
 * - Key: `binu.module.known_device.v1`
 * - Value: `<fingerprint hex 32자>|<장치 식별자>`
 */

import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';
import * as SecureStore from 'expo-secure-store';

import { fingerprintsEqual, MODULE_FINGERPRINT_LEN } from './module-fingerprint-store';

const SS_KNOWN_DEVICE_KEY = 'binu.module.known_device.v1';

/** 저장된 장치 식별자와, 그 식별자를 얻은 모듈의 fingerprint 앵커. */
export interface KnownDevice {
  fingerprint: Uint8Array;
  deviceId: string;
}

const FP_HEX_RE = /^[0-9a-f]{32}$/;
/** 장치 식별자로 받아 줄 글자 — iOS UUID · 안드로이드 MAC 모두 들어간다. */
const DEVICE_ID_RE = /^[0-9A-Za-z:-]{1,64}$/;

/** 저장된 식별자를 읽는다. 없거나 손상됐거나 읽기에 실패하면 null. */
export async function getStoredKnownDevice(): Promise<KnownDevice | null> {
  let raw: string | null;
  try {
    raw = await SecureStore.getItemAsync(SS_KNOWN_DEVICE_KEY);
  } catch (err) {
    console.warn('[option-b] known device · 읽기 실패 · 스캔으로 찾는다', err);
    return null;
  }
  if (raw === null) return null;
  const sep = raw.indexOf('|');
  const fpHex = sep < 0 ? '' : raw.slice(0, sep);
  const deviceId = sep < 0 ? '' : raw.slice(sep + 1);
  if (
    fpHex.length !== MODULE_FINGERPRINT_LEN * 2 ||
    !FP_HEX_RE.test(fpHex) ||
    !DEVICE_ID_RE.test(deviceId)
  ) {
    await clearStoredKnownDevice();
    return null;
  }
  return { fingerprint: hexToBytes(fpHex), deviceId };
}

/** 앵커 `fingerprint` 의 모듈이 `deviceId` 로 붙었다고 남긴다. 실패는 삼킨다. */
export async function setStoredKnownDevice(
  fingerprint: Uint8Array,
  deviceId: string,
): Promise<void> {
  if (fingerprint.length !== MODULE_FINGERPRINT_LEN || !DEVICE_ID_RE.test(deviceId)) {
    console.warn('[option-b] known device · 형식 불일치 · 저장 생략');
    return;
  }
  try {
    await SecureStore.setItemAsync(SS_KNOWN_DEVICE_KEY, `${bytesToHex(fingerprint)}|${deviceId}`, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    });
  } catch (err) {
    console.warn('[option-b] known device · 저장 실패 · 다음 재연결도 스캔으로 찾는다', err);
  }
}

/** 식별자를 지운다. 실패는 삼킨다 (앵커에 묶여 있어 남아도 무해하다). */
export async function clearStoredKnownDevice(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(SS_KNOWN_DEVICE_KEY);
  } catch (err) {
    console.warn('[option-b] known device · 삭제 실패 (앵커가 바뀌면 자동 무시됨)', err);
  }
}

/** 현재 앵커의 모듈에서 얻은 식별자만 돌려준다. 다른 앵커의 것이면 null. */
export function knownDeviceForAnchor(
  record: KnownDevice | null,
  anchorFingerprint: Uint8Array | null,
): string | null {
  if (record === null || anchorFingerprint === null) return null;
  if (!fingerprintsEqual(record.fingerprint, anchorFingerprint)) return null;
  return record.deviceId;
}
