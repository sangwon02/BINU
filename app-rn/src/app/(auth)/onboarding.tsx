import { router } from 'expo-router';

import { OnboardingView } from '@/features/onboarding/components/onboarding-view';
import { markOnboardingSeen } from '@/features/onboarding/onboarding-storage';

export default function OnboardingRoute() {
  return (
    <OnboardingView
      onFinish={() => {
        markOnboardingSeen();
        router.replace('/(auth)/welcome');
      }}
    />
  );
}
