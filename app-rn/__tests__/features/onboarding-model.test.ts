import {
  ONBOARDING_PAGES,
  isLastOnboardingPage,
  onboardingIndexFromOffset,
} from '@/features/onboarding/onboarding-model';

describe('onboarding paging', () => {
  it('only the last page is the last page', () => {
    ONBOARDING_PAGES.forEach((_, i) => {
      expect(isLastOnboardingPage(i)).toBe(i === ONBOARDING_PAGES.length - 1);
    });
  });

  it('maps a paging scroll offset to the nearest page index', () => {
    const pageWidth = 390;
    expect(onboardingIndexFromOffset(0, pageWidth)).toBe(0);
    expect(onboardingIndexFromOffset(pageWidth, pageWidth)).toBe(1);
    expect(onboardingIndexFromOffset(pageWidth * 2, pageWidth)).toBe(2);
    // Mid-fling should still resolve to the nearer page.
    expect(onboardingIndexFromOffset(pageWidth * 1.6, pageWidth)).toBe(2);
    // Overscroll clamps to the valid range.
    expect(onboardingIndexFromOffset(pageWidth * 9, pageWidth)).toBe(ONBOARDING_PAGES.length - 1);
    expect(onboardingIndexFromOffset(-pageWidth, pageWidth)).toBe(0);
  });
});
