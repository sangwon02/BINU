import { act, renderHook, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { createApiClient } from '@/api/client';
import { endpoints, publicPaths } from '@/api/endpoints';
import {
  fetchActiveNotices,
  newestActiveNotice,
  noticesKeys,
  useActiveNotice,
  type NoticeSnapshot,
} from '@/api/hooks/useNotices';
import { activeNoticesResponseSchema, noticeSchema } from '@/api/schemas/notices';

import { createQueryWrapper, createTestQueryClient, errJson, okJson } from './test-query-client';

let mockFocused = true;
jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    const { useEffect } = jest.requireActual<typeof import('react')>('react');
    const focused = mockFocused;
    useEffect(() => {
      if (focused) return effect();
    }, [effect, focused]);
  },
}));

const NOTICE = {
  id: '점검-1',
  title: '서비스 점검 안내',
  body: '첫 번째 줄\n두 번째 줄',
  starts_at: '2026-11-10T11:00:00+09:00',
  ends_at: '2026-11-10T12:01:00+09:00',
};
const RESPONSE = { notices: [NOTICE], server_time: '2026-11-10T12:00:00+09:00' };

describe('운영자 공지 응답 검증', () => {
  it('본문 줄바꿈·시간대·무기한 종료를 그대로 받는다', () => {
    expect(activeNoticesResponseSchema.parse(RESPONSE)).toEqual(RESPONSE);
    expect(noticeSchema.parse({ ...NOTICE, ends_at: null }).ends_at).toBeNull();
    expect(noticeSchema.parse({ ...NOTICE, starts_at: '2026-11-10T02:00:00Z' })).toBeTruthy();
    expect(activeNoticesResponseSchema.parse({ ...RESPONSE, notices: [] }).notices).toEqual([]);
  });

  it.each([
    { title: '' },
    { title: '가'.repeat(161) },
    { body: '가'.repeat(20_001) },
    { body: 42 },
    { starts_at: '2026-11-10T11:00:00' },
    { starts_at: '날짜오류' },
    { ends_at: NOTICE.starts_at },
    { ends_at: '2026-11-09T02:00:00Z' },
  ])('잘못된 항목을 응답으로 사용하지 않는다: %j', (change) => {
    expect(noticeSchema.safeParse({ ...NOTICE, ...change }).success).toBe(false);
  });

  it('서버 시각 또는 공지 목록이 없으면 거부한다', () => {
    expect(activeNoticesResponseSchema.safeParse({ notices: [NOTICE] }).success).toBe(false);
    expect(activeNoticesResponseSchema.safeParse({ ...RESPONSE, notices: null }).success).toBe(
      false,
    );
  });
});

describe('표시 기간과 최신 공지', () => {
  const snapshot: NoticeSnapshot = { response: RESPONSE, receivedAt: 1_000 };

  it('기기의 절대 시각 대신 서버 시각과 수신 후 경과 시간을 쓴다', () => {
    expect(newestActiveNotice(snapshot, 1_000)?.id).toBe(NOTICE.id);
    expect(newestActiveNotice(snapshot, 60_999)?.id).toBe(NOTICE.id);
    expect(newestActiveNotice(snapshot, 61_000)).toBeNull();
  });

  it('시작은 포함하고 종료는 제외하며, 남은 공지 중 최신을 고른다', () => {
    const entries = [
      { ...NOTICE, id: '이전', ends_at: null },
      { ...NOTICE, id: '종료', ends_at: RESPONSE.server_time },
      { ...NOTICE, id: '예정', starts_at: '2026-11-10T12:00:01+09:00' },
      { ...NOTICE, id: '최신', starts_at: '2026-11-09T22:00:00-05:00' },
    ];
    const data = { ...snapshot, response: { ...RESPONSE, notices: entries } };
    expect(newestActiveNotice(data, 1_000)?.id).toBe('최신');
    expect(newestActiveNotice(data, 2_000)?.id).toBe('예정');
    expect(newestActiveNotice(data, 61_000)?.id).toBe('이전');
    expect(entries[0].id).toBe('이전');
  });

  it('빈 결과와 실패는 공지가 없다', () => {
    expect(newestActiveNotice(null)).toBeNull();
    expect(newestActiveNotice(undefined)).toBeNull();
    expect(newestActiveNotice({ ...snapshot, response: { ...RESPONSE, notices: [] } })).toBeNull();
  });
});

describe('공개 공지 조회와 화면 갱신', () => {
  const originalFetch = global.fetch;
  let foreground: ((state: AppStateStatus) => void) | undefined;
  let removeListener: jest.Mock;

  beforeEach(() => {
    mockFocused = true;
    foreground = undefined;
    removeListener = jest.fn();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
      foreground = listener;
      return { remove: removeListener };
    });
    global.fetch = jest.fn().mockResolvedValue(okJson(RESPONSE));
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('기존 클라이언트로 인증 없이 요청하고 응답을 검증한다', async () => {
    const onUnauthorized = jest.fn();
    const client = createApiClient({
      baseUrl: 'https://example.test',
      getToken: () => '토큰',
      onUnauthorized,
    });
    expect((await fetchActiveNotices(client))?.response).toEqual(RESPONSE);
    expect(endpoints.activeNotices).toBe('/notices/active');
    expect(publicPaths).toContain(endpoints.activeNotices);
    expect(global.fetch).toHaveBeenCalledWith(
      'https://example.test/notices/active',
      expect.objectContaining({
        headers: { 'Content-Type': 'application/json' },
        signal: expect.anything(),
      }),
    );
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it.each([404, 500, 401])('HTTP %s는 빈 결과이며 인증 상태를 건드리지 않는다', async (status) => {
    global.fetch = jest.fn().mockResolvedValue(errJson(status, '오류'));
    const onUnauthorized = jest.fn();
    const client = createApiClient({
      baseUrl: 'https://example.test',
      getToken: () => '토큰',
      onUnauthorized,
    });
    expect(await fetchActiveNotices(client)).toBeNull();
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('잘못된 JSON·응답 형식·통신 실패도 빈 결과다', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('형식 오류');
      },
    });
    expect(await fetchActiveNotices()).toBeNull();
    global.fetch = jest.fn().mockResolvedValue(okJson({ notices: [NOTICE] }));
    expect(await fetchActiveNotices()).toBeNull();
    global.fetch = jest.fn().mockRejectedValue(new TypeError('통신 실패'));
    expect(await fetchActiveNotices()).toBeNull();
  });

  it('응답하지 않는 요청도 시간 제한 후 조용히 끝난다', async () => {
    jest.useFakeTimers();
    global.fetch = jest.fn(() => new Promise<Response>(() => {}));
    const pending = fetchActiveNotices();
    // 공용 클라이언트의 네트워크 제한 5초와 본문 읽기 여유 2초.
    await jest.advanceTimersByTimeAsync(7_001);
    expect(await pending).toBeNull();
  });

  it('첫 포커스·화면 복귀·앱 포그라운드에서만 다시 조회하고 구독을 해제한다', async () => {
    const { result, rerender, unmount } = await renderHook(() => useActiveNotice(), {
      wrapper: createQueryWrapper(),
    });
    await waitFor(() => expect(result.current?.id).toBe(NOTICE.id));
    expect(global.fetch).toHaveBeenCalledTimes(1);

    await act(() => foreground?.('background'));
    expect(global.fetch).toHaveBeenCalledTimes(1);
    await act(() => foreground?.('active'));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2));

    mockFocused = false;
    await rerender({});
    expect(removeListener).toHaveBeenCalledTimes(1);
    mockFocused = true;
    await rerender({});
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(3));
    await unmount();
    expect(removeListener).toHaveBeenCalledTimes(2);
  });

  it('포커스가 없는 화면에서는 요청하지 않는다', async () => {
    mockFocused = false;
    const { result } = await renderHook(() => useActiveNotice(), { wrapper: createQueryWrapper() });
    expect(result.current).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it.each(['빈 목록', '404', '통신 실패'])(
    '갱신 결과가 %s이면 캐시의 이전 공지도 치운다',
    async (outcome) => {
      const client = createTestQueryClient();
      const { result } = await renderHook(() => useActiveNotice(), {
        wrapper: createQueryWrapper(client),
      });
      await waitFor(() => expect(result.current?.id).toBe(NOTICE.id));
      global.fetch =
        outcome === '통신 실패'
          ? jest.fn().mockRejectedValue(new Error('통신 실패'))
          : jest
              .fn()
              .mockResolvedValue(
                outcome === '404' ? errJson(404, '없음') : okJson({ ...RESPONSE, notices: [] }),
              );
      await act(() => foreground?.('active'));
      await waitFor(() => expect(result.current).toBeNull());
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(client.getQueryState(noticesKeys.active())?.status).toBe('success');
    },
  );

  it('화면을 계속 보고 있어도 종료 시각에 이전 무기한 공지로 전환한다', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    const older = { ...NOTICE, id: '무기한', starts_at: '2026-11-10T01:00:00Z', ends_at: null };
    global.fetch = jest.fn().mockResolvedValue(okJson({ ...RESPONSE, notices: [older, NOTICE] }));
    const { result } = await renderHook(() => useActiveNotice(), { wrapper: createQueryWrapper() });
    await waitFor(() => expect(result.current?.id).toBe(NOTICE.id));
    await act(() => jest.advanceTimersByTimeAsync(60_000));
    expect(result.current?.id).toBe('무기한');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('마지막 공지가 만료되면 새 요청 없이 비운다', async () => {
    jest.useFakeTimers();
    const { result, unmount } = await renderHook(() => useActiveNotice(), {
      wrapper: createQueryWrapper(),
    });
    await waitFor(() => expect(result.current?.id).toBe(NOTICE.id));
    await act(() => jest.advanceTimersByTimeAsync(60_000));
    expect(result.current).toBeNull();
    await unmount();
  });
});
