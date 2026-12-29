/**
 * `modules/binu-translate` · Expo Module JS entry.
 *
 * 채팅 번역(한국어 · 영어 · 일본어 · 중국어 · 아랍어) — 두 플랫폼 모두 **기기 안**에서 옮긴다(Android: Google ML Kit · iOS 18+: Apple Translation).
 * 글은 기기 밖으로 나가지 않는다. 받는 건 언어팩뿐이다.
 *
 * 네이티브 모듈이 없는 빌드(옛 dev client · iOS 18 미만)에서는 `isTranslationSupported()` 가 false 라 앱이
 * 버튼을 그리지 않는다 — 앱이 죽지 않고 기능만 없다.
 */

import { requireOptionalNativeModule } from 'expo-modules-core';

/** 지원하는 언어. 중국어는 간체로 옮긴다. */
export const TRANSLATE_LANGS = ['ko', 'en', 'ja', 'zh', 'ar'] as const;
export type TranslateLang = (typeof TRANSLATE_LANGS)[number];

interface BinuTranslateNativeModule {
  isSupported(): boolean;
  isReady(languages: TranslateLang[]): Promise<boolean>;
  prepare(languages: TranslateLang[]): Promise<void>;
  /** 입력과 같은 길이. 실패한 자리는 빈 문자열. */
  translate(texts: string[], source: TranslateLang, target: TranslateLang): Promise<string[]>;
}

const native = requireOptionalNativeModule<BinuTranslateNativeModule>('BinuTranslate');

export function isTranslationSupported(): boolean {
  return native?.isSupported() === true;
}

/**
 * 이 언어들의 언어팩이 이미 기기에 있는가. iOS 는 늘 true — 처음 쓰는 언어 쌍이면 번역할 때 iOS 가 직접 묻는다.
 */
export async function isTranslationReady(languages: readonly TranslateLang[]): Promise<boolean> {
  if (native === null) return false;
  return native.isReady([...languages]);
}

/** 언어팩 받기(안드로이드). 이미 있으면 바로 끝난다. iOS 는 할 일이 없다. */
export async function prepareTranslation(languages: readonly TranslateLang[]): Promise<void> {
  if (native === null) throw new Error('Translation is not available on this device');
  await native.prepare([...languages]);
}

/** 입력과 같은 길이 — 옮기지 못한 자리는 null(원문을 그대로 보여 준다). 보낸 쪽 언어팩은 안드로이드가 필요할 때 받는다. */
export async function translateTexts(
  texts: readonly string[],
  source: TranslateLang,
  target: TranslateLang,
): Promise<(string | null)[]> {
  if (native === null || texts.length === 0) return texts.map(() => null);
  const out = await native.translate([...texts], source, target);
  return texts.map((_, i) => {
    const translated = out[i];
    return typeof translated === 'string' && translated.length > 0 ? translated : null;
  });
}
