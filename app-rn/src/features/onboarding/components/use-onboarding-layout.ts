import { StyleSheet } from 'react-native';

import { fontFamily, useResponsive } from '@/theme';

import { onboardingTokens } from '../onboarding-tokens';

/** 목업 기준(393pt 폭) 브랜드 마크 폭. 높이는 마크 비율로 따라간다. */
const MARK_DESIGN_WIDTH = 375;

/**
 * 온보딩 화면 치수 — 목업 수치를 기준 프레임 대비 비율로 환산한다.
 *
 * 컴포넌트 안에서 바로 계산하지 않고 훅으로 뺀 이유: React Compiler 가 호스트
 * 컴포넌트의 useCallback 들을 그대로 유지하게 하려면 훅에서 파생되는 계산을
 * 별도 훅으로 분리해야 한다.
 */
export function useOnboardingLayout() {
  const { width, scale, verticalScale } = useResponsive();

  const styles = StyleSheet.create({
    root: { flex: 1, backgroundColor: onboardingTokens.heroBackground },
    hero: { flex: 1, paddingTop: verticalScale(40), overflow: 'hidden' },
    heroTextWrap: { marginTop: verticalScale(8), paddingHorizontal: scale(24) },
    heroLine: {
      fontFamily: fontFamily.display,
      fontSize: scale(40),
      lineHeight: scale(60),
      letterSpacing: 0.5,
      color: onboardingTokens.heroText,
    },
    card: {
      backgroundColor: onboardingTokens.lime,
      paddingTop: verticalScale(24),
    },
    // 목업에서는 고정 높이 카드 안에 세로 가운데 정렬이었다. 그 결과 위치를
    // 위·아래 여백(4/32)으로 옮겨 적어 두고, 높이는 내용이 정하게 했다.
    page: {
      paddingHorizontal: scale(24),
      paddingTop: verticalScale(4),
      paddingBottom: verticalScale(32),
    },
    // lineHeight 가 fontSize 와 거의 같으면(25/26) 안드로이드는 글자 윗부분을
    // 잘라 그린다. 1.2 배로 벌리고 아래 여백을 그만큼 줄였다.
    headline: {
      fontFamily: fontFamily.bold,
      fontSize: scale(25),
      lineHeight: scale(30),
      color: onboardingTokens.cardHeadline,
    },
    body: {
      fontFamily: fontFamily.medium,
      fontSize: scale(20),
      lineHeight: scale(28),
      color: onboardingTokens.cardBody,
      marginTop: scale(6),
    },
    footer: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: scale(24),
      paddingBottom: verticalScale(20),
    },
    dots: { flexDirection: 'row', gap: scale(10) },
    dot: {
      width: scale(36),
      height: scale(36),
      borderRadius: scale(12),
      alignItems: 'center',
      justifyContent: 'center',
    },
    dotActive: { backgroundColor: onboardingTokens.dotActiveBg },
    dotText: {
      fontFamily: fontFamily.semibold,
      fontSize: scale(22),
      color: onboardingTokens.dotInactiveText,
    },
    dotTextActive: { color: onboardingTokens.dotActiveText },
    cta: { fontFamily: fontFamily.semibold, fontSize: scale(18), color: onboardingTokens.ctaText },
  });

  return { width, styles, markWidth: scale(MARK_DESIGN_WIDTH) };
}
