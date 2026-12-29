/**
 * normal-media-api · REST client (§ 11 · § 13.4).
 *
 * 커버리지:
 *   1. postUploadTicket · body { size, content_type } · attachmentId + uploadUrl 반환
 *   2. putCiphertext · absolute URL · Bearer 없이 · Content-Type octet-stream
 *   3. putCiphertext · 상대 URL · Bearer 자동 부착
 *   4. putCiphertext · 5xx → ApiRequestError
 *   5. fetchCiphertext · cdn hint · /media/download 사용
 *   6. fetchCiphertext · local hint · /media/blob 사용
 *   7. fetchCiphertext · auto · cdn 실패 시 · local 로 · fallback
 *   8. deleteMedia · best-effort · 실패해도 · throw 안 함
 */

const mockRequest = jest.fn();
const mockRequestBinary = jest.fn();
const mockGetToken = jest.fn();
const mockFetch = jest.fn();

jest.mock('@/api/client', () => {
  class ApiRequestError extends Error {
    status: number;
    detail: string;
    constructor(status: number, detail: string) {
      super(`API ${status}: ${detail}`);
      this.name = 'ApiRequestError';
      this.status = status;
      this.detail = detail;
    }
  }
  return {
    apiClient: {
      request: (...args: unknown[]) => mockRequest(...args),
      requestBinary: (...args: unknown[]) => mockRequestBinary(...args),
    },
    ApiRequestError,
    getAuthToken: () => mockGetToken(),
    serverBaseUrl: 'http://mock-server',
    setAuthTokenGetter: jest.fn(),
    setUnauthorizedHandler: jest.fn(),
    createApiClient: jest.fn(),
  };
});

// eslint-disable-next-line import/first
import {
  deleteMedia,
  fetchCiphertext,
  postUploadTicket,
  putCiphertext,
  resetMediaBackendCache,
} from '@/features/media/normal-media-api';

const originalFetch = global.fetch;

beforeEach(() => {
  mockRequest.mockReset();
  mockRequestBinary.mockReset();
  mockGetToken.mockReset();
  mockFetch.mockReset();
  resetMediaBackendCache();
  // clear ENV hint
  delete process.env.EXPO_PUBLIC_MEDIA_BACKEND;
  global.fetch = mockFetch as unknown as typeof fetch;
});

afterAll(() => {
  global.fetch = originalFetch;
});

describe('postUploadTicket', () => {
  it('POSTs size only · returns camelCase ticket (Phase 6 · content_type 폐기)', async () => {
    mockRequest.mockResolvedValueOnce({
      attachment_id: 'att-42',
      upload_url: 'https://cdn.example/put?sig=xxx',
      ttl_seconds: 300,
    });
    const ticket = await postUploadTicket({ size: 1234 });
    expect(mockRequest).toHaveBeenCalledWith('/media/upload_ticket', {
      method: 'POST',
      body: { size: 1234 },
    });
    expect(ticket.attachmentId).toBe('att-42');
    expect(ticket.uploadUrl).toBe('https://cdn.example/put?sig=xxx');
    expect(ticket.ttlSeconds).toBe(300);
  });
});

describe('putCiphertext', () => {
  it('absolute URL · Bearer 없이 · octet-stream', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200 } as Response);
    const ct = new Uint8Array([1, 2, 3]);
    await putCiphertext('https://cdn.example/put?sig=xxx', ct);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://cdn.example/put?sig=xxx');
    expect(init.method).toBe('PUT');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe(
      'application/octet-stream',
    );
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('상대 URL · Bearer 자동 부착 (local relay)', async () => {
    mockGetToken.mockReturnValue('tok-abc');
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200 } as Response);
    await putCiphertext('/media/blob/att-42', new Uint8Array([9]));
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://mock-server/media/blob/att-42');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok-abc');
  });

  it('5xx → ApiRequestError', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 502 } as Response);
    await expect(putCiphertext('https://cdn.example/x', new Uint8Array([0]))).rejects.toMatchObject(
      {
        name: 'ApiRequestError',
        status: 502,
      },
    );
  });
});

describe('fetchCiphertext', () => {
  it('cdn hint · /media/download · returns bytes', async () => {
    process.env.EXPO_PUBLIC_MEDIA_BACKEND = 'cdn';
    const buf = new Uint8Array([7, 8, 9]).buffer;
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      arrayBuffer: () => Promise.resolve(buf),
    } as unknown as Response);
    const out = await fetchCiphertext('att-99');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://mock-server/media/download/att-99');
    expect(Array.from(out)).toEqual([7, 8, 9]);
  });

  it('local hint · /media/blob via requestBinary', async () => {
    process.env.EXPO_PUBLIC_MEDIA_BACKEND = 'local';
    mockRequestBinary.mockResolvedValueOnce(new Uint8Array([1, 2]));
    const out = await fetchCiphertext('att-1');
    expect(mockRequestBinary).toHaveBeenCalledWith('/media/blob/att-1');
    expect(Array.from(out)).toEqual([1, 2]);
  });

  it('auto · cdn 실패 시 · local 로 · fallback', async () => {
    // no hint → auto → tries cdn first, cdn fails, falls back to local.
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
    } as Response);
    mockRequestBinary.mockResolvedValueOnce(new Uint8Array([5, 5]));
    const out = await fetchCiphertext('att-x');
    expect(mockFetch).toHaveBeenCalledTimes(1); // cdn probe
    expect(mockRequestBinary).toHaveBeenCalledWith('/media/blob/att-x'); // fallback
    expect(Array.from(out)).toEqual([5, 5]);
  });
});

describe('deleteMedia', () => {
  it('DELETEs · best-effort · errors 는 · swallow', async () => {
    mockRequest.mockRejectedValueOnce(new Error('network down'));
    // Should NOT throw.
    await expect(deleteMedia('att-doomed')).resolves.toBeUndefined();
    expect(mockRequest).toHaveBeenCalledWith('/media/att-doomed', { method: 'DELETE' });
  });

  it('success · 200 · no throw', async () => {
    mockRequest.mockResolvedValueOnce(undefined);
    await deleteMedia('att-ok');
    expect(mockRequest).toHaveBeenCalledWith('/media/att-ok', { method: 'DELETE' });
  });
});
