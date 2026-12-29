import { Redirect } from 'expo-router';

import { resolveAuthRedirect } from '@/features/auth/validation';
import { hasSeenOnboarding } from '@/features/onboarding/onboarding-storage';
import { useAuthStore } from '@/store/auth-store';

/**
 * App entry. Storage hydration completes in the root layout (splash held until
 * then), so by the time this renders the auth status is settled — redirect to
 * the authed area, first-launch onboarding, or the welcome flow accordingly.
 */
export default function Index() {
  const status = useAuthStore((state) => state.status);
  return <Redirect href={resolveAuthRedirect(status, hasSeenOnboarding())} />;
}
