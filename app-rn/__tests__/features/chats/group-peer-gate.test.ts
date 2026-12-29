/**
 * 일반 1:1 방의 `친구 추가` 판정 — `cachedGroupPeer` · `loadGroupPeer` (2026-11-05).
 *
 * 설정 시트가 조회 훅 없이 전역 쿼리 캐시로 판정한다. 지키는 것:
 *   (1) 서로 추가한 친구는 언제나 된다 — `/me` · 보낸 줄을 묻지 않는다.
 *   (2) 모르는 서버면 친구가 아닌 사람은 안 된다 — 보낸 줄을 묻지 않는다.
 *   (3) 서버가 알면 내가 추가한 공개 계정만 된다. 승인 대기 · 나를 추가하기만 한 사람은 안 된다.
 *   (4) 캐시에 없으면 받아서 정하고, 끝내 못 받거나 시간을 넘기면 모름(null)이다.
 */
import { profileKeys } from '@/api/hooks/profile-keys';
import { friendsKeys } from '@/api/hooks/useFriends';
import { endpoints } from '@/api/endpoints';
import type { FriendRequest, FriendSummary } from '@/api/schemas/friends';
import {
  cachedGroupInvitePublic,
  cachedGroupPeer,
  loadGroupPeer,
} from '@/features/chats/secret-mutual-gate';
import { queryClient } from '@/lib/query-client';

const mockRequest = jest.fn(async (..._args: unknown[]): Promise<unknown> => []);
jest.mock('@/api/client', () => {
  const actual = jest.requireActual('@/api/client');
  return {
    ...actual,
    apiClient: { ...actual.apiClient, request: (...args: unknown[]) => mockRequest(...args) },
  };
});

function friend(username: string): FriendSummary {
  return {
    user_id: `uid-${username}`,
    username,
    handle: `${username}_h`,
    nickname: username,
    profile_image_url: null,
    is_favorite: false,
    is_online: false,
  };
}

function sentRow(username: string, followState: 'following' | 'pending'): FriendRequest {
  return {
    request_id: `follow-me-${username}`,
    username,
    handle: `${username}_h`,
    nickname: username,
    status: 'pending',
    follow_state: followState,
  } as FriendRequest;
}

const seedFriends = (list: FriendSummary[]) => queryClient.setQueryData(friendsKeys.list(), list);
const seedSent = (rows: FriendRequest[]) =>
  queryClient.setQueryData(friendsKeys.sentRequests(), rows);
const seedMe = (features?: string[]) =>
  queryClient.setQueryData(profileKeys.me(), { username: 'me', features });

/** 어떤 경로를 불렀는지 — 필요 없는 요청이 나가지 않음을 본다. */
function requestedPaths(): unknown[] {
  return mockRequest.mock.calls.map((call) => call[0]);
}

beforeEach(() => {
  mockRequest.mockReset();
  mockRequest.mockResolvedValue([]);
  queryClient.clear();
});

afterAll(() => queryClient.clear());

describe('cachedGroupPeer', () => {
  it('친구 목록이 없으면 모름이다', () => {
    expect(cachedGroupPeer('bob')).toBeNull();
  });

  it('서로 추가한 친구는 `/me` 없이도 된다 — user_id · 핸들 · 대소문자 무시', () => {
    seedFriends([friend('bob')]);

    for (const id of ['bob', 'BOB', 'uid-bob', 'Bob_H']) {
      expect(cachedGroupPeer(id)).toBe(true);
    }
  });

  it('친구가 아니고 `/me` 가 없으면 모름이다', () => {
    seedFriends([friend('carol')]);

    expect(cachedGroupPeer('bob')).toBeNull();
  });

  it('모르는 서버면 내가 추가한 사람도 안 된다', () => {
    seedFriends([friend('carol')]);
    seedMe(['contacts_sync']);
    seedSent([sentRow('bob', 'following')]);

    expect(cachedGroupPeer('bob')).toBe(false);
  });

  it('서버가 알아도 보낸 줄이 없으면 모름이다', () => {
    seedFriends([friend('carol')]);
    seedMe(['group_invite_public']);

    expect(cachedGroupPeer('bob')).toBeNull();
  });

  it('서버가 알면 공개 계정 한쪽 추가만 된다 — 승인 대기 · 목록 밖은 안 된다', () => {
    seedFriends([friend('carol')]);
    seedMe(['group_invite_public']);
    seedSent([sentRow('bob', 'following'), sentRow('erin', 'pending')]);

    expect(cachedGroupPeer('bob')).toBe(true);
    expect(cachedGroupPeer('BOB_h')).toBe(true);
    expect(cachedGroupPeer('erin')).toBe(false);
    expect(cachedGroupPeer('follower')).toBe(false);
  });

  it('받은 줄(나를 추가한 사람)은 보지 않는다', () => {
    seedFriends([friend('carol')]);
    seedMe(['group_invite_public']);
    seedSent([]);
    queryClient.setQueryData(friendsKeys.requests(), [sentRow('bob', 'following')]);

    expect(cachedGroupPeer('bob')).toBe(false);
  });
});

describe('cachedGroupInvitePublic', () => {
  it('`/me` 가 없으면 모르는 서버로 친다', () => {
    expect(cachedGroupInvitePublic()).toBe(false);
  });

  it('`/me` 의 features 를 따른다', () => {
    seedMe(['group_invite_public']);
    expect(cachedGroupInvitePublic()).toBe(true);
    seedMe(['contacts_sync']);
    expect(cachedGroupInvitePublic()).toBe(false);
  });
});

describe('loadGroupPeer', () => {
  it('친구면 `/me` 와 보낸 줄을 묻지 않는다', async () => {
    mockRequest.mockResolvedValueOnce([friend('bob')]);

    await expect(loadGroupPeer('bob')).resolves.toBe(true);

    expect(requestedPaths()).toEqual([endpoints.friends]);
  });

  it('모르는 서버면 보낸 줄을 묻지 않는다', async () => {
    seedFriends([friend('carol')]);
    mockRequest.mockResolvedValueOnce({ username: 'me' });

    await expect(loadGroupPeer('bob')).resolves.toBe(false);

    expect(requestedPaths()).toEqual([endpoints.me]);
  });

  it('서버가 알면 보낸 줄까지 받아서 정한다', async () => {
    seedFriends([friend('carol')]);
    seedMe(['group_invite_public']);
    mockRequest.mockResolvedValueOnce([sentRow('bob', 'following')]);

    await expect(loadGroupPeer('bob')).resolves.toBe(true);

    expect(requestedPaths()).toEqual([endpoints.friendRequestsSent]);
  });

  it('`/me` 를 못 받았고 친구가 아니면 모름이다 — 예전 문구로 막지 않고 다시 시도하게 한다', async () => {
    seedFriends([friend('carol')]);
    mockRequest.mockRejectedValue(new Error('offline'));

    await expect(loadGroupPeer('bob')).resolves.toBeNull();
  });

  it('요청이 매달리면 시간을 넘긴 뒤 모름이다', async () => {
    seedFriends([friend('carol')]);
    seedMe(['group_invite_public']);
    mockRequest.mockImplementation(() => new Promise(() => {}));

    await expect(loadGroupPeer('bob', 5)).resolves.toBeNull();
  });
});
