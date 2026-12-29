import { fontFamily } from './typography';

/**
 * Registered font assets: Pretendard (4 weights, copied 1:1 from the legacy
 * Android app's app/src/main/res/font/pretendard_*.otf) plus Michroma, the
 * 2026-08 redesign's display face for hero headlines. Pass this map to
 * `useFonts` in the root layout: the KEYS become the cross-platform
 * `fontFamily` names, and they MUST equal the values in `typography.fontFamily`
 * (guarded by __tests__/fonts.test.ts).
 *
 * `useFonts` (explicit keys) is used instead of the expo-font config plugin
 * because the plugin derives the Android family name from the file name, which
 * would not match the 'Pretendard-*' names the type scale references.
 */
export const fontAssets: Record<string, number> = {
  [fontFamily.regular]: require('../../assets/fonts/pretendard_regular.otf'),
  [fontFamily.medium]: require('../../assets/fonts/pretendard_medium.otf'),
  [fontFamily.semibold]: require('../../assets/fonts/pretendard_semibold.otf'),
  [fontFamily.bold]: require('../../assets/fonts/pretendard_bold.otf'),
  [fontFamily.display]: require('../../assets/fonts/Michroma-Regular.ttf'),
};
