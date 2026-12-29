/**
 * Option B · 재연결용 **모듈 번호 힌트** 저장소.
 *
 * ## 무엇을 푸는가
 *
 * 일반 재연결 스캔은 1.2초 동안 광고를 모아 신호가 가장 센 모듈을 골랐다. 앱이
 * 광고만 보고는 어느 것이 내 모듈인지 몰랐기 때문이다. 그래서 내 모듈이 30ms 만에
 * 잡혀도 창이 닫힐 때까지 기다렸다.
 *
 * 내 모듈의 번호(광고 제조사 데이터의 4B · `module-serial.ts`)를 기억해 두면, 그
 * 번호의 광고를 처음 본 순간 바로 연결할 수 있다.
 *
 * ## 힌트일 뿐이다 — 인증이 아니다
 *
 * 번호는 비밀이 아니고 광고에는 서명이 없어 위조할 수 있다. 이 값은 **어느 후보를
 * 먼저 시도할지**만 정한다. 내 모듈인지는 여전히 0x10/0x11 상호 인증과 TOFU 앵커
 * (fingerprint · identity_pub)가 판정한다. 위조 광고에 먼저 붙어도 앵커 불일치로
 * 건너뛰고 다음 후보로 간다 — 신호 세기로 고르던 때와 같은 결과다.
 *
 * ## 앵커에 묶는다
 *
 * 번호를 **어느 fingerprint 앵커의 모듈에서 보았는지**까지 함께 저장한다. 앵커가
 * 바뀌거나 지워지면(모듈 교체 · 초기화 · 인수 · 로그아웃) 저장된 앵커와 맞지 않아
 * 힌트는 자동으로 무시된다. 앵커를 지우는 경로가 힌트 삭제를 빠뜨려도 엉뚱한 번호를
 * 우선하는 일이 없다.
 *
 * ## 실패해도 연결은 막지 않는다
 *
 * 읽기·쓰기 오류는 삼키고 null 로 돌린다. 힌트가 없으면 예전 경로(신호 세기)로
 * 돌아갈 뿐이라, 이 저장소 때문에 연결이 실패해서는 안 된다.
 *
 * ## 저장 정책
 *
 * - Key: `binu.module.serial_hint.v1`.
 * - Value: `<fingerprint hex 32자>:<serial hex 8자>`.
 * - keychainAccessible: AFTER_FIRST_UNLOCK (다른 앵커 항목과 동일).
 */

import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';
import * as SecureStore from 'expo-secure-store';

import { fingerprintsEqual, MODULE_FINGERPRINT_LEN } from './module-fingerprint-store';
import { SERIAL_BIN_LEN } from './module-serial';

/** SecureStore key · v1 스키마. */
const SS_SERIAL_HINT_KEY = 'binu.module.serial_hint.v1';

/** 저장된 힌트 — 번호와, 그 번호를 본 모듈의 fingerprint 앵커. */
export interface SerialHint {
  fingerprint: Uint8Array;
  serial: Uint8Array;
}

const HEX_RE = /^[0-9a-f]+$/;

/** 저장된 힌트를 읽는다. 없거나 손상됐거나 읽기에 실패하면 null. */
export async function getStoredSerialHint(): Promise<SerialHint | null> {
  let raw: string | null;
  try {
    raw = await SecureStore.getItemAsync(SS_SERIAL_HINT_KEY);
  } catch (err) {
    console.warn('[option-b] serial hint · 읽기 실패 · 힌트 없이 진행', err);
    return null;
  }
  if (raw === null) return null;

  const [fpHex, serialHex, ...rest] = raw.split(':');
  const valid =
    rest.length === 0 &&
    fpHex !== undefined &&
    serialHex !== undefined &&
    fpHex.length === MODULE_FINGERPRINT_LEN * 2 &&
    serialHex.length === SERIAL_BIN_LEN * 2 &&
    HEX_RE.test(fpHex) &&
    HEX_RE.test(serialHex);
  if (!valid) {
    // 손상된 값 — 지우고 힌트 없이 진행한다 (다음 연결 성공 때 다시 저장된다).
    await clearStoredSerialHint();
    return null;
  }
  const serial = hexToBytes(serialHex);
  // 번호 0 은 펌웨어가 번호 계산에 실패했다는 뜻이다 (`serialFromManufacturerData`).
  if (serial.every((b) => b === 0)) return null;
  return { fingerprint: hexToBytes(fpHex), serial };
}

/** 앵커 `fingerprint` 의 모듈이 광고한 번호 `serial` 을 저장한다. 실패는 삼킨다. */
export async function setStoredSerialHint(
  fingerprint: Uint8Array,
  serial: Uint8Array,
): Promise<void> {
  if (fingerprint.length !== MODULE_FINGERPRINT_LEN || serial.length !== SERIAL_BIN_LEN) {
    console.warn(
      `[option-b] serial hint · 길이 불일치 · 저장 생략 (fp=${fingerprint.length}B · serial=${serial.length}B)`,
    );
    return;
  }
  try {
    await SecureStore.setItemAsync(
      SS_SERIAL_HINT_KEY,
      `${bytesToHex(fingerprint)}:${bytesToHex(serial)}`,
      { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK },
    );
  } catch (err) {
    console.warn('[option-b] serial hint · 저장 실패 · 다음 연결도 신호 세기로 고른다', err);
  }
}

/** 힌트를 지운다. 실패는 삼킨다 (앵커에 묶여 있어 남아도 무해하다). */
export async function clearStoredSerialHint(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(SS_SERIAL_HINT_KEY);
  } catch (err) {
    console.warn('[option-b] serial hint · 삭제 실패 (앵커가 바뀌면 자동 무시됨)', err);
  }
}

/**
 * 현재 앵커에 해당하는 번호만 돌려준다.
 *
 * 힌트가 다른 앵커의 것이면(모듈을 바꿨거나 앵커를 지웠다) null — 그 번호를 우선하면
 * 지금 신뢰하지 않는 모듈부터 시도하게 된다.
 */
export function serialHintForAnchor(
  hint: SerialHint | null,
  anchorFingerprint: Uint8Array | null,
): Uint8Array | null {
  if (hint === null || anchorFingerprint === null) return null;
  if (!fingerprintsEqual(hint.fingerprint, anchorFingerprint)) return null;
  return hint.serial;
}
