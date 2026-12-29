import { ApiRequestError, createApiClient } from '@/api/client';
import { authSessionResponseSchema } from '@/api/schemas/auth';

/**
 * client.ts contract: Bearer injection from the token getter, 401 surfacing to
 * onUnauthorized, FastAPI {detail} error mapping, JSON body + schema parsing.
 * fetch is mocked — no network.
 */
function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe('createApiClient', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('injects the Bearer token, posts JSON, and parses with the schema', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(
        jsonResponse(200, { access_token: 't', token_type: 'bearer', expires_in_minutes: 1 }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const client = createApiClient({ baseUrl: 'http://x', getToken: () => 'TOK' });
    const out = await client.request('/login', {
      method: 'POST',
      body: { username: 'a', password: 'b' },
      schema: authSessionResponseSchema,
    });

    expect(out.token_type).toBe('bearer');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://x/login');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer TOK');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({ username: 'a', password: 'b' });
  });

  it('omits the Authorization header when auth:false', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { status: 'healthy' }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const client = createApiClient({ baseUrl: 'http://x', getToken: () => 'TOK' });
    await client.request('/health', { auth: false });

    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  it('appends defined query params and drops undefined ones', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, []));
    global.fetch = fetchMock as unknown as typeof fetch;

    const client = createApiClient({ baseUrl: 'http://x', getToken: () => null });
    await client.request('/conversations', { query: { type: 'secret', skip: undefined } });

    expect(fetchMock.mock.calls[0][0]).toBe('http://x/conversations?type=secret');
  });

  it('surfaces a 401 to onUnauthorized and throws ApiRequestError', async () => {
    const onUnauthorized = jest.fn();
    global.fetch = jest
      .fn()
      .mockResolvedValue(jsonResponse(401, { detail: 'Invalid token' })) as unknown as typeof fetch;

    const client = createApiClient({ baseUrl: 'http://x', getToken: () => 'bad', onUnauthorized });

    await expect(client.request('/conversations', {})).rejects.toMatchObject({
      status: 401,
      detail: 'Invalid token',
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('does NOT trigger onUnauthorized for a 401 on a public (auth:false) request', async () => {
    const onUnauthorized = jest.fn();
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        jsonResponse(401, { detail: 'not registered' }),
      ) as unknown as typeof fetch;

    const client = createApiClient({ baseUrl: 'http://x', getToken: () => null, onUnauthorized });

    // A 401 from login/register must surface as an error but never wipe the
    // session — the user simply has no session to wipe.
    await expect(client.request('/login', { method: 'POST', auth: false })).rejects.toMatchObject({
      status: 401,
      detail: 'not registered',
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('maps a non-2xx FastAPI error body to ApiRequestError(detail)', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        jsonResponse(400, { detail: 'username/password required' }),
      ) as unknown as typeof fetch;

    const client = createApiClient({ baseUrl: 'http://x', getToken: () => null });
    const err = (await client
      .request('/login', { method: 'POST' })
      .catch((e) => e)) as ApiRequestError;

    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err.status).toBe(400);
    expect(err.detail).toBe('username/password required');
  });

  // --- media file storage (이슈 #10): multipart upload + binary download ---

  it('upload() posts FormData WITHOUT a Content-Type header (boundary set by fetch)', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse(201, { media_id: 'abc', media_url: '/media/abc' }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const client = createApiClient({ baseUrl: 'http://x', getToken: () => 'TOK' });
    const form = new FormData();
    const out = await client.upload<{ media_id: string }>('/media', form);

    expect(out.media_id).toBe('abc');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://x/media');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(form);
    expect(init.headers.Authorization).toBe('Bearer TOK');
    // Critical: no JSON content-type, or fetch can't attach the multipart boundary.
    expect(init.headers['Content-Type']).toBeUndefined();
  });

  it('requestBinary() returns the response bytes with a Bearer header', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => bytes.buffer,
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const client = createApiClient({ baseUrl: 'http://x', getToken: () => 'TOK' });
    const out = await client.requestBinary('/media/abc');

    expect(Array.from(out)).toEqual([1, 2, 3, 4]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://x/media/abc');
    expect(init.method).toBe('GET');
    expect(init.headers.Authorization).toBe('Bearer TOK');
  });
});

describe('createApiClient · timeoutMs (2026-10-20)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('응답이 안 오면 timeoutMs 뒤에 끊고 status 0 으로 던진다', async () => {
    global.fetch = jest.fn(
      (_url: string, init: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
        }),
    ) as unknown as typeof fetch;

    const client = createApiClient({ baseUrl: 'http://x', getToken: () => 'TOK' });
    const err = await client
      .request('/messages/send', { method: 'POST', body: {}, timeoutMs: 20 })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiRequestError);
    expect((err as ApiRequestError).status).toBe(0);
  });

  it('응답은 왔는데 본문 읽기가 안 끝나면 그것도 시간 초과로 던진다 (5대 동시 전송 실측)', async () => {
    jest.useFakeTimers();
    try {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: () => new Promise(() => undefined),
      }) as unknown as typeof fetch;
      const client = createApiClient({ baseUrl: 'http://x', getToken: () => 'TOK' });
      const pending = client
        .request('/messages/send', { method: 'POST', body: {}, timeoutMs: 20 })
        .catch((e: unknown) => e);
      await jest.advanceTimersByTimeAsync(2_100);
      const err = await pending;
      expect(err).toBeInstanceOf(ApiRequestError);
      expect((err as ApiRequestError).status).toBe(0);
      expect((err as ApiRequestError).detail).toBe('request timed out');
    } finally {
      jest.useRealTimers();
    }
  });

  it('끊어도(abort) 요청이 안 끝나는 경우도 시간 초과로 던진다', async () => {
    jest.useFakeTimers();
    try {
      global.fetch = jest.fn(() => new Promise(() => undefined)) as unknown as typeof fetch;
      const client = createApiClient({ baseUrl: 'http://x', getToken: () => 'TOK' });
      const pending = client.request('/a', { timeoutMs: 20 }).catch((e: unknown) => e);
      await jest.advanceTimersByTimeAsync(2_100);
      expect(await pending).toBeInstanceOf(ApiRequestError);
    } finally {
      jest.useRealTimers();
    }
  });

  it('제한 안에 오면 그대로 돌려준다 · 미지정이면 signal 을 붙이지 않는다', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { ok: true }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const client = createApiClient({ baseUrl: 'http://x', getToken: () => 'TOK' });

    await expect(client.request('/a', { timeoutMs: 1000 })).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[0][1].signal).toBeDefined();
    await client.request('/b');
    expect(fetchMock.mock.calls[1][1].signal).toBeUndefined();
  });
});
