import { z } from 'zod';

import { apiClient, getAuthToken, type ApiClient } from '@/api/client';
import { fromBase64, toBase64 } from '@/crypto/encoding';
import { validateIdentifier } from '@/crypto/secret-epoch/encoding';
import { useAuthStore } from '@/store/auth-store';

const PROFILE = 'binu-chat-epoch-v1';

export interface EpochSignedPrekey {
  key_id: number;
  public_key_base64: string;
  signature_base64: string;
  timestamp_ms: number;
}

export interface EpochOneTimePrekey {
  key_id: number;
  public_key_base64: string;
}

export interface EpochPrekeyUpload {
  profile: typeof PROFILE;
  identity_pub_base64: string;
  signed_prekey: EpochSignedPrekey;
  one_time_prekeys: EpochOneTimePrekey[];
}

export interface EpochPrekeyInventory {
  profile: typeof PROFILE;
  user_id: string;
  identity_pub_base64: string;
  one_time_count: number;
  signed_prekey_id: number | null;
  next_key_id?: number;
}

export interface EpochPrekeyReset {
  profile: typeof PROFILE;
  module_identity_pub_base64: string;
  reset_id: string;
}

export interface EpochPrekeyClaim {
  profile: typeof PROFILE;
  identity_pub_base64: string;
  request_id: string;
  room_id: string;
}

export interface EpochPrekeyBundle extends EpochPrekeyClaim {
  user_id: string;
  signed_prekey: EpochSignedPrekey;
  one_time_prekey: EpochOneTimePrekey;
}

export interface EpochPrekeyApi {
  upload(input: EpochPrekeyUpload): Promise<EpochPrekeyInventory>;
  inventory(): Promise<EpochPrekeyInventory>;
  claim(peerId: string, input: EpochPrekeyClaim): Promise<EpochPrekeyBundle>;
  reset?(input: EpochPrekeyReset): Promise<EpochPrekeyInventory>;
}

interface AccountSession {
  username: string;
  token: string | null;
  authenticated: boolean;
}

interface EpochPrekeyApiOptions {
  client: Pick<ApiClient, 'request'>;
  /** Must describe the session used by the client's Bearer token getter. */
  readSession(): AccountSession;
}

function canonicalBase64(length: number) {
  return z.string().refine((value) => {
    if (value.length !== 4 * Math.ceil(length / 3)) return false;
    try {
      const bytes = fromBase64(value);
      return bytes.length === length && toBase64(bytes) === value;
    } catch {
      return false;
    }
  });
}

const keyId = z.number().int().min(1).max(0xffffffff);
const publicKey = canonicalBase64(32);
const identifier = z.string().refine((value) => {
  try {
    validateIdentifier(value);
    return true;
  } catch {
    return false;
  }
});
const signedPrekeySchema = z
  .object({
    key_id: keyId,
    public_key_base64: publicKey,
    signature_base64: canonicalBase64(64),
    timestamp_ms: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
const oneTimePrekeySchema = z.object({ key_id: keyId, public_key_base64: publicKey }).strict();

/** Also validates the durable public upload record used for exact retries. */
export const epochPrekeyUploadSchema = z
  .object({
    profile: z.literal(PROFILE),
    identity_pub_base64: publicKey,
    signed_prekey: signedPrekeySchema,
    one_time_prekeys: z.array(oneTimePrekeySchema).max(100),
  })
  .strict()
  .refine(
    (value) =>
      new Set(value.one_time_prekeys.map((key) => key.key_id)).size ===
      value.one_time_prekeys.length,
  );

const inventorySchema = z
  .object({
    profile: z.literal(PROFILE),
    user_id: z.string().min(1).max(100),
    identity_pub_base64: publicKey,
    one_time_count: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    signed_prekey_id: keyId.nullable(),
    next_key_id: keyId.optional(),
  })
  .strict();
const claimSchema = z
  .object({
    profile: z.literal(PROFILE),
    identity_pub_base64: publicKey,
    request_id: z.string().regex(/^[0-9a-f]{32}$/),
    room_id: identifier,
  })
  .strict();
const resetSchema = z
  .object({
    profile: z.literal(PROFILE),
    module_identity_pub_base64: publicKey,
    reset_id: z.string().regex(/^[0-9a-f]{32}$/),
  })
  .strict();
const bundleSchema = claimSchema
  .extend({
    user_id: z.string().min(1).max(100),
    signed_prekey: signedPrekeySchema,
    one_time_prekey: oneTimePrekeySchema,
  })
  .strict();

function parse<T>(schema: z.ZodType<T>, input: unknown, kind: 'input' | 'response'): T {
  const result = schema.safeParse(input);
  // Avoid putting complete response/request payloads in error reporting.
  if (!result.success) throw new Error(`epoch_prekey_invalid_${kind}`);
  return result.data;
}

/** Dedicated body-prekey namespace; no normal-chat fallback or response cache. */
export function createEpochPrekeyApi(options: EpochPrekeyApiOptions): EpochPrekeyApi {
  function sessionSnapshot(): AccountSession {
    const session = { ...options.readSession() };
    if (!session.authenticated || !session.token || !session.username)
      throw new Error('epoch_prekey_unauthenticated');
    return session;
  }

  async function request(
    session: AccountSession,
    path: string,
    body?: EpochPrekeyUpload | EpochPrekeyClaim | EpochPrekeyReset,
  ): Promise<unknown> {
    const raw = await options.client.request<unknown>(path, {
      method: body === undefined ? 'GET' : 'POST',
      body,
      // A stale request must not run global logout against a replacement login.
      skipUnauthorizedHandler: true,
    });
    const current = options.readSession();
    if (
      !current.authenticated ||
      current.username !== session.username ||
      current.token !== session.token
    )
      throw new Error('epoch_prekey_session_changed');
    return raw;
  }

  return {
    async upload(input) {
      const body = parse(epochPrekeyUploadSchema, input, 'input');
      const session = sessionSnapshot();
      const raw = await request(session, '/epoch/body/prekeys/upload', body);
      const response = parse(inventorySchema, raw, 'response');
      if (
        response.user_id !== session.username ||
        response.identity_pub_base64 !== body.identity_pub_base64 ||
        response.signed_prekey_id !== body.signed_prekey.key_id
      )
        throw new Error('epoch_prekey_context_mismatch');
      return response;
    },
    async inventory() {
      const session = sessionSnapshot();
      const raw = await request(session, '/epoch/body/prekeys/inventory');
      const response = parse(inventorySchema, raw, 'response');
      if (response.user_id !== session.username) throw new Error('epoch_prekey_context_mismatch');
      return response;
    },
    async reset(input) {
      const body = parse(resetSchema, input, 'input');
      const session = sessionSnapshot();
      const raw = await request(session, '/epoch/body/prekeys/reset', body);
      const response = parse(inventorySchema, raw, 'response');
      if (
        response.user_id !== session.username ||
        response.signed_prekey_id !== null ||
        !response.next_key_id
      )
        throw new Error('epoch_prekey_context_mismatch');
      return response;
    },
    async claim(peerId, input) {
      const peer = parse(identifier, peerId, 'input');
      const body = parse(claimSchema, input, 'input');
      const session = sessionSnapshot();
      const raw = await request(
        session,
        `/epoch/body/prekeys/${encodeURIComponent(peer)}/claim`,
        body,
      );
      const response = parse(bundleSchema, raw, 'response');
      if (
        response.user_id !== peer ||
        response.identity_pub_base64 !== body.identity_pub_base64 ||
        response.request_id !== body.request_id ||
        response.room_id !== body.room_id
      )
        throw new Error('epoch_prekey_context_mismatch');
      return response;
    },
  };
}

export const epochPrekeyApi = createEpochPrekeyApi({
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
