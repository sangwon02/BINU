import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';

import {
  friendsKeys,
  useAcceptFriendRequest,
  useBlocks,
  useBlockUser,
  useCreateFriendRequest,
  useFollow,
  useFriendRequests,
  useFriends,
  useRejectFriendRequest,
  useUnblockUser,
  useUnfollow,
} from '@/api/hooks/useFriends';
import { isBlockedUser, useBlockedUsersStore } from '@/features/friends/blocked-users-store';

import { createQueryWrapper, createTestQueryClient, errJson, okJson } from './test-query-client';

import friendSummaryFixture from '../fixtures/rest/friend_summary.json';
import friendRequestFixture from '../fixtures/rest/friend_request.json';

describe('friendsKeys', () => {
  it('produces stable, namespaced query keys', () => {
    expect(friendsKeys.list()).toEqual(['friends', 'list', null]);
    expect(friendsKeys.list('bob')).toEqual(['friends', 'list', 'bob']);
    expect(friendsKeys.requests()).toEqual(['friends', 'requests']);
    expect(friendsKeys.profile('bob')).toEqual(['friends', 'profile', 'bob']);
    expect(friendsKeys.blocks()).toEqual(['friends', 'blocks']);
  });
});

describe('useFriends', () => {
  it('fetches /friends and returns the parsed list', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson([friendSummaryFixture]));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useFriends(), { wrapper: createQueryWrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data?.[0].username).toBe('bob');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/friends');
  });
});

describe('useFriendRequests', () => {
  it('fetches /friends/requests and returns the parsed list', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson([friendRequestFixture]));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useFriendRequests(), {
      wrapper: createQueryWrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data?.[0].request_id).toBe('follow-bob-alice');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/friends/requests');
  });
});

describe('useCreateFriendRequest', () => {
  it('POSTs {target_username} and parses the FriendRequest reply', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson(friendRequestFixture));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useCreateFriendRequest(), {
      wrapper: createQueryWrapper(),
    });
    await act(async () => {
      await result.current.mutateAsync('bob');
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/friends/requests');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ target_username: 'bob' });
  });
});

describe('useAcceptFriendRequest', () => {
  it('POSTs to the accept path for the given request id', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson(friendRequestFixture));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useAcceptFriendRequest(), {
      wrapper: createQueryWrapper(),
    });
    await act(async () => {
      await result.current.mutateAsync({ requestId: 'follow-bob-alice' });
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/friends/requests/follow-bob-alice/accept');
    expect(init.method).toBe('POST');
    // 수락은 body 없이 보낸다.
    expect(init.body).toBeUndefined();
  });
});

describe('useRejectFriendRequest', () => {
  it('POSTs to the reject path for the given request id without a body', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson(friendRequestFixture));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useRejectFriendRequest(), {
      wrapper: createQueryWrapper(),
    });
    await act(async () => {
      await result.current.mutateAsync({ requestId: 'follow-bob-alice' });
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/friends/requests/follow-bob-alice/reject');
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
  });
});

/**
 * 한쪽 추가 · 차단 훅 계약 (2026-10-27). 경로 · 메서드 · body, 결과 상태, 그리고 관계가 바뀐 뒤
 * 다시 받을 쿼리(친구 · 두 요청 목록 · 차단 · 프로필 전체).
 */
const RELATION_KEYS = [
  ['friends', 'list'],
  ['friends', 'requests'],
  ['friends', 'sentRequests'],
  ['friends', 'blocks'],
  ['friends', 'profile'],
];

function expectRelationInvalidated(spy: jest.SpyInstance) {
  for (const queryKey of RELATION_KEYS) expect(spy).toHaveBeenCalledWith({ queryKey });
}

describe('useFollow', () => {
  it('POST /friends/requests 의 결과 상태(follow_state)를 돌려주고 관계 쿼리를 다시 받는다', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        okJson({ ...friendRequestFixture, follow_state: 'following' }),
      ) as unknown as typeof fetch;
    const client = createTestQueryClient();
    const invalidate = jest.spyOn(client, 'invalidateQueries');

    const { result } = await renderHook(() => useFollow(), {
      wrapper: createQueryWrapper(client),
    });
    let response: Awaited<ReturnType<typeof result.current.mutateAsync>> | undefined;
    await act(async () => {
      response = await result.current.mutateAsync('bob');
    });

    expect(response?.follow_state).toBe('following');
    expectRelationInvalidated(invalidate);
  });

  it('옛 서버 응답(결과 상태 없음)은 undefined — 예전 이름(useCreateFriendRequest)도 같은 훅이다', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(okJson(friendRequestFixture)) as unknown as typeof fetch;
    const { result } = await renderHook(() => useCreateFriendRequest(), {
      wrapper: createQueryWrapper(),
    });
    let response: Awaited<ReturnType<typeof result.current.mutateAsync>> | undefined;
    await act(async () => {
      response = await result.current.mutateAsync('bob');
    });
    expect(response?.follow_state).toBeUndefined();
  });
});

describe('useUnfollow', () => {
  it('DELETE /follows/{username} — 내 줄만 지운다', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson({ status: 'unfollowed' }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const client = createTestQueryClient();
    const invalidate = jest.spyOn(client, 'invalidateQueries');

    const { result } = await renderHook(() => useUnfollow(), {
      wrapper: createQueryWrapper(client),
    });
    await act(async () => {
      await result.current.mutateAsync('bob');
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/follows/bob');
    expect(String(url)).not.toContain('/friends/');
    expect(init.method).toBe('DELETE');
    expectRelationInvalidated(invalidate);
  });
});

describe('차단 훅', () => {
  beforeEach(() => useBlockedUsersStore.getState().reset());

  it('useBlocks — GET /blocks 를 받아 동기 사본에 옮긴다', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(
        okJson([{ user_id: 'u_a', username: 'u_a', nickname: 'A', blocked_at: 'x' }]),
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useBlocks(), { wrapper: createQueryWrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(String(fetchMock.mock.calls[0][0])).toContain('/blocks');
    expect(result.current.data?.[0]?.username).toBe('u_a');
    await waitFor(() => expect(isBlockedUser('u_a')).toBe(true));
  });

  /**
   * 2026-10-29 — 예전에는 `retry: false` 라 첫 요청이 한 번 실패하면 동기 사본이 다음 무효화까지
   * 낡은 저장분(로그아웃 뒤 남은 사본)으로 남았다. 이제 앱 기본 재시도를 따른다(옛 서버는
   * `enabled` 가 막는다).
   */
  it('useBlocks — 한 번 실패해도 앱 기본 재시도로 다시 받아 동기 사본을 채운다', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(errJson(503, 'busy'))
      .mockResolvedValue(
        okJson([{ user_id: 'u_a', username: 'u_a', nickname: 'A', blocked_at: 'x' }]),
      );
    global.fetch = fetchMock as unknown as typeof fetch;
    // 앱 클라이언트와 같은 기본 재시도(1번) — 기다림만 없앤다.
    const client = new QueryClient({
      defaultOptions: { queries: { retry: 1, retryDelay: 0, gcTime: Infinity } },
    });

    const { result } = await renderHook(() => useBlocks(), {
      wrapper: createQueryWrapper(client),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(useBlockedUsersStore.getState().loaded).toBe(true));
    expect(isBlockedUser('u_a')).toBe(true);
  });

  it('useBlocks({ enabled: false }) 는 묻지 않는다 — 옛 서버', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    const { result } = await renderHook(() => useBlocks({ enabled: false }), {
      wrapper: createQueryWrapper(),
    });
    expect(result.current.data).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('useBlockUser — POST /blocks {target_username}, 성공하면 바로 동기 사본에 넣는다', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(
        okJson({ status: 'blocked', user: { user_id: 'u_a', username: 'u_a', nickname: 'A' } }),
      );
    global.fetch = fetchMock as unknown as typeof fetch;
    const client = createTestQueryClient();
    const invalidate = jest.spyOn(client, 'invalidateQueries');

    const { result } = await renderHook(() => useBlockUser(), {
      wrapper: createQueryWrapper(client),
    });
    await act(async () => {
      await result.current.mutateAsync('u_a');
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/blocks');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ target_username: 'u_a' });
    expect(isBlockedUser('u_a')).toBe(true);
    expectRelationInvalidated(invalidate);
  });

  it('useUnblockUser — DELETE /blocks/{username}, 동기 사본에서 뺀다', async () => {
    useBlockedUsersStore.getState().add('u_a');
    const fetchMock = jest.fn().mockResolvedValue(okJson({ status: 'unblocked' }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useUnblockUser(), {
      wrapper: createQueryWrapper(),
    });
    await act(async () => {
      await result.current.mutateAsync('u_a');
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/blocks/u_a');
    expect(init.method).toBe('DELETE');
    expect(isBlockedUser('u_a')).toBe(false);
  });
});

/**
 * 차단 · 해제는 동기 사본과 `['friends','blocks']` 캐시를 **같이** 고친다. 사본만 고치면 다시 받기가
 * 실패했을 때(재시도까지) 캐시에 옛 목록이 남고, 그 뒤 `useBlocks` 를 새로 다는 화면(방 · 프로필 ·
 * 검색)이 그 옛 목록으로 사본을 도로 덮는다 — 해제한 사람의 1:1 이 다시 버려지고, 방은 차단 화면으로
 * 굳는다.
 */
describe('차단 훅 · 캐시와 동기 사본이 어긋나지 않는다', () => {
  const blocked = (username: string, handle?: string) => ({
    user_id: username,
    username,
    handle: handle ?? null,
    nickname: username,
    blocked_at: 'x',
  });

  beforeEach(() => useBlockedUsersStore.getState().reset());

  it('해제 뒤 다시 받기가 실패해도, 새로 단 useBlocks 가 해제한 사람을 되살리지 않는다', async () => {
    useBlockedUsersStore.getState().replaceAll([{ username: 'u_a' }, { username: 'u_b' }]);
    const client = createTestQueryClient();
    client.setQueryData(['friends', 'blocks'], [blocked('u_a'), blocked('u_b')]);
    // DELETE 는 성공, 그 뒤 GET /blocks 는 전부 실패(네트워크 흔들림).
    global.fetch = jest.fn((_url: unknown, init?: { method?: string }) =>
      Promise.resolve(
        init?.method === 'DELETE' ? okJson({ status: 'unblocked' }) : errJson(500, 'boom'),
      ),
    ) as unknown as typeof fetch;

    const unblock = await renderHook(() => useUnblockUser(), {
      wrapper: createQueryWrapper(client),
    });
    await act(async () => {
      await unblock.result.current.mutateAsync('u_a');
    });
    expect(
      client.getQueryData<{ username: string }[]>(['friends', 'blocks'])?.map((u) => u.username),
    ).toEqual(['u_b']);

    // 방 · 프로필을 새로 연다 — 캐시를 사본에 옮긴다.
    await renderHook(() => useBlocks(), { wrapper: createQueryWrapper(client) });
    // 마운트하며 다시 받기가 나가고 실패한다 — 캐시 상태로 끝을 기다린다(훅 결과는 data 만 구독한다).
    await waitFor(() =>
      expect(client.getQueryState(['friends', 'blocks'])?.fetchStatus).toBe('idle'),
    );
    expect(isBlockedUser('u_a')).toBe(false);
    expect(isBlockedUser('u_b')).toBe(true);
  });

  it('핸들로 해제해도 캐시에서 빠진다', async () => {
    const client = createTestQueryClient();
    client.setQueryData(['friends', 'blocks'], [blocked('u_a', 'Alice'), blocked('u_b')]);
    global.fetch = jest
      .fn()
      .mockResolvedValue(okJson({ status: 'unblocked' })) as unknown as typeof fetch;
    jest.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);

    const { result } = await renderHook(() => useUnblockUser(), {
      wrapper: createQueryWrapper(client),
    });
    await act(async () => {
      await result.current.mutateAsync('@alice');
    });
    expect(
      client.getQueryData<{ username: string }[]>(['friends', 'blocks'])?.map((u) => u.username),
    ).toEqual(['u_b']);
  });

  it('차단 뒤 다시 받기가 실패해도, 새로 단 useBlocks 가 방금 차단한 사람을 빼지 않는다', async () => {
    const client = createTestQueryClient();
    client.setQueryData(['friends', 'blocks'], [blocked('u_b')]);
    global.fetch = jest.fn((_url: unknown, init?: { method?: string }) =>
      Promise.resolve(
        init?.method === 'POST'
          ? okJson({ status: 'blocked', user: { user_id: 'u_a', username: 'u_a', nickname: 'A' } })
          : errJson(500, 'boom'),
      ),
    ) as unknown as typeof fetch;

    const block = await renderHook(() => useBlockUser(), { wrapper: createQueryWrapper(client) });
    await act(async () => {
      await block.result.current.mutateAsync('u_a');
    });
    // 최근 차단이 먼저 — 서버 목록 순서와 같다.
    expect(
      client.getQueryData<{ username: string }[]>(['friends', 'blocks'])?.map((u) => u.username),
    ).toEqual(['u_a', 'u_b']);

    await renderHook(() => useBlocks(), { wrapper: createQueryWrapper(client) });
    // 마운트하며 다시 받기가 나가고 실패한다 — 캐시 상태로 끝을 기다린다(훅 결과는 data 만 구독한다).
    await waitFor(() =>
      expect(client.getQueryState(['friends', 'blocks'])?.fetchStatus).toBe('idle'),
    );
    expect(isBlockedUser('u_a')).toBe(true);
  });

  it('목록을 아직 안 받았으면(캐시 없음) 캐시를 만들지 않는다 — 다시 받기가 채운다', async () => {
    const client = createTestQueryClient();
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        okJson({ status: 'blocked', user: { user_id: 'u_a', username: 'u_a', nickname: 'A' } }),
      ) as unknown as typeof fetch;
    jest.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);

    const { result } = await renderHook(() => useBlockUser(), {
      wrapper: createQueryWrapper(client),
    });
    await act(async () => {
      await result.current.mutateAsync('u_a');
    });
    expect(client.getQueryData(['friends', 'blocks'])).toBeUndefined();
    expect(isBlockedUser('u_a')).toBe(true);
  });
});
