/**
 * 주변 찾기 임시 코드 요청 (2026-10-31 리뷰) — `fetchNearbyCode` · `resolveNearbyCodes`.
 *
 * 지키는 것:
 * - 실패를 가른다 — 404 · 405 는 옛 서버(`unsupported` · 다시 묻지 않는다), 그 밖(망 · 시간 초과 ·
 *   5xx)은 잠깐 실패(`transient` · 다시 묻는다). 예전에는 모두 null 로 삼켜 잠깐 실패도 옛 서버처럼
 *   다뤘고, 아이폰이 그 화면 내내 남에게 안 보였다.
 * - 두 요청 다 시간 제한(5초)을 건다 — 안 돌아오는 요청이 시작 · 풀기를 붙잡지 않게.
 */
import { ApiRequestError } from '@/api/client';
import {
  fetchNearbyCode,
  NEARBY_REQUEST_TIMEOUT_MS,
  resolveNearbyCodes,
} from '@/features/nearby/nearby-code';

const mockRequest = jest.fn();
jest.mock('@/api/client', () => {
  const actual = jest.requireActual<typeof import('@/api/client')>('@/api/client');
  return {
    ApiRequestError: actual.ApiRequestError,
    apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
  };
});

beforeEach(() => {
  mockRequest.mockReset();
});

describe('fetchNearbyCode', () => {
  it('받으면 code · 만료 시각, 시간 제한을 건다', async () => {
    mockRequest.mockResolvedValue({ code: '~abcdefg', expires_in_sec: 600 });
    await expect(fetchNearbyCode(() => 1_000)).resolves.toEqual({
      kind: 'code',
      code: '~abcdefg',
      expiresAt: 601_000,
    });
    expect(mockRequest).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ method: 'POST', timeoutMs: NEARBY_REQUEST_TIMEOUT_MS }),
    );
  });

  it.each([404, 405])('%i 면 옛 서버(unsupported)', async (status) => {
    mockRequest.mockRejectedValue(new ApiRequestError(status, 'Not Found'));
    await expect(fetchNearbyCode()).resolves.toEqual({ kind: 'unsupported' });
  });

  it.each([
    ['시간 초과', new ApiRequestError(0, 'request timed out')],
    ['서버 오류', new ApiRequestError(502, 'Bad Gateway')],
    ['망 끊김', new TypeError('Network request failed')],
  ])('%s 은 잠깐 실패(transient)', async (_label, error) => {
    mockRequest.mockRejectedValue(error);
    await expect(fetchNearbyCode()).resolves.toEqual({ kind: 'transient' });
  });
});

describe('resolveNearbyCodes', () => {
  it('시간 제한을 걸고, 실패는 ok:false(다시 묻는다) · 404 는 unsupported', async () => {
    mockRequest.mockResolvedValueOnce({ users: { '~aaaaaaa': 'u_hana' } });
    await expect(resolveNearbyCodes(['~aaaaaaa'])).resolves.toEqual({
      users: { '~aaaaaaa': 'u_hana' },
      ok: true,
      unsupported: false,
    });
    expect(mockRequest).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ timeoutMs: NEARBY_REQUEST_TIMEOUT_MS }),
    );

    mockRequest.mockRejectedValueOnce(new ApiRequestError(0, 'request timed out'));
    await expect(resolveNearbyCodes(['~aaaaaaa'])).resolves.toEqual({
      users: {},
      ok: false,
      unsupported: false,
    });

    mockRequest.mockRejectedValueOnce(new ApiRequestError(404, 'Not Found'));
    await expect(resolveNearbyCodes(['~aaaaaaa'])).resolves.toEqual({
      users: {},
      ok: true,
      unsupported: true,
    });
  });
});
