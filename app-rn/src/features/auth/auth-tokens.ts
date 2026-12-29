import { palette } from '@/theme/colors';
import { dsColor } from '@/theme/design-system';

/**
 * Auth-screen design tokens, copied 1:1 from the legacy `AuthTokens`
 * (AuthComponents.kt — Figma "다캡디" 414×896 artboard). Lime is the shared brand
 * token from the theme; the rest are auth-local literals.
 */
export const authTokens = {
  background: '#000000',
  fieldBackground: '#FFFFFF',
  fieldBorderGray: dsColor.neutral.n300,
  fieldBorderLime: palette.binuLime,
  fieldBorderReadonly: '#4B4B4B',
  placeholder: dsColor.neutral.n300,
  valueText: dsColor.neutral.n800,
  readonlyText: '#4B4B4B',
  disabledButtonBg: dsColor.neutral.n100,
  disabledButtonText: dsColor.neutral.n300,
  enabledButtonText: '#453D3D',
  heading: '#FFFFFF',
  label: dsColor.neutral.n100,
  errorRed: dsColor.accent.red.a500,
  available: palette.binuLime,
  lime: palette.binuLime,
  subtleGray: dsColor.neutral.n300,
} as const;
