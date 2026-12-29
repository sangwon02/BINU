import { ApiRequestError, getAuthToken } from '@/api/client';
import {
  closeDrmViewer,
  drmProtectTimeoutMs,
  openDrmViewer,
  protectDrmFile,
  validateDrmViewer,
  renderDrmPage,
} from '@/features/media/drm-client';
import {
  assertDrmSize,
  drmFilename,
  DRM_EXTENSIONS,
  DRM_MAX_BYTES,
  isDrmSupportedFile,
} from '@/features/media/drm-policy';
import { useLanguageStore } from '@/features/i18n/language-store';

jest.mock('@/api/client', () => {
  const actual = jest.requireActual('@/api/client');
  return {
    ApiRequestError: actual.ApiRequestError,
    withinDeadline: actual.withinDeadline,
    getAuthToken: jest.fn(() => 'session'),
    serverBaseUrl: 'https://example.com',
  };
});

const mockFetch = jest.fn();
const originalFetch = global.fetch;
const documentId = 'a'.repeat(32);
const viewerId = 'v'.repeat(32);
const viewer = () => ({
  viewer_id: viewerId,
  page_transport: 'native-encrypted-v1',
  expires: Date.now() / 1000 + 300,
  name: 'a.pdf',
  pages: 1,
});
const protectedResponse = () => ({
  ok: true,
  headers: new Headers({ 'x-document-id': documentId, 'x-drm-format': 'binu-file-v2' }),
  arrayBuffer: async () =>
    Uint8Array.from([66, 73, 78, 85, 0, 0, 0, 2, ...Array(40).fill(0)]).buffer,
});

beforeEach(() => {
  global.fetch = mockFetch;
  mockFetch.mockReset();
  jest.mocked(getAuthToken).mockReturnValue('session');
});
afterAll(() => {
  global.fetch = originalFetch;
});

it.each(DRM_EXTENSIONS)('accepts supported extension %s', (ext) => {
  expect(drmFilename(`document.${ext.toUpperCase()}`, 'application/octet-stream')).toContain('.');
});
it.each(['a.mp4', 'a.mp3', 'a.bdrm', 'a.binu', 'a.svg', 'a.pdf.exe'])('rejects %s', (name) => {
  expect(() => drmFilename(name, 'application/pdf')).toThrow(
    'can’t be opened in the protected viewer',
  );
});
it.each(['a.mp4', 'a.mp3', 'a.hwp', 'a.zip', 'a.pdf.exe'])(
  'routes %s outside DRM without treating its MIME as an extension',
  (name) => {
    expect(isDrmSupportedFile(name, 'application/pdf')).toBe(false);
  },
);
it('uses MIME only when the picker did not provide a filename', () => {
  expect(isDrmSupportedFile(undefined, 'application/pdf')).toBe(true);
  expect(isDrmSupportedFile('contract.docx', 'application/octet-stream')).toBe(true);
});
it('enforces the DRM size cap', () => {
  expect(() => assertDrmSize(DRM_MAX_BYTES)).not.toThrow();
  expect(() => assertDrmSize(DRM_MAX_BYTES + 1)).toThrow('This file is too large.');
});
it('keeps the Korean DRM policy errors in Korean mode', () => {
  useLanguageStore.setState({ language: 'ko' });
  expect(() => assertDrmSize(DRM_MAX_BYTES + 1)).toThrow(
    '파일이 너무 커요. 25MB까지 보낼 수 있어요.',
  );
  expect(() => drmFilename('a.mp4', 'application/pdf')).toThrow('보호 뷰어에서 열 수 없습니다');
});
it('distinguishes oversized files from unsupported or damaged files', async () => {
  mockFetch.mockResolvedValueOnce({ ok: false, status: 413 });
  await expect(protectDrmFile('a.jpg', new Uint8Array([1]), ['bob'])).rejects.toThrow(
    'This file is too large.',
  );
  mockFetch.mockResolvedValueOnce({ ok: false, status: 422 });
  await expect(protectDrmFile('a.jpg', new Uint8Array([1]), ['bob'])).rejects.toThrow(
    'This file is unsupported or damaged.',
  );
});
it('서버 413 은 앱의 크기 검사를 지난 파일이라 25MB 한도를 말하지 않는다', async () => {
  mockFetch.mockResolvedValueOnce({ ok: false, status: 413 });
  const error = await protectDrmFile('a.jpg', new Uint8Array([1]), ['bob']).catch(
    (e: unknown) => e as Error,
  );
  expect((error as Error).message).toBe('This file is too large.');
});
it('reports a full server queue as busy, not as a connection failure', async () => {
  mockFetch.mockResolvedValueOnce({ ok: false, status: 429 });
  await expect(protectDrmFile('a.jpg', new Uint8Array([1]), ['bob'])).rejects.toThrow(
    'The file server is busy.',
  );
});
it('protects through BINU and grants only deduplicated intended readers', async () => {
  mockFetch.mockResolvedValueOnce(protectedResponse()).mockResolvedValue({ ok: true });
  const file = await protectDrmFile('a.pdf', new Uint8Array([1]), ['bob', 'bob', 'charlie']);
  expect(file.id).toBe(documentId);
  expect(mockFetch).toHaveBeenNthCalledWith(
    1,
    'https://example.com/drm/files?filename=a.pdf',
    expect.objectContaining({ method: 'POST', credentials: 'omit' }),
  );
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(mockFetch.mock.calls[0][1].headers['X-DRM-Readers']).toBe('["bob","charlie"]');
});

it('rejects invalid recipients before uploading', async () => {
  await expect(protectDrmFile('a.pdf', new Uint8Array([1]), [])).rejects.toThrow();
  expect(mockFetch).not.toHaveBeenCalled();
});
it('rejects a malformed encrypted package', async () => {
  mockFetch
    .mockResolvedValueOnce({ ...protectedResponse(), arrayBuffer: async () => new ArrayBuffer(48) })
    .mockResolvedValue({ ok: true });
  await expect(protectDrmFile('a.pdf', new Uint8Array([1]), ['bob'])).rejects.toThrow(
    'valid protected file',
  );
  expect(mockFetch).toHaveBeenCalledTimes(1);
});
describe('protectDrmFile · 시간 제한 (2026-10-23 · 비밀방 문서가 암호화 중에서 안 끝남)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  /** 끝났는지(성공·실패)를 기다리지 않고 들여다본다 — 제한이 없으면 영영 'pending' 이다. */
  function track(work: Promise<unknown>) {
    const state: { value: unknown } = { value: 'pending' };
    work.then(
      (result) => (state.value = result),
      (error: unknown) => (state.value = error),
    );
    return state;
  }

  it('서버가 스스로 답하는 상한(중계 300초)보다 넉넉하게 잡는다', () => {
    expect(drmProtectTimeoutMs(1)).toBeGreaterThanOrEqual(360_000);
    // 큰 파일은 올리고 내려받는 시간만큼 더 기다린다.
    expect(drmProtectTimeoutMs(25 * 1024 * 1024)).toBeGreaterThan(drmProtectTimeoutMs(1) + 600_000);
  });

  it('응답이 영영 안 오면 제한 시간에 끊고 시간 초과로 던진다', async () => {
    jest.useFakeTimers();
    let signal: AbortSignal | undefined;
    mockFetch.mockImplementation(
      (_url: string, init: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal = init.signal;
          init.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
        }),
    );
    const outcome = track(protectDrmFile('a.docx', new Uint8Array([1]), ['bob']));
    await jest.advanceTimersByTimeAsync(drmProtectTimeoutMs(1) - 1_000);
    expect(outcome.value).toBe('pending');
    expect(signal?.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(signal?.aborted).toBe(true);
    expect(outcome.value).toBeInstanceOf(ApiRequestError);
    expect((outcome.value as ApiRequestError).status).toBe(0);
  });

  it('끊어도(abort) 요청이 안 끝나는 경우도 시간 초과로 던진다', async () => {
    jest.useFakeTimers();
    mockFetch.mockImplementation(() => new Promise(() => undefined));
    const outcome = track(protectDrmFile('a.docx', new Uint8Array([1]), ['bob']));
    await jest.advanceTimersByTimeAsync(drmProtectTimeoutMs(1) + 2_000);
    expect(outcome.value).toBeInstanceOf(ApiRequestError);
  });

  it('응답은 왔는데 보호 파일 본문 읽기가 안 끝나도 시간 초과로 던진다', async () => {
    jest.useFakeTimers();
    mockFetch.mockResolvedValueOnce({
      ...protectedResponse(),
      arrayBuffer: () => new Promise(() => undefined),
    });
    const outcome = track(protectDrmFile('a.docx', new Uint8Array([1]), ['bob']));
    await jest.advanceTimersByTimeAsync(drmProtectTimeoutMs(1));
    expect(outcome.value).toBeInstanceOf(ApiRequestError);
  });

  it('느려도 서버 상한 안에 끝나는 변환은 그대로 성공한다', async () => {
    jest.useFakeTimers();
    mockFetch.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(protectedResponse()), 299_000)),
    );
    const outcome = track(protectDrmFile('a.docx', new Uint8Array([1]), ['bob']));
    await jest.advanceTimersByTimeAsync(299_000);
    expect(outcome.value).toMatchObject({ id: documentId });
  });
});

it('distinguishes a missing BINU upload route from file permission failure', async () => {
  mockFetch.mockResolvedValue({ ok: false, status: 404 });
  await expect(protectDrmFile('a.pdf', new Uint8Array([1]), ['bob'])).rejects.toThrow(
    'File upload isn’t available',
  );
});
it('accepts only a live native encrypted viewer contract', () => {
  expect(validateDrmViewer(viewer()).viewer_id).toBe(viewerId);
  expect(() => validateDrmViewer({ ...viewer(), page_transport: 'native-upload-v1' })).toThrow();
  expect(() => validateDrmViewer({ ...viewer(), expires: 0 })).toThrow();
});
it('binds the viewer to the native public key', async () => {
  // 응답과 기대값을 한 객체로 — `viewer()` 를 두 번 부르면 그 사이 1ms 가 지날 때
  // `expires` 가 어긋나 부하가 큰 전체 실행에서만 실패했다 (2026-10-21).
  const expected = viewer();
  mockFetch.mockResolvedValueOnce({
    ok: true,
    json: async () => expected,
  });
  const publicKey = 'A'.repeat(87);
  await expect(openDrmViewer(new Uint8Array([1]), 'session', publicKey)).resolves.toMatchObject(
    expected,
  );
  expect(mockFetch.mock.calls[0][1].headers['X-DRM-Viewer-Key']).toBe(publicKey);
});
it('does not send invalid viewer identifiers', async () => {
  await closeDrmViewer('../anything', 'session');
  expect(mockFetch).not.toHaveBeenCalled();
});

it('uploads the complete encrypted package for each page through BINU', async () => {
  mockFetch.mockResolvedValue({
    ok: true,
    headers: new Headers({ 'content-type': 'application/vnd.binu.drm-page' }),
    arrayBuffer: async () =>
      new Uint8Array([66, 73, 78, 85, 80, 71, 48, 49, ...Array(94).fill(0)]).buffer,
  });
  const bytes = new Uint8Array([66, 73, 78, 85]);
  const signal = new AbortController().signal;
  for (const page of [1, 2]) await renderDrmPage(viewerId, page, bytes, 'session', signal);
  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect(mockFetch).toHaveBeenLastCalledWith(
    `https://example.com/drm/viewers/${viewerId}/pages/2`,
    expect.objectContaining({ method: 'POST', body: bytes, signal }),
  );
});

it('rejects old cached-file viewer contracts', () => {
  expect(() => validateDrmViewer({ ...viewer(), page_transport: undefined })).toThrow();
});

it('does not accept a plaintext page response', async () => {
  mockFetch.mockResolvedValue({ ok: true, headers: new Headers({ 'content-type': 'text/html' }) });
  await expect(
    renderDrmPage(viewerId, 1, new Uint8Array(1), 'session', new AbortController().signal),
  ).rejects.toThrow('page response');
});
