import { createApiClient } from '@/api/client';
import { toBase64 } from '@/crypto/encoding';
import { createEpochAccountSecretProvider } from '@/features/chats/epoch-account-secret';

jest.mock('@/store/auth-store', () => ({ useAuthStore: {} }));

const scope = { accountId: 'alice', authorId: 'alice', moduleId: 'module', roomId: 'room' };
const secret = new Uint8Array(32).fill(7);
const response = {
  username: 'alice',
  secret_version: 1,
  account_secret_base64: toBase64(secret),
};

function harness() {
  let session = { username: 'alice', token: 'token-a' as string | null, authenticated: true };
  const fetchMock = jest
    .fn()
    .mockResolvedValue({ ok: true, status: 200, json: async () => response });
  global.fetch = fetchMock as unknown as typeof fetch;
  const onUnauthorized = jest.fn();
  const client = createApiClient({
    baseUrl: 'https://example.test',
    getToken: () => session.token,
    onUnauthorized,
  });
  const provider = createEpochAccountSecretProvider({ client, readSession: () => session });
  return {
    provider,
    fetchMock,
    onUnauthorized,
    change: (patch: Partial<typeof session>) => {
      session = { ...session, ...patch };
    },
    reply: (body: unknown, status = 200) =>
      fetchMock.mockResolvedValue({ ok: status === 200, status, json: async () => body }),
  };
}

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

test('fetches the fixed version with own Bearer token and returns independent caller-owned buffers', async () => {
  const h = harness();
  const first = await h.provider(scope, 1);
  expect(first).toEqual(secret);
  first.fill(0);
  const second = await h.provider(scope, 1);
  expect(second).toEqual(secret);
  expect(h.fetchMock).toHaveBeenCalledTimes(2);
  expect(h.fetchMock.mock.calls[0]).toEqual([
    'https://example.test/me/account-secret/1',
    expect.objectContaining({
      method: 'GET',
      headers: expect.objectContaining({ Authorization: 'Bearer token-a' }),
    }),
  ]);
});

test.each([{ accountId: 'bob' }, { authorId: 'bob' }])(
  'rejects a foreign account or author before requesting a secret: %j',
  async (patch) => {
    const h = harness();
    await expect(h.provider({ ...scope, ...patch }, 1)).rejects.toThrow(
      'epoch_account_secret_wrong_account',
    );
    expect(h.fetchMock).not.toHaveBeenCalled();
  },
);

test.each([{ token: null }, { authenticated: false }])(
  'requires an active login: %j',
  async (patch) => {
    const h = harness();
    h.change(patch);
    await expect(h.provider(scope, 1)).rejects.toThrow('epoch_account_secret_wrong_account');
    expect(h.fetchMock).not.toHaveBeenCalled();
  },
);

test.each([0, -1, 1.5, 0x100000000, NaN])(
  'rejects invalid version %s without a request',
  async (version) => {
    const h = harness();
    await expect(h.provider(scope, version)).rejects.toThrow(
      'epoch_account_secret_invalid_version',
    );
    expect(h.fetchMock).not.toHaveBeenCalled();
  },
);

test.each([
  { username: 'bob', token: 'token-b' },
  { token: 'new-login' },
  { token: null, authenticated: false },
])('discards a late response after session change: %j', async (patch) => {
  const h = harness();
  let finish!: (value: unknown) => void;
  h.fetchMock.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const pending = h.provider(scope, 1);
  h.change(patch);
  finish({ ok: true, status: 200, json: async () => response });
  await expect(pending).rejects.toThrow('epoch_account_secret_session_changed');
});

test.each([{ username: 'bob' }, { secret_version: 2 }])(
  'rejects a response for a different context: %j',
  async (patch) => {
    const h = harness();
    h.reply({ ...response, ...patch });
    await expect(h.provider(scope, 1)).rejects.toThrow('epoch_account_secret_context_mismatch');
  },
);

test.each([
  null,
  { ...response, secret_version: '1' },
  { ...response, account_secret_base64: toBase64(new Uint8Array(31)) },
  { ...response, account_secret_base64: toBase64(new Uint8Array(33)) },
  { ...response, account_secret_base64: 'A'.repeat(42) + 'B=' },
  { ...response, account_secret_base64: response.account_secret_base64 + '\n' },
  { ...response, unexpected: 'value' },
])('rejects malformed responses with a fixed error that contains no secret', async (body) => {
  const h = harness();
  h.reply(body);
  await expect(h.provider(scope, 1)).rejects.toThrow(/^epoch_account_secret_invalid_response$/);
});

test.each([401, 404, 409, 503])(
  'propagates API failure %s without a local fallback or another version request',
  async (status) => {
    const h = harness();
    h.reply({ detail: 'account_secret_unavailable' }, status);
    await expect(h.provider(scope, 1)).rejects.toMatchObject({ status });
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
  },
);

test('does not replace a requested historical version with the current one', async () => {
  const h = harness();
  h.reply({ detail: 'account_secret_version_not_found' }, 404);
  await expect(h.provider(scope, 2)).rejects.toMatchObject({ status: 404 });
  expect(h.fetchMock.mock.calls[0][0]).toBe('https://example.test/me/account-secret/2');
  expect(h.fetchMock).toHaveBeenCalledTimes(1);
});

test('a late 401 from the previous login cannot sign out the replacement session', async () => {
  const h = harness();
  let finish!: (value: unknown) => void;
  h.fetchMock.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const pending = h.provider(scope, 1);
  h.change({ username: 'bob', token: 'token-b' });
  finish({ ok: false, status: 401, json: async () => ({ detail: 'session superseded' }) });
  await expect(pending).rejects.toMatchObject({ status: 401 });
  expect(h.onUnauthorized).not.toHaveBeenCalled();
});
