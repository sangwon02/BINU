/**
 * 성공 진동 — 모듈 연결 · 등록처럼 "끝났다" 를 손으로 알려 줄 사건에 쓴다.
 *
 * 진동은 곁들이는 피드백이라 실패가 흐름을 막으면 안 된다. 진동이 없는 기기 · 시뮬레이터에서
 * 던져도 삼키고, 기다리지도 않는다(fire-and-forget).
 */

import * as Haptics from 'expo-haptics';
import { Platform, Vibration } from 'react-native';

/**
 * 진동 길이. iOS 는 길이를 무시하고 시스템 진동(약 400ms)을 한 번 울리므로, 안드로이드도
 * 같은 길이로 맞춰 두 플랫폼이 같은 느낌을 내게 했다.
 *
 * 예전엔 `expo-haptics` 의 success 햅틱을 썼는데, 안드로이드는 세기 20%·24% 로 40ms 씩이라
 * 갤럭시에서 손으로 거의 느껴지지 않았고, iOS 의 Taptic 탭도 "진동" 으로 느끼기엔 약했다.
 */
const SUCCESS_VIBRATION_MS = 400;

/** 안드로이드 짧은 진동 길이 — 손에 "톡" 하고 느껴질 만큼만. */
const LIGHT_VIBRATION_MS = 50;

/**
 * 살짝 진동 — 다른 일을 하는 중이라 시트를 띄우지 않을 때 "됐다" 만 손으로 알린다
 * (2026-11-10 사용자 지시: 자판 · 다른 화면 이용 중이면 진동만 살짝).
 *
 * iOS 는 Taptic 가벼운 탭, 안드로이드는 짧은 진동이다 — 안드로이드의 expo-haptics 는 너무 약해
 * 갤럭시에서 거의 안 느껴졌다(위 주석).
 */
export function hapticLight(): void {
  try {
    if (Platform.OS === 'ios') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
      return;
    }
    Vibration.vibrate(LIGHT_VIBRATION_MS);
  } catch {
    // 진동이 없는 기기 — 피드백 없이 지나간다.
  }
}

export function hapticSuccess(): void {
  try {
    Vibration.vibrate(SUCCESS_VIBRATION_MS);
  } catch {
    // 진동이 없는 기기 — 피드백 없이 지나간다.
  }
}

/**
 * 경고 진동 — 보안 파일 · 민감정보가 초안에 걸렸을 때 초안당 한 번(설계 §5: `expo-haptics` Warning).
 * 모듈 연결의 400ms 진동과 섞이지 않게 다른 무늬를 쓴다. 안드로이드에서 약하게 느껴지면 실기기로 다시 정한다.
 */
export function hapticWarning(): void {
  try {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined);
  } catch {
    // 진동이 없는 기기 — 피드백 없이 지나간다.
  }
}
