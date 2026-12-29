import { dsColor } from '@/theme/design-system';

/**
 * 디자인 시스템 컴포넌트의 라이트/다크 색 역할표.
 *
 * Figma Components 장(BINU-2026 · 1:1841)은 라이트(1:1844)와 다크(2087:3345)를
 * 별도 컴포넌트로 그려 뒀다. 아래 값은 두 프레임의 같은 컴포넌트를 각각 읽어서 다른
 * 부분만 역할로 묶은 것이다. 라이트·다크가 같은 값(primary 버튼 등)도 한 표에 둬서
 * 컴포넌트 쪽은 `scheme` 하나만 보면 되게 했다.
 */
export type DsScheme = 'light' | 'dark';

const { primary, neutral } = dsColor;

export const dsSchemeColors = {
  light: {
    buttonSecondaryBg: neutral.n200,
    buttonSecondaryText: neutral.n600,
    controlOffBg: neutral.n200,
    checkOnMark: neutral.n0,
    checkOffMark: neutral.n0,
    radioFill: neutral.n0,
    radioBorder: neutral.n200,
    icon: neutral.n700,
  },
  dark: {
    buttonSecondaryBg: neutral.n600,
    buttonSecondaryText: neutral.n100,
    controlOffBg: neutral.n600,
    checkOnMark: neutral.n600,
    checkOffMark: neutral.n300,
    radioFill: neutral.n600,
    radioBorder: neutral.n400,
    icon: neutral.n0,
  },
} as const;

/** 두 모드 공통 값. */
export const dsSharedColors = {
  accent: primary.p300,
  onAccent: neutral.n800,
  black: neutral.n800,
  onBlack: neutral.n0,
  toggleKnob: neutral.n0,
  /**
   * 아이콘 버튼의 "New" 점. Figma 에서 변수가 아닌 생값 #41D596 으로 칠해져 있고
   * Accent Green 500(#50D595)과도 다르다 — 디자이너 확인 전까지 Figma 값 그대로 쓴다.
   */
  alertDot: '#41D596',
} as const;

/**
 * 컴포넌트가 쓸 모드. `scheme` 을 넘기면 그대로 쓴다.
 * 넘기지 않으면 **다크**다 — 2026-11-02 기준 앱은 다크만 개발 중이고 화면이 OS 설정과
 * 상관없이 검정이라, OS 를 따르면 라이트 폰에서 검정 화면 위에 라이트 부품이 뜬다.
 * 라이트 모드를 개발하게 되면 여기서 `useColorScheme()` 을 따르게 바꾼다.
 */
export function useDsScheme(scheme?: DsScheme): DsScheme {
  return scheme ?? 'dark';
}
