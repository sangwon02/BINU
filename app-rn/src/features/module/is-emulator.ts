/**
 * Android 에뮬레이터 판별.
 *
 * ## WHY
 *
 * 같은 release APK 를 실기기와 에뮬레이터에 함께 설치해 테스트한다. 에뮬레이터는
 * BLE 하드웨어가 아예 없어서 실 BLE 클라이언트로는 스캔이 영영 실패하고 비밀채팅
 * 게이트가 열리지 않는다. 반대로 실기기에서는 mock 으로 빠질 여지를 아예 주면 안
 * 된다 — 하드웨어 보안 모듈이 이 제품의 핵심이라, "모듈 없이 사용" 같은 스위치가
 * 실기기 설정에 노출되면 실수로 켜서 검증이 무의미해질 수 있다.
 *
 * 그래서 이 판별로 **에뮬레이터에서만** mock 전환 UI 를 노출하고, 실기기는 항상
 * 실 BLE 만 타게 한다.
 *
 * ## 판별 근거
 *
 * `expo-device` 는 이 프로젝트에 없고(`expo-constants` 만 있음) `isDevice` 도 제공하지
 * 않으므로, 새 의존성 없이 RN 이 이미 노출하는 `Platform.constants` 를 쓴다.
 * 실측값 (2026-07-26):
 *
 *   에뮬 : fingerprint=google/sdk_gphone64_x86_64/emu64xa:15/...  model=sdk_gphone64_x86_64
 *   실기기: fingerprint=samsung/r11sksx/r11s:16/...               model=SM-S711N
 *
 * ⚠️ 판별 실패 시에는 **실기기 쪽으로 안전하게 기운다**(false 반환) — 잘못해서 실기기에
 * mock 스위치를 띄우는 것보다, 에뮬에서 스위치가 안 보이는 편이 덜 위험하다.
 */

import { Platform } from 'react-native';

/** 에뮬레이터 이미지에서만 등장하는 토큰들. 실기기 fingerprint 와 겹치지 않게 좁게 잡는다. */
const EMULATOR_TOKENS = [
  'generic',
  'sdk_gphone',
  'sdk_google',
  'emulator',
  'goldfish',
  'ranchu',
  'vbox',
  'genymotion',
];

export function isAndroidEmulator(): boolean {
  if (Platform.OS !== 'android') return false;
  // `constants` 는 Android 에서 Fingerprint/Model/Brand 를 제공한다. 타입 정의가
  // 플랫폼별로 갈려서 좁혀 읽는다.
  const c = Platform.constants as Partial<{
    Fingerprint: string;
    Model: string;
    Brand: string;
  }>;
  const haystack = `${c.Fingerprint ?? ''} ${c.Model ?? ''} ${c.Brand ?? ''}`.toLowerCase();
  if (haystack.trim() === '') return false;
  return EMULATOR_TOKENS.some((token) => haystack.includes(token));
}
