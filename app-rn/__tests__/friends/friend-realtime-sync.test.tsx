import { QueryClient } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react-native';

import { friendsKeys } from '@/api/hooks/useFriends';
import {
  FRIEND_REALTIME_EVENT_TYPES,
  handleFriendRealtimeEvent,
  invalidateFriendQueries,
  useFriendRequestSync,
} from '@/features/friends/friend-realtime-sync';

import { createQueryWrapper, createTestQueryClient } from '../api/hooks/test-query-client';

// Capture the real onType handlers the hook registers so a case can drive an
// inbound WS frame directly (mirrors the secret-delete-routing socket mock).
const mockHandlers: Record<string, (event: unknown) => void> = {};
jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    connect: jest.fn(),
    onType: jest.fn((type: string, handler: (event: unknown) => void) => {
      mockHandlers[type] = handler;
      return jest.fn();
    }),
  },
}));

describe('FRIEND_REALTIME_EVENT_TYPES', () => {
  it('matches the legacy RemoteFriendsRepository event set (server `friend.*` pushes)', () => {
    expect([...FRIEND_REALTIME_EVENT_TYPES]).toEqual([
      'friend.request.created',
      'friend.request.accepted',
      'friend.request.rejected',
      'friend.removed',
    ]);
  });
});

describe('handleFriendRealtimeEvent', () => {
  it('invalidates and returns true for every recognized social-relation event', () => {
    for (const type of FRIEND_REALTIME_EVENT_TYPES) {
      const invalidate = jest.fn();
      expect(handleFriendRealtimeEvent(type, { invalidate })).toBe(true);
      expect(invalidate).toHaveBeenCalledTimes(1);
    }
  });

  it('is a no-op (returns false) for unrelated WS event types', () => {
    for (const type of ['message', 'signal', 'presence_change', 'my_rooms', 'ws_open']) {
      const invalidate = jest.fn();
      expect(handleFriendRealtimeEvent(type, { invalidate })).toBe(false);
      expect(invalidate).not.toHaveBeenCalled();
    }
  });
});

describe('invalidateFriendQueries', () => {
  it('invalidates both the requests and the list caches', () => {
    const client = createTestQueryClient();
    const spy = jest.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);

    invalidateFriendQueries(client);

    expect(spy).toHaveBeenCalledWith({ queryKey: ['friends', 'requests'] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['friends', 'list'] });
  });

  it('also invalidates sent requests, blocks and every open profile (2026-10-27)', () => {
    // 프로필이 관계 칸 · 서로 추가일 때만 오는 모듈 상태를 싣는다 — 상대가 추가 취소 · 차단
    // (`friend.removed`)하거나 수락하면 열린 프로필도 바로 바뀌어야 한다.
    const client = createTestQueryClient();
    const spy = jest.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);

    invalidateFriendQueries(client);

    expect(spy).toHaveBeenCalledWith({ queryKey: ['friends', 'sentRequests'] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['friends', 'blocks'] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['friends', 'profile'] });
  });

  it('marks real profile + blocks queries invalidated (prefix match, no mock)', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    await client.prefetchQuery({ queryKey: friendsKeys.profile('bob'), queryFn: async () => 'p' });
    await client.prefetchQuery({ queryKey: friendsKeys.blocks(), queryFn: async () => 'b' });

    invalidateFriendQueries(client);

    const isInvalidated = (queryKey: readonly unknown[]) =>
      client.getQueryCache().find({ queryKey, exact: true })?.state.isInvalidated;
    expect(isInvalidated(friendsKeys.profile('bob'))).toBe(true);
    expect(isInvalidated(friendsKeys.blocks())).toBe(true);

    client.clear();
  });

  // Guard against a silent key mismatch: prove the keys we pass actually mark the
  // REAL query shapes that useFriends/useFriendRequests register as invalidated.
  // `invalidateQueries` partial-matches by default in react-query v5, so the bare
  // `['friends','list']` key must catch every `friendsKeys.list(query)` variant.
  it('marks the real friends + requests + searched-list queries invalidated (no mock)', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    await client.prefetchQuery({ queryKey: friendsKeys.requests(), queryFn: async () => 'r' });
    await client.prefetchQuery({ queryKey: friendsKeys.list(), queryFn: async () => 'l' });
    await client.prefetchQuery({ queryKey: friendsKeys.list('bob'), queryFn: async () => 'lb' });

    invalidateFriendQueries(client);

    const isInvalidated = (queryKey: readonly unknown[]) =>
      client.getQueryCache().find({ queryKey, exact: true })?.state.isInvalidated;
    expect(isInvalidated(friendsKeys.requests())).toBe(true);
    expect(isInvalidated(friendsKeys.list())).toBe(true);
    expect(isInvalidated(friendsKeys.list('bob'))).toBe(true);

    client.clear();
  });
});

describe('useFriendRequestSync', () => {
  const anyFn = expect.any(Function);
  // One mount for the whole suite. Re-mounting per test corrupts the jest-expo /
  // React 19 renderer (see secret-delete-routing), so capture the handlers once.
  const queryClient = createTestQueryClient();
  const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);

  beforeAll(async () => {
    renderHook(() => useFriendRequestSync(), { wrapper: createQueryWrapper(queryClient) });
    // The subscription runs in a passive effect; wait until it has registered.
    await waitFor(() => {
      for (const type of FRIEND_REALTIME_EVENT_TYPES) expect(mockHandlers[type]).toEqual(anyFn);
    });
  });

  afterAll(() => {
    cleanup();
    queryClient.clear();
  });

  beforeEach(() => {
    invalidateSpy.mockClear();
  });

  it('subscribes to every friend realtime event type', () => {
    for (const type of FRIEND_REALTIME_EVENT_TYPES) {
      expect(mockHandlers[type]).toEqual(anyFn);
    }
  });

  it('invalidates the friends caches when a `friend.request.created` frame arrives', () => {
    act(() => mockHandlers['friend.request.created']({ type: 'friend.request.created' }));

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['friends', 'requests'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['friends', 'list'] });
  });

  it('also refreshes on `friend.request.accepted` (requester side)', () => {
    act(() => mockHandlers['friend.request.accepted']({ type: 'friend.request.accepted' }));

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['friends', 'requests'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['friends', 'list'] });
  });
});
