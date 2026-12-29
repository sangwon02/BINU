import * as SecureStore from 'expo-secure-store';
import { useCallback } from 'react';
import { create } from 'zustand';

/**
 * 앱 표시 언어 — 기기 로컬 전용 zustand 스토어 (2026-10-23, 설정 탭 "Language").
 *
 * 규칙: Michroma(`fontFamily.display`) 로 그리는 글자는 한글 글리프가 없어서 언어와
 * 무관하게 영어로 둔다. 친구 목록의 BINU · 채팅의 CHAT 워드마크도 마찬가지다. 그 밖의
 * Pretendard 글자만 이 값에 따라 영어/한국어로 바뀐다.
 *
 * `veil-pattern-store` 와 같은 패턴: SecureStore 에 문자열 하나, import 시점에
 * fire-and-forget 복원.
 *
 * 기본값은 한국어다. 처음 설치한 사람은 회원가입부터 한국어로 본다. 값은 설정에서 직접 고를
 * 때만 저장되므로, 영어를 고른 사람은 그대로 영어다. 아직 고른 적이 없는 기존 사용자는
 * 업데이트하면 한국어로 바뀐다.
 */

const STORAGE_KEY = 'binu.app.language';

export const APP_LANGUAGES = ['en', 'ko'] as const;
export type AppLanguage = (typeof APP_LANGUAGES)[number];

/** 언어 선택 시트 · 설정 행에 보여줄 이름 — 각 언어를 그 언어로 적는다. */
export const APP_LANGUAGE_LABEL: Record<AppLanguage, string> = {
  en: 'English',
  ko: '한국어',
};

const DEFAULT_LANGUAGE: AppLanguage = 'ko';

interface LanguageState {
  language: AppLanguage;
  setLanguage(language: AppLanguage): void;
}

export const useLanguageStore = create<LanguageState>((set) => ({
  language: DEFAULT_LANGUAGE,
  setLanguage: (language) => {
    set({ language });
    void SecureStore.setItemAsync(STORAGE_KEY, language).catch(() => undefined);
  },
}));

// import 시점 fire-and-forget 복원 — 값이 없거나 알 수 없는 문자열이면 기본값 유지.
void SecureStore.getItemAsync(STORAGE_KEY)
  .then((raw) => {
    if (raw && (APP_LANGUAGES as readonly string[]).includes(raw)) {
      useLanguageStore.setState({ language: raw as AppLanguage });
    }
  })
  .catch(() => undefined);

/** 영어 · 한국어 문구 한 쌍에서 지금 언어의 것을 고른다. */
export type Translate = (en: string, ko: string) => string;

export function pickLanguage(language: AppLanguage, en: string, ko: string): string {
  return language === 'ko' ? ko : en;
}

/**
 * 컴포넌트용 — 언어가 바뀌면 다시 그려진다. 문구는 쓰는 자리에 쌍으로 둔다:
 * `const t = useT(); t('Profile', '프로필')`.
 */
export function useT(): Translate {
  const language = useLanguageStore((s) => s.language);
  return useCallback((en: string, ko: string) => pickLanguage(language, en, ko), [language]);
}

/** React 밖(토스트 · 알림 문구 등)용 — 부르는 순간의 언어로 고른다. */
export function translate(en: string, ko: string): string {
  return pickLanguage(useLanguageStore.getState().language, en, ko);
}
