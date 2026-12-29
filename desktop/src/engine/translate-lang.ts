import type { TranslateLang } from '../../../app-rn/modules/binu-translate';

export type { TranslateLang };

/** 이보다 긴 글은 옮기지 않는다 — 앱이 보내는 글(4,000자)은 넉넉히 들어간다. */
export const TRANSLATE_TEXT_MAX = 9_000;

/** 고를 수 있는 언어 — 휴대폰 번역 시트(`translate-menu.tsx`)와 같은 순서 · 이름. 중국어는 간체. */
export const LANG_NAME: Readonly<Record<TranslateLang, string>> = {
  ko: '한국어',
  en: '영어',
  ja: '일본어',
  zh: '중국어',
  ar: '아랍어',
};
