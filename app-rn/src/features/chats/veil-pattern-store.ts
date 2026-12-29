import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import { MASTICON_IDS, type MasticonId } from '@/features/chats/veil-masticon';
import { translate, type Translate } from '@/features/i18n/language-store';

/**
 * 가려지는 메시지 디자인 선택 — 기기 로컬 전용 zustand 스토어.
 *
 * '눌러서 보기' · 잠긴 메시지가 내용을 덮을 때 쓰는 무늬를 사용자가 고를 수 있게
 * 한다(마스티콘 9종 중 하나). 대화 상대와 공유할 값이 아니고(내 화면에서만 보인다) 값이 작고 쓰기가
 * 드물어, `tap-to-reveal-store` · `dev-module-toggle` 과 같은 패턴을 따른다:
 * SecureStore 에 문자열 하나, import 시점에 fire-and-forget 복원.
 */

const STORAGE_KEY = 'binu.chats.veil-pattern';

// 무늬 = 마스티콘 9종(2026-10-02). 모자이크 · 점 · 빗금은 2026-09-27 에 지웠다 — 예전에 저장된
// 값은 아래 복원이 모르는 문자열로 보고 버려서 기본값이 된다. 문어는 9종 이전부터 있던
// 값이라 id 를 그대로 둔다(저장된 'octopus' 가 그대로 살아남게).
export const VEIL_PATTERNS = MASTICON_IDS;
export type VeilPatternId = MasticonId;

/** 영어 · 한국어 이름 쌍 — 시안이 색으로만 구분해서 이름도 색이다(문어만 원래 이름). */
const VEIL_PATTERN_NAMES: Record<VeilPatternId, { en: string; ko: string }> = {
  lime: { en: 'Lime', ko: '라임' },
  octopus: { en: 'Octopus', ko: '문어' },
  red: { en: 'Red', ko: '레드' },
  pink: { en: 'Pink', ko: '핑크' },
  cream: { en: 'Cream', ko: '크림' },
  purple: { en: 'Purple', ko: '퍼플' },
  orange: { en: 'Orange', ko: '오렌지' },
  teal: { en: 'Mint', ko: '민트' },
  yellow: { en: 'Yellow', ko: '옐로' },
};

/** 무늬 이름 — 부르는 순간의 표시 언어로. 컴포넌트는 `useT()` 의 `t` 를 넘긴다. */
export function veilPatternLabel(id: VeilPatternId, t: Translate = translate): string {
  const name = VEIL_PATTERN_NAMES[id];
  return t(name.en, name.ko);
}

/**
 * 시트 · 설정 행에 보여줄 이름. `VEIL_PATTERN_LABEL[id]` 로 읽는 호출부가 그대로 쓸 수 있게
 * **읽는 순간** 표시 언어를 고르는 getter 로 둔다 — 모듈을 읽을 때 한 번 정해 버리면 언어를
 * 바꿔도 이름이 안 바뀐다(2026-10-24).
 */
export const VEIL_PATTERN_LABEL: Readonly<Record<VeilPatternId, string>> = Object.defineProperties(
  {} as Record<VeilPatternId, string>,
  Object.fromEntries(
    (Object.keys(VEIL_PATTERN_NAMES) as VeilPatternId[]).map((id) => [
      id,
      { enumerable: true, get: () => veilPatternLabel(id) },
    ]),
  ),
);

// 기본값은 앱 강조색과 같은 라임이다 (2026-10-14 요청 · 예전 기본값은 파란 문어였다).
// 사용자가 직접 고른 값은 SecureStore 에 저장돼 있어 이 변경과 무관하게 그대로 복원된다.
const DEFAULT_PATTERN: VeilPatternId = 'lime';

interface VeilPatternState {
  pattern: VeilPatternId;
  setPattern(pattern: VeilPatternId): void;
}

export const useVeilPatternStore = create<VeilPatternState>((set) => ({
  pattern: DEFAULT_PATTERN,
  setPattern: (pattern) => {
    set({ pattern });
    void SecureStore.setItemAsync(STORAGE_KEY, pattern).catch(() => undefined);
  },
}));

// import 시점 fire-and-forget 복원 — 값이 없거나 알 수 없는 문자열이면 기본값 유지.
void SecureStore.getItemAsync(STORAGE_KEY)
  .then((raw) => {
    if (raw && (VEIL_PATTERNS as readonly string[]).includes(raw)) {
      useVeilPatternStore.setState({ pattern: raw as VeilPatternId });
    }
  })
  .catch(() => undefined);
