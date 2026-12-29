import { StyleSheet } from 'react-native';

import { fontFamily, useResponsive } from '@/theme';

import { authTokens } from '../auth-tokens';

import { michromaWidestLineEm } from './michroma-metrics';
import { dsColor } from '@/theme/design-system';

const LIME = '#D8F859';

/** 목업 기준(393pt 폭) 배경 마크 크기. */
const MARK_DESIGN = { width: 390, height: 420 } as const;

/**
 * welcome 화면 치수 — 목업 수치를 기준 프레임 대비 비율로 환산한다. 고정 26pt 부제가
 * 폭이 좁은 안드로이드(384dp)에서 한 줄에 못 담고 줄을 더 바꾼 적이 있다(예전 가입 완료 변형).
 */
export function useWelcomeLayout(title: string, titleFontSize: number) {
  const { width, scale, verticalScale } = useResponsive();
  const paddingX = scale(24);
  // 가장 긴 줄이 본문 폭에 들어가는 크기까지만 키운다(3% 여유 — 렌더러마다 자간 오차).
  const fitTitleSize = (width - paddingX * 2) / (michromaWidestLineEm(title) * 1.03);
  const titleSize = Math.floor(Math.min(scale(titleFontSize), fitTitleSize));

  const styles = StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: authTokens.background,
      paddingHorizontal: paddingX,
    },
    textBlock: { marginTop: verticalScale(75) },
    title: {
      fontFamily: fontFamily.display,
      fontSize: titleSize,
      // 목업 56/80 비율을 변형(46pt 등)·축소된 크기에도 그대로 적용한다.
      lineHeight: Math.round((titleSize * 80) / 56),
      color: LIME,
    },
    subtitle: {
      fontFamily: fontFamily.medium,
      fontSize: scale(26),
      lineHeight: scale(40),
      color: LIME,
      marginTop: scale(12),
    },
    spacer: { flex: 1 },
    ctaButton: {
      width: '100%',
      // 2026-11-02 디자인 시스템 large 버튼: 높이 54 · 각진 모서리 · Medium 16.
      height: scale(54),
      borderRadius: 0,
      backgroundColor: LIME,
      alignItems: 'center',
      justifyContent: 'center',
    },
    ctaText: { color: dsColor.neutral.n800, fontSize: scale(16), fontFamily: fontFamily.medium },
    bottomSpacer: { height: verticalScale(28) },
  });

  return {
    styles,
    markWidth: scale(MARK_DESIGN.width),
    markHeight: scale(MARK_DESIGN.height),
  };
}
