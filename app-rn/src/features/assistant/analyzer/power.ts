import * as Battery from 'expo-battery';

/**
 * 저전력 판단 — OS 저전력 모드이거나 배터리 20% 이하면 모델 대신 규칙 엔진으로 돈다(설계 v1.8 4절).
 *
 * 분석기는 판정마다 지금 값을 동기로 읽어야 해서, 리스너로 값을 들고 있다가 `isLowPowerNow()` 로 돌려준다.
 * 배터리 API 가 없는 환경(시뮬레이터 일부 · 테스트)에서는 저전력이 아닌 것으로 본다.
 */

export const LOW_BATTERY = 0.2;

let lowPowerMode = false;
let batteryLevel = 1;
let watching: { remove(): void }[] | null = null;

export function isLowPowerNow(): boolean {
  return lowPowerMode || (batteryLevel >= 0 && batteryLevel <= LOW_BATTERY);
}

/** 앱이 AI 를 처음 쓸 때 한 번 — 여러 번 불러도 리스너는 하나다. */
export async function startPowerWatch(): Promise<void> {
  if (watching) return;
  watching = [];
  try {
    [lowPowerMode, batteryLevel] = await Promise.all([
      Battery.isLowPowerModeEnabledAsync(),
      Battery.getBatteryLevelAsync(),
    ]);
    watching.push(
      Battery.addLowPowerModeListener(({ lowPowerMode: on }) => {
        lowPowerMode = on;
      }),
      Battery.addBatteryLevelListener(({ batteryLevel: level }) => {
        batteryLevel = level;
      }),
    );
  } catch {
    // 배터리 정보를 못 읽으면 저전력이 아닌 것으로 둔다.
  }
}

export function stopPowerWatch(): void {
  // 목(mock) · 일부 플랫폼은 구독 객체가 비어 있다.
  watching?.forEach((s) => s?.remove?.());
  watching = null;
}
