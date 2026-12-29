import { createApiClient } from '@/api/client';
import { toBase64 } from '@/crypto/encoding';
import {
  createEpochPrekeyApi,
  type EpochPrekeyBundle,
  type EpochPrekeyClaim,
  type EpochPrekeyInventory,
  type EpochPrekeyUpload,
} from '@/features/chats/epoch/epoch-prekey-api';

jest.mock('@/store/auth-store', () => ({ useAuthStore: {} }));

const key = toBase64(new Uint8Array(32).fill(1));
const otherKey = toBase64(new Uint8Array(32).fill(2));
const upload: EpochPrekeyUpload = {
  profile: 'binu-chat-epoch-v1',
  identity_pub_base64: key,
  signed_prekey: {
    key_id: 7,
    public_key_base64: otherKey,
    signature_base64: toBase64(new Uint8Array(64).fill(3)),
    timestamp_ms: 1234567,
  },
  one_time_prekeys: [{ key_id: 10, public_key_base64: otherKey }],
};
const inventory: EpochPrekeyInventory = {
  profile: upload.profile,
  user_id: 'alice',
  identity_pub_base64: key,
  one_time_count: 1,
  signed_prekey_id: 7,
};
const claim: EpochPrekeyClaim = {
  profile: upload.profile,
  identity_pub_base64: otherKey,
  request_id: 'a1'.repeat(16),
  room_id: 'room-1',
};
const bundle: EpochPrekeyBundle = {
  ...claim,
  user_id: 'bob',
  signed_prekey: upload.signed_prekey,
  one_time_prekey: upload.one_time_prekeys[0],
};

function response(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function harness() {
  const session = { username: 'alice', token: 'token-a' as string | null, authenticated: true };
  const fetchMock = jest.fn().mockResolvedValue(response(inventory));
  global.fetch = fetchMock as unknown as typeof fetch;
  const onUnauthorized = jest.fn();
  const client = createApiClient({
    baseUrl: 'https://example.test',
    getToken: () => session.token,
    onUnauthorized,
  });
  return {
    api: createEpochPrekeyApi({ client, readSession: () => session }),
    session,
    fetchMock,
    onUnauthorized,
    reply: (body: unknown, status = 200) => fetchMock.mockResolvedValue(response(body, status)),
  };
}

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

test('uploads only public material to the dedicated namespace with the active bearer token', async () => {
  const h = harness();
  h.reply(inventory, 201);
  await expect(h.api.upload(upload)).resolves.toEqual(inventory);
  expect(h.fetchMock).toHaveBeenCalledWith('https://example.test/epoch/body/prekeys/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-a' },
    body: JSON.stringify(upload),
  });
});

test('fetches own inventory without caching and supports an empty inventory', async () => {
  const h = harness();
  h.reply({ ...inventory, one_time_count: 0, signed_prekey_id: null });
  await expect(h.api.inventory()).resolves.toMatchObject({
    one_time_count: 0,
    signed_prekey_id: null,
  });
  await h.api.inventory();
  expect(h.fetchMock).toHaveBeenCalledTimes(2);
  expect(h.fetchMock.mock.calls[0][0]).toBe('https://example.test/epoch/body/prekeys/inventory');
});

test('reset requires a module identity and returns an empty inventory with a new key floor', async () => {
  const h = harness();
  const reset = {
    profile: 'binu-chat-epoch-v1' as const,
    module_identity_pub_base64: key,
    reset_id: 'a'.repeat(32),
  };
  h.reply({ ...inventory, signed_prekey_id: null, one_time_count: 0, next_key_id: 101 });
  await expect(h.api.reset!(reset)).resolves.toMatchObject({ next_key_id: 101 });
  expect(h.fetchMock.mock.calls[0][0]).toBe('https://example.test/epoch/body/prekeys/reset');
  expect(h.fetchMock.mock.calls[0][1].body).toBe(JSON.stringify(reset));
});

test('claims an exact room/request/peer identity and encodes the peer path', async () => {
  const h = harness();
  h.reply({ ...bundle, user_id: 'bob/@친구' });
  await expect(h.api.claim('bob/@친구', claim)).resolves.toMatchObject({ user_id: 'bob/@친구' });
  expect(h.fetchMock.mock.calls[0]).toEqual([
    `https://example.test/epoch/body/prekeys/${encodeURIComponent('bob/@친구')}/claim`,
    expect.objectContaining({ method: 'POST', body: JSON.stringify(claim) }),
  ]);
});

test.each(['upload', 'inventory', 'claim'] as const)(
  '%s requires an authenticated session',
  async (operation) => {
    const h = harness();
    h.session.authenticated = false;
    const result =
      operation === 'upload'
        ? h.api.upload(upload)
        : operation === 'inventory'
          ? h.api.inventory()
          : h.api.claim('bob', claim);
    await expect(result).rejects.toThrow('epoch_prekey_unauthenticated');
    expect(h.fetchMock).not.toHaveBeenCalled();
  },
);

test.each([
  { profile: 'normal' },
  { identity_pub_base64: 'A'.repeat(42) + 'B=' },
  { identity_pub_base64: key + '\n' },
  { identity_pub_base64: toBase64(new Uint8Array(31)) },
  { private_key_base64: key },
  { signed_prekey: { ...upload.signed_prekey, key_id: 0 } },
  { signed_prekey: { ...upload.signed_prekey, timestamp_ms: Number.MAX_SAFE_INTEGER + 1 } },
  { signed_prekey: { ...upload.signed_prekey, signature_base64: key } },
  { one_time_prekeys: [{ ...upload.one_time_prekeys[0], key_id: 0x100000000 }] },
  { one_time_prekeys: [upload.one_time_prekeys[0], upload.one_time_prekeys[0]] },
  {
    one_time_prekeys: Array.from({ length: 101 }, (_, i) => ({
      key_id: i + 1,
      public_key_base64: key,
    })),
  },
])('rejects invalid or private upload material before HTTP (case %#)', async (patch) => {
  const h = harness();
  await expect(h.api.upload({ ...upload, ...patch } as EpochPrekeyUpload)).rejects.toThrow(
    /^epoch_prekey_invalid_input$/,
  );
  expect(h.fetchMock).not.toHaveBeenCalled();
});

test.each([
  { request_id: 'a'.repeat(31) },
  { request_id: 'A'.repeat(32) },
  { room_id: '가'.repeat(33) },
  { room_id: '\ud800' },
  { room_id: '\u0000room' },
  { identity_pub_base64: otherKey.replace(/=$/, '') },
])('rejects invalid claim context before HTTP: %j', async (patch) => {
  const h = harness();
  await expect(h.api.claim('bob', { ...claim, ...patch })).rejects.toThrow(
    'epoch_prekey_invalid_input',
  );
  expect(h.fetchMock).not.toHaveBeenCalled();
});

test.each(['', '\ud800', 'a'.repeat(97)])('rejects malformed peer ID %s', async (peer) => {
  const h = harness();
  await expect(h.api.claim(peer, claim)).rejects.toThrow('epoch_prekey_invalid_input');
  expect(h.fetchMock).not.toHaveBeenCalled();
});

test.each([{ user_id: 'mallory' }, { identity_pub_base64: otherKey }, { signed_prekey_id: 8 }])(
  'binds upload response to account, identity and SPK: %j',
  async (patch) => {
    const h = harness();
    h.reply({ ...inventory, ...patch });
    await expect(h.api.upload(upload)).rejects.toThrow('epoch_prekey_context_mismatch');
  },
);

test('rejects another account inventory', async () => {
  const h = harness();
  h.reply({ ...inventory, user_id: 'bob' });
  await expect(h.api.inventory()).rejects.toThrow('epoch_prekey_context_mismatch');
});

test.each([
  { user_id: 'mallory' },
  { identity_pub_base64: key },
  { room_id: 'room-2' },
  { request_id: 'b'.repeat(32) },
])('binds every claim response to its request: %j', async (patch) => {
  const h = harness();
  h.reply({ ...bundle, ...patch });
  await expect(h.api.claim('bob', claim)).rejects.toThrow('epoch_prekey_context_mismatch');
});

test.each([
  null,
  { ...bundle, profile: 'normal' },
  { ...bundle, one_time_prekey: null },
  { ...bundle, private_key_base64: key },
  {
    ...bundle,
    signed_prekey: { ...bundle.signed_prekey, signature_base64: 'A'.repeat(85) + 'B==' },
  },
  { ...bundle, one_time_prekey: { ...bundle.one_time_prekey, key_id: 1.5 } },
])('rejects malformed bundles without leaking the response into error messages', async (body) => {
  const h = harness();
  h.reply(body);
  await expect(h.api.claim('bob', claim)).rejects.toThrow(/^epoch_prekey_invalid_response$/);
});

test.each(['upload', 'inventory', 'claim'] as const)(
  '%s rejects a late success after the session object mutates',
  async (operation) => {
    const h = harness();
    let finish!: (value: unknown) => void;
    h.fetchMock.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const pending =
      operation === 'upload'
        ? h.api.upload(upload)
        : operation === 'inventory'
          ? h.api.inventory()
          : h.api.claim('bob', claim);
    h.session.token = 'new-token';
    finish(response(operation === 'claim' ? bundle : inventory));
    await expect(pending).rejects.toThrow('epoch_prekey_session_changed');
  },
);

test.each([401, 404, 409, 503])(
  'propagates HTTP %s without normal prekey fallback or retry',
  async (status) => {
    const h = harness();
    h.reply({ detail: 'epoch_prekeys_unavailable' }, status);
    await expect(h.api.claim('bob', claim)).rejects.toMatchObject({ status });
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
    expect(h.onUnauthorized).not.toHaveBeenCalled();
  },
);

test('a late 401 cannot sign out the replacement login', async () => {
  const h = harness();
  let finish!: (value: unknown) => void;
  h.fetchMock.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const pending = h.api.inventory();
  h.session.username = 'bob';
  h.session.token = 'token-b';
  finish(response({ detail: 'session superseded' }, 401));
  await expect(pending).rejects.toMatchObject({ status: 401 });
  expect(h.onUnauthorized).not.toHaveBeenCalled();
});
