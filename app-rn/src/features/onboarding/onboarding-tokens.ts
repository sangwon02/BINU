import { dsColor } from '@/theme/design-system';

/**
 * Onboarding-screen design tokens (Figma redesign, 2026-08). 2026-11-02 부터 값은
 * 디자인 시스템(`@/theme/design-system`)을 가리킨다 — 옛 값: 배경 #000000 · 라임 #D8F859 ·
 * 카드 글자 #111111 / #4B4B4B · 마크 #232321.
 */
export const onboardingTokens = {
  heroBackground: dsColor.neutral.n800,
  lime: dsColor.primary.p300,
  heroText: dsColor.primary.p300,
  cardHeadline: dsColor.neutral.n800,
  cardBody: dsColor.neutral.n500,
  dotInactiveText: dsColor.neutral.n800,
  dotActiveBg: dsColor.neutral.n800,
  dotActiveText: dsColor.primary.p300,
  ctaText: dsColor.neutral.n800,
  markFill: dsColor.neutral.n700,
} as const;
