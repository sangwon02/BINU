import { z } from 'zod';

import { apiClient, getAuthToken, type ApiClient } from '@/api/client';
import { fromBase64, toBase64 } from '@/crypto/encoding';
import { useAuthStore } from '@/store/auth-store';

import type { EpochAccountSecretProvider } from './epoch-room-runtime';

export const EPOCH_ACCOUNT_SECRET_VERSION = 1;

interface AccountSession {
  username: string;
  token: string | null;
  authenticated: boolean;
}

interface AccountSecretProviderOptions {
  client: Pick<ApiClient, 'request'>;
  /** Must describe the same session used by the client's Bearer token getter. */
  readSession(): AccountSession;
}

const responseSchema = z
  .object({
    username: z.string().min(1).max(100),
    secret_version: z.number().int().min(1).max(0xffffffff),
    account_secret_base64: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
  })
  .strict();

/** No persistent storage or query cache: the caller owns and must wipe the returned bytes. */
export function createEpochAccountSecretProvider(
  options: AccountSecretProviderOptions,
): EpochAccountSecretProvider {
  return async (scope, secretVersion) => {
    if (!Number.isInteger(secretVersion) || secretVersion < 1 || secretVersion > 0xffffffff)
      throw new Error('epoch_account_secret_invalid_version');
    const session = options.readSession();
    if (
      !session.authenticated ||
      !session.token ||
      session.username !== scope.accountId ||
      session.username !== scope.authorId
    )
      throw new Error('epoch_account_secret_wrong_account');

    const raw = await options.client.request<unknown>(`/me/account-secret/${secretVersion}`, {
      // A late 401 from the previous login must not sign out the replacement session.
      // Propagate the failure to room unlock without running global account cleanup.
      skipUnauthorizedHandler: true,
    });
    const current = options.readSession();
    if (
      !current.authenticated ||
      current.username !== session.username ||
      current.token !== session.token
    )
      throw new Error('epoch_account_secret_session_changed');

    // Do not let validation errors carry the secret response into error reporting.
    const parsed = responseSchema.safeParse(raw);
    if (!parsed.success) throw new Error('epoch_account_secret_invalid_response');
    const response = parsed.data;
    if (response.username !== session.username || response.secret_version !== secretVersion)
      throw new Error('epoch_account_secret_context_mismatch');

    const bytes = fromBase64(response.account_secret_base64);
    if (bytes.length !== 32 || toBase64(bytes) !== response.account_secret_base64) {
      bytes.fill(0);
      throw new Error('epoch_account_secret_invalid_response');
    }
    return bytes;
  };
}

export const fetchEpochAccountSecret = createEpochAccountSecretProvider({
  client: apiClient,
  readSession: () => {
    const auth = useAuthStore.getState();
    return {
      username: auth.username,
      token: auth.token,
      authenticated:
        auth.hydrated &&
        auth.status === 'authenticated' &&
        auth.token !== null &&
        getAuthToken() === auth.token,
    };
  },
});
