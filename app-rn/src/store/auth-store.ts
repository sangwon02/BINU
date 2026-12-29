import { createAuthStore } from './auth';
import { secureStoreLocalDataOwnerStorage, secureStoreSessionStorage } from './session-storage';

/**
 * App-wide auth store singleton, wired to secure-store persistence. Screens and
 * hooks import this; tests build isolated stores via `createAuthStore` with an
 * in-memory SessionStorage instead.
 */
export const useAuthStore = createAuthStore(
  secureStoreSessionStorage,
  secureStoreLocalDataOwnerStorage,
);
