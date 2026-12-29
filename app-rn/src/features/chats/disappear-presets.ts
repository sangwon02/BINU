import { translate } from '@/features/i18n/language-store';

/**
 * 펑 메시지 타이머 프리셋 — 순수 로직.
 *
 * 컴포저의 ⏱ 버튼이 고르는 값들이다. **메시지 단위** 설정이라, 고른 값은 다음에 보내는
 * 한 통에만 붙고 보내고 나면 0 으로 돌아간다(방 전체 기본값이 아니다 — 그 항목은
 * 2026-08-14 에 방 설정에서 내렸다).
 */

/**
 * 0 = 끔. 나머지는 ⏱ 버튼이 도는 값들(초).
 *
 * 2026-09-29 목업: 누를 때마다 3초 → 10초 → 30초 → 60초 → 끔(OFF) 순으로 돈다. (예전엔
 * 3초 · 5초 · 1분 · 3분 · 5분 팝오버였다.) 방 설정 쪽 `DISAPPEAR_PRESETS_SEC` 과 같은 값이라
 * 방 정책의 기본 시간도 이제 버튼에 그대로 올라온다.
 */
export type DisappearPreset = 0 | 3 | 10 | 30 | 60;

/** 도는 순서. 끔은 여기 없다 — 60초 다음이 끔이다(`nextDisappearPreset`). */
export const DISAPPEAR_PRESETS: readonly DisappearPreset[] = [3, 10, 30, 60];

const ALL: DisappearPreset[] = [0, ...DISAPPEAR_PRESETS];

/**
 * 임의의 초 → 프리셋. 목록에 없는 값은 **끔**으로 본다. 가까운 값에 맞추면 사용자가
 * 고른 적 없는 시간에 메시지가 사라진다.
 */
export function toDisappearPreset(seconds: number): DisappearPreset {
  return ALL.includes(seconds as DisappearPreset) ? (seconds as DisappearPreset) : 0;
}

/** 버튼을 한 번 누른 뒤의 값 — 끔 → 3 → 10 → 30 → 60 → 끔. */
export function nextDisappearPreset(current: DisappearPreset): DisappearPreset {
  const i = ALL.indexOf(current);
  return ALL[(i + 1) % ALL.length] ?? 0;
}

/** 스크린리더용 표기. */
export function disappearPresetLabel(preset: DisappearPreset): string {
  if (preset === 0) return translate('Off', '끔');
  return translate(`${preset} seconds`, `${preset}초`);
}

/** ⏱ 옆에 적히는 짧은 표기 — 목업처럼 숫자만(초). */
export function disappearPresetBadge(preset: DisappearPreset): string {
  if (preset === 0) return '';
  return String(preset);
}
