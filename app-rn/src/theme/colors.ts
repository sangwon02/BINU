import { dsColor } from './design-system';

/**
 * Color tokens ported 1:1 from the legacy Android app so the RN app is a pixel
 * match. Source of truth:
 *   app/src/main/java/com/klstudio/klav/ui/theme/Color.kt   (raw palette)
 *   app/src/main/java/com/klstudio/klav/ui/theme/Theme.kt    (Material3 roles)
 *
 * Do not invent values — every hex here exists in the legacy theme, EXCEPT the
 * dark-mode / brand entries re-pointed to the design system on 2026-11-02 (the app
 * is dark-only for now; light values are still the legacy port). `enum` is
 * banned by the skill conventions, so palettes are plain `as const` maps.
 */

/** Raw named palette (legacy Color.kt). Names kept identical for traceability. */
export const palette = {
  binuYellow: '#5B8CFF', // historically "yellow", actually the brand blue
  binuYellowSoft: '#E7F0FF',
  binuBackground: '#F4F5F7',
  binuSurface: '#FFFFFF',
  binuSurfaceMuted: '#F0F1F3',
  binuSurfaceStrong: '#E7E9EE',
  binuBorder: '#D9DCE3',
  binuTextPrimary: '#111111',
  binuTextSecondary: '#6F7683',
  binuStatusOnline: '#38C172',
  binuDanger: dsColor.accent.red.a500, // 2026-11-02 디자인 시스템 Red 500 (레거시 #D64545)

  binuDarkBackground: dsColor.neutral.n800, // ↓ 다크 6종: 2026-11-02 디자인 시스템 Neutral 로 교체
  binuDarkSurface: dsColor.neutral.n700,
  binuDarkSurfaceMuted: dsColor.neutral.n600,
  binuDarkBorder: dsColor.neutral.n500,
  binuDarkTextPrimary: dsColor.neutral.n0,
  binuDarkTextSecondary: dsColor.neutral.n300,

  mainBlue: '#4185F4',
  binuLime: dsColor.primary.p300, // brand primary — 2026-11-02 디자인 시스템 Primary 300 (레거시 #D6FE51)

  // Remaining named aliases from Color.kt, kept for 1:1 completeness. pink80/40
  // are Material3 template seeds (not used by any screen); lowYellow/lightGreen
  // are light tints (e.g. online-status container background).
  lowYellow: '#F2F7FF',
  lightGreen: '#E8F8EC',
  pink80: '#D7E7FF',
  pink40: '#9FC3FF',

  // Figma "다캡디" chat-list tokens — ChatsHomeScreen only (does not affect theme).
  binuChatDarkBg: dsColor.neutral.n800, // ↓ 2026-11-02 디자인 시스템 값으로 교체
  binuChatDarkSurface: dsColor.neutral.n800,
  binuChatDarkText: '#FFFFFF',
  binuChatDarkSubText: dsColor.neutral.n300,
  binuChatDarkOutline: dsColor.neutral.n500,
  binuChatDarkChipBg: '#F2F2F2',
  binuChatDarkChipActiveText: '#000000',
  binuChatStatusOnline: dsColor.primary.p300,
  binuChatStatusAway: dsColor.neutral.n300,
  binuChatReadGray: dsColor.neutral.n300,
} as const;

/** Semantic Material3 color roles (legacy Theme.kt LightColorScheme). */
export const lightColors = {
  primary: palette.binuLime,
  onPrimary: '#111111',
  primaryContainer: palette.binuYellowSoft,
  onPrimaryContainer: palette.binuTextPrimary,
  secondary: palette.binuSurfaceMuted,
  onSecondary: palette.binuTextPrimary,
  secondaryContainer: palette.binuSurface,
  onSecondaryContainer: palette.binuTextPrimary,
  tertiary: palette.mainBlue,
  onTertiary: palette.binuSurface,
  background: palette.binuBackground,
  onBackground: palette.binuTextPrimary,
  surface: palette.binuSurface,
  onSurface: palette.binuTextPrimary,
  surfaceVariant: palette.binuSurfaceMuted,
  onSurfaceVariant: palette.binuTextSecondary,
  surfaceContainer: palette.binuSurface,
  surfaceContainerLow: '#F7F8FA',
  surfaceContainerHigh: '#F1F3F6',
  surfaceContainerHighest: palette.binuSurfaceMuted,
  outline: palette.binuBorder,
  outlineVariant: palette.binuBorder,
  error: palette.binuDanger,
  onError: palette.binuSurface,
  errorContainer: '#FFE6E6',
  onErrorContainer: palette.binuDanger,
  statusOnline: palette.binuStatusOnline,
} as const;

/** Semantic Material3 color roles (legacy Theme.kt DarkColorScheme). */
export const darkColors = {
  primary: palette.binuLime,
  onPrimary: '#111111',
  primaryContainer: '#1C438E',
  onPrimaryContainer: palette.binuYellowSoft,
  secondary: palette.binuDarkSurfaceMuted,
  onSecondary: palette.binuDarkTextPrimary,
  secondaryContainer: palette.binuDarkSurface,
  onSecondaryContainer: palette.binuDarkTextPrimary,
  tertiary: palette.mainBlue,
  onTertiary: palette.binuDarkTextPrimary,
  background: palette.binuDarkBackground,
  onBackground: palette.binuDarkTextPrimary,
  surface: palette.binuDarkSurface,
  onSurface: palette.binuDarkTextPrimary,
  surfaceVariant: palette.binuDarkSurfaceMuted,
  onSurfaceVariant: palette.binuDarkTextSecondary,
  surfaceContainer: palette.binuDarkSurface,
  surfaceContainerLow: palette.binuDarkSurface,
  surfaceContainerHigh: palette.binuDarkSurfaceMuted,
  surfaceContainerHighest: palette.binuDarkSurfaceMuted,
  outline: palette.binuDarkBorder,
  outlineVariant: palette.binuDarkBorder,
  error: palette.binuDanger,
  // Legacy DarkColorScheme (Theme.kt) overrides only `error`; onError /
  // errorContainer / onErrorContainer inherit the Material3 dark baseline.
  // The light values were wrongly reused here before — align to M3 dark.
  onError: '#690005',
  errorContainer: '#93000A',
  onErrorContainer: '#FFDAD6',
  statusOnline: palette.binuStatusOnline,
} as const;

// ColorScheme is the structural role map. Light/dark share keys but differ in
// literal hex values, so the shared type widens values to `string` — both
// schemes satisfy it (otherwise the literal types are mutually unassignable).
export type ColorToken = keyof typeof lightColors;
export type ColorScheme = Record<ColorToken, string>;

export const colors = { light: lightColors, dark: darkColors } as const;
