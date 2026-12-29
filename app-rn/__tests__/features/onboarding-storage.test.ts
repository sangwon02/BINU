import { hasSeenOnboarding, markOnboardingSeen } from '@/features/onboarding/onboarding-storage';

describe('onboarding-storage', () => {
  it('defaults to not seen, then stays seen after marking', () => {
    expect(hasSeenOnboarding()).toBe(false);
    markOnboardingSeen();
    expect(hasSeenOnboarding()).toBe(true);
  });
});
