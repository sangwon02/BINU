import { createMMKV } from 'react-native-mmkv';

/**
 * "Seen onboarding" flag — non-sensitive, so MMKV (sync, fast) rather than
 * SecureStore. Sync reads let `src/app/index.tsx` decide the redirect target
 * on the same render as the auth-status check, no extra hydration wait.
 */
const ONBOARDING_SEEN_KEY = 'onboarding.seen';
const storage = createMMKV({ id: 'binu.onboarding' });

export function hasSeenOnboarding(): boolean {
  return storage.getBoolean(ONBOARDING_SEEN_KEY) ?? false;
}

export function markOnboardingSeen(): void {
  storage.set(ONBOARDING_SEEN_KEY, true);
}
