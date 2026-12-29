/**
 * Pure content + paging logic for the first-launch onboarding flow (Figma
 * redesign, 2026-08). Kept free of React so paging math is unit-testable
 * without RNTL.
 */

export interface OnboardingPage {
  readonly id: string;
  readonly headline: string;
  readonly body: string;
  /** 한국어 표시용 — 카드 문구는 Pretendard 라 언어 설정을 따른다(히어로 줄은 Michroma 라 영어 고정). */
  readonly headlineKo: string;
  readonly bodyKo: string;
}

/** Static hero copy shown behind every page (does not change with paging). */
export const ONBOARDING_HERO_LINES = ['Be', 'Invisible', 'Never', 'Unprotected'] as const;

export const ONBOARDING_PAGES: readonly OnboardingPage[] = [
  {
    id: 'invisible',
    headline: 'Invisible to Everyone Else',
    body: 'Only you and the people \nyou trust can read your conversations',
    headlineKo: '나 말고는 아무도 못 보게',
    bodyKo: '나와 내가 믿는 사람만\n대화를 읽을 수 있어요',
  },
  {
    id: 'control',
    headline: 'Control Every Conversation',
    body: 'Set expiration, screenshots, \nand access your way',
    headlineKo: '모든 대화를 내 뜻대로',
    bodyKo: '사라지는 시간 · 캡처 · 접근 권한을\n원하는 대로 정하세요',
  },
  {
    id: 'secure',
    headline: 'Stay Connected, Stay Secure',
    body: 'Secure messaging without \ncompromising your privacy',
    headlineKo: '편하게 연결, 안전하게 보호',
    bodyKo: '프라이버시를 지키면서\n안전하게 메시지를 주고받아요',
  },
];

export function isLastOnboardingPage(index: number): boolean {
  return index >= ONBOARDING_PAGES.length - 1;
}

/** Nearest page index for a horizontal scroll offset (ScrollView pagingEnabled). */
export function onboardingIndexFromOffset(offsetX: number, pageWidth: number): number {
  if (pageWidth <= 0) return 0;
  const raw = Math.round(offsetX / pageWidth);
  return Math.min(Math.max(raw, 0), ONBOARDING_PAGES.length - 1);
}
