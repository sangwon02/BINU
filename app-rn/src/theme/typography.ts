/**
 * Typography ported from the legacy app (Type.kt): Pretendard is the app-wide
 * font, applied to the Material type scale while keeping default metrics.
 *
 * The Pretendard OTF files (4 weights) are registered via expo-font in the
 * theme task (Phase 5); these family names are the load keys. Until then RN
 * falls back to the system font, which keeps layout/metrics stable.
 */

/** Pretendard weight → font family load key (matches expo-font registration). */
export const fontFamily = {
  regular: 'Pretendard-Regular',
  medium: 'Pretendard-Medium',
  semibold: 'Pretendard-SemiBold',
  bold: 'Pretendard-Bold',
  /** Michroma — display face for redesign hero headlines (2026-08), not a Pretendard weight. */
  display: 'Michroma-Regular',
} as const;

export interface TextStyleToken {
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly lineHeight: number;
}

/**
 * Material3 default metric subset used by the app screens. Kept as `as const`
 * (enum is banned). Values mirror Material3 defaults that the legacy theme
 * inherits; refined against legacy screenshots during screen porting.
 */
export const typography = {
  titleLarge: { fontFamily: fontFamily.regular, fontSize: 22, lineHeight: 28 },
  titleMedium: { fontFamily: fontFamily.medium, fontSize: 16, lineHeight: 24 },
  titleSmall: { fontFamily: fontFamily.medium, fontSize: 14, lineHeight: 20 },
  bodyLarge: { fontFamily: fontFamily.regular, fontSize: 16, lineHeight: 24 },
  bodyMedium: { fontFamily: fontFamily.regular, fontSize: 14, lineHeight: 20 },
  bodySmall: { fontFamily: fontFamily.regular, fontSize: 12, lineHeight: 16 },
  labelLarge: { fontFamily: fontFamily.medium, fontSize: 14, lineHeight: 20 },
  labelMedium: { fontFamily: fontFamily.medium, fontSize: 12, lineHeight: 16 },
  labelSmall: { fontFamily: fontFamily.medium, fontSize: 11, lineHeight: 16 },
} as const satisfies Record<string, TextStyleToken>;

export type TypographyToken = keyof typeof typography;
