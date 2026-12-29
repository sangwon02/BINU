import { Platform } from 'react-native';

import { fontFamily } from './typography';

/**
 * 디자인 시스템 토큰 — 디자이너가 Figma 에 정리한 Color · Typography · Grid 3장
 * (2026-11-02 PNG 내보내기)을 그대로 옮긴 것이다. 컴포넌트 장은 아직 반영하지 않았다.
 *
 * 색은 PNG 의 단색 칸에서 픽셀로 읽었다. Neutral 9개가 `redesign.ts` 의
 * `figmaNeutral`(Figma MCP 로 직접 읽은 변수값)과 한 자리도 다르지 않아서, 나머지
 * 색도 내보내기 변환 없이 원본 값이라고 본다. 단 Neutral 0 은 칸이 카드 배경(흰색)과
 * 같아 경계가 안 보이므로 #FFFFFF 로 읽은 값이 맞는지 Figma 에서 확인이 필요하다.
 *
 * 기존 `palette`/`redesignColors` 는 건드리지 않았다. 화면을 옮길 때 여기 토큰으로
 * 하나씩 바꾼다. 참고로 `redesignColors.lime`(#D8F859) = `primary.p300`,
 * `figmaNeutral` = `neutral` 이다. 레거시 `palette.binuLime`(#D6FE51)은 다른 색이다.
 */
export const dsColor = {
  primary: {
    p300: '#D8F859',
  },
  neutral: {
    n0: '#FFFFFF',
    n100: '#F2F2F2',
    n200: '#E8E9EB',
    n300: '#C5C6CB',
    n400: '#787878',
    n500: '#414143',
    n600: '#333736',
    n700: '#232321',
    n800: '#030303',
  },
  accent: {
    pink: { a500: '#DE50A6', a100: '#FDD0E3' },
    red: { a500: '#F05B62', a100: '#FDCAC7' },
    orange: { a500: '#F59637', a100: '#FDD6A9' },
    mandarin: { a500: '#F1BD00', a100: '#FCE5A8' },
    yellow: { a500: '#F3F55D', a100: '#FDF8B5' },
    lime: { a500: '#CBE531', a100: '#DDFDB7' },
    green: { a500: '#50D595', a100: '#C2F9BA' },
    cyan: { a500: '#1FCBD6', a100: '#D7F8FE' },
    blue: { a500: '#3CABF5', a100: '#CCE3FE' },
    purple: { a500: '#6374ED', a100: '#DDDEFE' },
  },
} as const;

/**
 * 바텀 시트 공통 모양 — Figma `Bottom Sheet`(2419:6975, 2026-11-02 사용자 지정): 배경
 * Neutral 700 · 위 모서리 12 · 위 안쪽 12 · 손잡이 48×4 알약 Neutral 400. 아래 버튼 줄은
 * 안쪽 20 × 16 · 버튼 사이 12 이고, 그 아래는 홈 바(34 = 아래 safe-area)다.
 *
 * 처음 반영한 다크 컴포넌트(2087:3407)는 모서리 16 · 손잡이 Neutral 500 이었는데, 이 노드로
 * 바뀌었다. 시트마다 손잡이를 따로 그려 왔어서(42/48 폭 · 회색 4종) 여기 하나로 모았다.
 */
export const dsSheet = {
  background: dsColor.neutral.n700,
  topRadius: 12,
  paddingTop: 12,
  handle: { width: 48, height: 4, borderRadius: 99, backgroundColor: dsColor.neutral.n400 },
} as const;

/**
 * 영문 글꼴 Helvetica Neue. 아이폰에는 시스템 글꼴로 들어 있어 이름만 주면 되지만
 * 안드로이드에는 없고 번들하려면 라이선스가 필요하다. 그래서 안드로이드는 같은 굵기의
 * Pretendard 로 대신한다 — 글꼴 유무 자체가 플랫폼 차이라 여기만 Platform 으로 나눴다.
 * 라이선스를 사서 번들하게 되면 `fonts.ts` 에 등록하고 이 분기를 지운다.
 */
const helvetica = Platform.select({
  ios: { regular: 'HelveticaNeue', medium: 'HelveticaNeue-Medium', bold: 'HelveticaNeue-Bold' },
  default: { regular: fontFamily.regular, medium: fontFamily.medium, bold: fontFamily.bold },
});

export interface DsTextStyle {
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly letterSpacing: number;
}

/** Figma 표기 `size / 140% / tracking%` 를 RN 값으로. tracking 은 글자 크기 대비 %. */
function style(family: string, size: number, trackingPercent: number): DsTextStyle {
  return {
    fontFamily: family,
    fontSize: size,
    lineHeight: size * 1.4,
    letterSpacing: (size * trackingPercent) / 100,
  };
}

/**
 * 한글·영문 스케일은 같은 자리(키)를 쓰고 굵기만 다르다. 디자이너 표의 KR "SB" 자리가
 * EN 에서는 "B" 라서, 키는 언어 중립적인 `strong` 으로 묶었다.
 *   strong = KR Pretendard SemiBold / EN Helvetica Neue Bold
 * 14px 이하는 자간 -2%, 16px 이상은 0% (표 그대로).
 */
function scale(f: { strong: string; medium: string; regular: string }) {
  return {
    display38: style(f.strong, 38, 0),
    display28: style(f.strong, 28, 0),
    display22: style(f.strong, 22, 0),
    titleStrong18: style(f.strong, 18, 0),
    titleMedium18: style(f.medium, 18, 0),
    titleRegular18: style(f.regular, 18, 0),
    bodyStrong16: style(f.strong, 16, 0),
    bodyMedium16: style(f.medium, 16, 0),
    bodyRegular16: style(f.regular, 16, 0),
    bodyStrong14: style(f.strong, 14, -2),
    bodyMedium14: style(f.medium, 14, -2),
    bodyRegular14: style(f.regular, 14, -2),
    labelMedium12: style(f.medium, 12, -2),
    labelRegular12: style(f.regular, 12, -2),
    captionMedium10: style(f.medium, 10, -2),
    captionRegular10: style(f.regular, 10, -2),
  } as const;
}

export const dsType = {
  ko: scale({
    strong: fontFamily.semibold,
    medium: fontFamily.medium,
    regular: fontFamily.regular,
  }),
  en: scale({ strong: helvetica.bold, medium: helvetica.medium, regular: helvetica.regular }),
} as const;

export type DsTypeToken = keyof typeof dsType.ko;

/**
 * 그리드 — iOS 402×874(iPhone 16 · 17) 기준, 좌우 여백 20 · 칸 사이 12 · Stretch.
 * 3열과 2열 두 가지가 정의돼 있다.
 *
 * ⚠️ `responsive.ts` 의 `DESIGN_FRAME` 은 아직 393×852 다. 이미 맞춰 둔 화면들의
 * 크기가 바뀌므로 함께 바꾸지 않았다 — 디자인 시스템 기준으로 옮길지 정한 뒤 바꾼다.
 */
export const dsGrid = {
  frame: { width: 402, height: 874 },
  margin: 20,
  gutter: 12,
} as const;

/** Stretch 그리드에서 한 칸의 폭. `screenWidth` 는 실제 화면 폭(useWindowDimensions). */
export function dsColumnWidth(columns: 2 | 3, screenWidth: number): number {
  const content = screenWidth - dsGrid.margin * 2 - dsGrid.gutter * (columns - 1);
  return content / columns;
}
