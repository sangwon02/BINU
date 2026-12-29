/**
 * `usePeerPrivacy` (2026-10-29) — 일반 1:1 방 상대가 비공개 계정인가.
 *
 * 지키는 것: 필요할 때(`enabled`)만 프로필을 묻는다, 모르면(조회 중 · 실패 · 옛 서버) null 이라 방이
 * 잠기지 않는다, 비공개로 잠근 동안에만 주기적으로 다시 물어 상대가 공개로 바꾸면 풀린다, 공개 ·
 * 친구 방은 다시 묻지 않는다.
 *
 * ⚠️ 이 저장소의 RNTL 은 render/act 가 비동기다(await 필수).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ApiRequestError, apiClient } from '@/api/client';
import { PEER_PRIVACY_POLL_MS, usePeerPrivacy } from '@/features/friends/use-peer-privacy';

const PEER = 'u_peer';

/** 서버 프로필 응답. `isPrivate` 가 undefined 면 옛 서버(칸 없음)다. */
function profile(isPrivate: boolean | undefined) {
  return {
    user_id: PEER,
    username: PEER,
    nickname: 'Peer',
    ...(isPrivate !== undefined && { is_private: isPrivate }),
  };
}

let respond: () => Promise<unknown>;
let request: jest.SpyInstance;
let queryClient: QueryClient;
function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  respond = () => Promise.resolve(profile(true));
  request = jest
    .spyOn(apiClient, 'request')
    .mockImplementation(((_path: string, options: { schema: { parse: (v: unknown) => unknown } }) =>
      respond().then((body) => options.schema.parse(body))) as never);
});

afterEach(() => {
  request.mockRestore();
  queryClient.clear();
  jest.useRealTimers();
});

async function renderPrivacy(username: string | null, enabled: boolean) {
  return renderHook(({ u, on }: { u: string | null; on: boolean }) => usePeerPrivacy(u, on), {
    wrapper,
    initialProps: { u: username, on: enabled },
  });
}

describe('usePeerPrivacy', () => {
  it('enabled 가 거짓이면 묻지 않고 null 이다', async () => {
    const { result } = await renderPrivacy(PEER, false);
    expect(result.current).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('상대를 모르면(빈 값) 묻지 않는다', async () => {
    const { result } = await renderPrivacy(null, true);
    expect(result.current).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('프로필의 is_private 를 돌려준다 — 받기 전에는 null(모름)', async () => {
    const { result } = await renderPrivacy(PEER, true);
    await waitFor(() => expect(result.current).toBe(true));
    expect(request).toHaveBeenCalledWith(`/friends/${PEER}`, expect.any(Object));

    respond = () => Promise.resolve(profile(false));
    queryClient.clear();
    const pub = await renderPrivacy(PEER, true);
    await waitFor(() => expect(pub.result.current).toBe(false));
  });

  it('옛 서버(is_private 없음) · 조회 실패는 null — 잠그지 않는다', async () => {
    respond = () => Promise.resolve(profile(undefined));
    const old = await renderPrivacy(PEER, true);
    await waitFor(() => expect(request).toHaveBeenCalled());
    await waitFor(() =>
      expect(queryClient.getQueryState(['friends', 'profile', PEER])?.status).toBe('success'),
    );
    expect(old.result.current).toBeNull();

    queryClient.clear();
    respond = () => Promise.reject(new ApiRequestError(404, 'Friend not found'));
    const failed = await renderPrivacy(PEER, true);
    await waitFor(() =>
      expect(queryClient.getQueryState(['friends', 'profile', PEER])?.status).toBe('error'),
    );
    expect(failed.result.current).toBeNull();
  });

  it('비공개로 잠근 동안에만 다시 묻는다 — 상대가 공개로 바꾸면 풀린다, 그 뒤로는 묻지 않는다', async () => {
    jest.useFakeTimers();
    const { result } = await renderPrivacy(PEER, true);
    await waitFor(() => expect(result.current).toBe(true));
    expect(request).toHaveBeenCalledTimes(1);

    // 상대가 공개로 바꿨다 — 다음 주기에 다시 받아 풀린다.
    respond = () => Promise.resolve(profile(false));
    await act(async () => {
      jest.advanceTimersByTime(PEER_PRIVACY_POLL_MS);
    });
    await waitFor(() => expect(result.current).toBe(false));
    expect(request).toHaveBeenCalledTimes(2);

    // 공개면 더 묻지 않는다.
    await act(async () => {
      jest.advanceTimersByTime(PEER_PRIVACY_POLL_MS * 3);
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('enabled 가 꺼지면(친구가 됨 등) null 로 돌아가고 더 묻지 않는다', async () => {
    jest.useFakeTimers();
    const view = await renderPrivacy(PEER, true);
    await waitFor(() => expect(view.result.current).toBe(true));
    await view.rerender({ u: PEER, on: false });
    expect(view.result.current).toBeNull();
    const calls = request.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(PEER_PRIVACY_POLL_MS * 3);
    });
    expect(request).toHaveBeenCalledTimes(calls);
  });

  /**
   * 2026-10-29 — 승인 대기 방에서 상대가 공개로 바꾸면 서버는 대기 중인 요청을 모두 승인한다(WS 알림
   * 없음). 비공개 → 공개를 보면 관계 목록을 다시 받게 해 승인 대기를 추가함 · 친구로 맞춘다.
   */
  it('비공개 → 공개로 바뀌면 관계 목록(친구 · 두 요청)을 다시 받게 한다', async () => {
    jest.useFakeTimers();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const { result } = await renderPrivacy(PEER, true);
    await waitFor(() => expect(result.current).toBe(true));
    expect(invalidate).not.toHaveBeenCalled();

    respond = () => Promise.resolve(profile(false));
    await act(async () => {
      jest.advanceTimersByTime(PEER_PRIVACY_POLL_MS);
    });
    await waitFor(() => expect(result.current).toBe(false));

    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([
        ['friends', 'list'],
        ['friends', 'requests'],
        ['friends', 'sentRequests'],
      ]),
    );
    expect(keys).toHaveLength(3);
  });

  it('처음부터 공개 · 모름 · 꺼짐(null)으로 바뀌는 것은 다시 받게 하지 않는다', async () => {
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    respond = () => Promise.resolve(profile(false));
    const pub = await renderPrivacy(PEER, true);
    await waitFor(() => expect(pub.result.current).toBe(false));

    queryClient.clear();
    respond = () => Promise.resolve(profile(true));
    const locked = await renderPrivacy(PEER, true);
    await waitFor(() => expect(locked.result.current).toBe(true));
    await locked.rerender({ u: PEER, on: false });
    expect(locked.result.current).toBeNull();

    expect(invalidate).not.toHaveBeenCalled();
  });
});
