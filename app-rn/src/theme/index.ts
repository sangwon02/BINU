/**
 * Theme entry point. `useTheme` returns the active light/dark palette driven by
 * the OS color scheme (useColorScheme), matching the legacy
 * `isSystemInDarkTheme()` behavior in Theme.kt.
 */
import { useColorScheme } from 'react-native';

import { colors, type ColorScheme } from './colors';
import { typography } from './typography';

export { colors, lightColors, darkColors, palette } from './colors';
export type { ColorScheme, ColorToken } from './colors';
export { typography, fontFamily } from './typography';
export type { TypographyToken, TextStyleToken } from './typography';
export { DESIGN_FRAME, createResponsive, useResponsive } from './responsive';
export type { Responsive } from './responsive';
export { dsColor, dsType, dsGrid, dsColumnWidth } from './design-system';
export type { DsTextStyle, DsTypeToken } from './design-system';

export interface Theme {
  readonly dark: boolean;
  readonly colors: ColorScheme;
  readonly typography: typeof typography;
}

export function useTheme(): Theme {
  const scheme = useColorScheme();
  const dark = scheme === 'dark';
  return { dark, colors: dark ? colors.dark : colors.light, typography };
}
