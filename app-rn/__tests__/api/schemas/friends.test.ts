import {
  addFriendRequestSchema,
  blockedUserSchema,
  blockUserResponseSchema,
  createFriendRequestResponseSchema,
  friendProfileSchema,
  friendRequestSchema,
  friendSummarySchema,
  userSearchResultSchema,
} from '@/api/schemas/friends';

import summaryFixture from '../fixtures/rest/friend_summary.json';
import requestFixture from '../fixtures/rest/friend_request.json';
import profileFixture from '../fixtures/rest/friend_profile.json';

describe('friendSummarySchema', () => {
  it('1. parses a real /friends item preserving types', () => {
    const parsed = friendSummarySchema.parse(summaryFixture);
    expect(parsed.user_id).toBe('bob');
    expect(parsed.is_favorite).toBe(false);
    expect(parsed.is_online).toBe(true);
    expect(parsed.profile_image_url).toBeNull();
  });

  it('2. applies is_favorite/is_online defaults on a minimal payload', () => {
    const parsed = friendSummarySchema.parse({
      user_id: 'carol',
      username: 'carol',
      nickname: 'Carol',
    });
    expect(parsed.is_favorite).toBe(false);
    expect(parsed.is_online).toBe(false);
    expect(parsed.profile_image_url).toBeUndefined();
  });

  it('3. tolerates and strips unknown keys', () => {
    const parsed = friendSummarySchema.parse({ ...summaryFixture, mutual_count: 3 });
    expect(parsed).not.toHaveProperty('mutual_count');
  });

  it('4. rejects when the required username is missing', () => {
    const { username: _omit, ...rest } = summaryFixture;
    expect(() => friendSummarySchema.parse(rest)).toThrow();
  });
});

describe('friendRequestSchema', () => {
  it('parses a request; from_user_id and created_at stay nullish', () => {
    const parsed = friendRequestSchema.parse(requestFixture);
    expect(parsed.request_id).toBe('follow-bob-alice');
    expect(parsed.from_user_id).toBe('bob');
    expect(parsed.status).toBe('pending');
  });

  it('defaults status to "pending" and accepts an absent from_user_id', () => {
    const parsed = friendRequestSchema.parse({
      request_id: 'follow-x-y',
      username: 'x',
      nickname: 'X',
    });
    expect(parsed.status).toBe('pending');
    expect(parsed.from_user_id).toBeUndefined();
    expect(parsed.created_at).toBeUndefined();
  });

  it('rejects when the required request_id is missing', () => {
    const { request_id: _omit, ...rest } = requestFixture;
    expect(() => friendRequestSchema.parse(rest)).toThrow();
  });
});

describe('friendProfileSchema', () => {
  it('parses a profile; bio nullish, is_online default', () => {
    const parsed = friendProfileSchema.parse(profileFixture);
    expect(parsed.bio).toBeNull();
    expect(parsed.is_online).toBe(false);
  });

  it('accepts server handle field (spec §3.6, §4.7)', () => {
    const parsed = friendProfileSchema.parse({
      ...profileFixture,
      handle: 'bob_the_builder',
    });
    expect(parsed.handle).toBe('bob_the_builder');
  });

  it('leaves handle nullish for legacy rows', () => {
    const { handle: _omit, ...noHandle } = { ...profileFixture, handle: undefined };
    const parsed = friendProfileSchema.parse(noHandle);
    // legacy 행은 handle 이 null 이거나 아예 없음 — 스키마는 이를 그대로 통과시킨다.
    expect(parsed.handle == null).toBe(true);
  });
});

describe('addFriendRequestSchema', () => {
  it('requires target_username', () => {
    expect(addFriendRequestSchema.parse({ target_username: 'bob' })).toEqual({
      target_username: 'bob',
    });
    expect(() => addFriendRequestSchema.parse({})).toThrow();
  });
});

/**
 * 한쪽 추가 · 비공개 · 차단 (2026-10-27) — 새 칸은 전부 덧붙임이다. 옛 서버 응답(칸 없음)이
 * 그대로 통과하고 예전 뜻으로 읽혀야 한다.
 */
describe('follow_state (요청 목록 줄)', () => {
  it('칸이 없으면(옛 서버) pending — 그 서버에서는 한쪽 Follow 가 전부 요청이었다', () => {
    expect(friendRequestSchema.parse(requestFixture).follow_state).toBe('pending');
  });

  it('pending · following 은 그대로, 모르는 값은 pending', () => {
    expect(friendRequestSchema.parse({ ...requestFixture, follow_state: 'following' })).toEqual(
      expect.objectContaining({ follow_state: 'following' }),
    );
    expect(friendRequestSchema.parse({ ...requestFixture, follow_state: 'pending' })).toEqual(
      expect.objectContaining({ follow_state: 'pending' }),
    );
    expect(friendRequestSchema.parse({ ...requestFixture, follow_state: 'muted' })).toEqual(
      expect.objectContaining({ follow_state: 'pending' }),
    );
  });
});

describe('createFriendRequestResponseSchema', () => {
  it('서로 추가가 된 결과(friend)를 받는다 — 목록 줄과 달리', () => {
    const parsed = createFriendRequestResponseSchema.parse({
      ...requestFixture,
      follow_state: 'friend',
    });
    expect(parsed.follow_state).toBe('friend');
    expect(parsed.status).toBe(requestFixture.status);
  });

  it('옛 서버(칸 없음) · 모르는 값은 undefined — 화면이 예전 문구를 쓴다', () => {
    expect(createFriendRequestResponseSchema.parse(requestFixture).follow_state).toBeUndefined();
    expect(
      createFriendRequestResponseSchema.parse({ ...requestFixture, follow_state: 'later' })
        .follow_state,
    ).toBeUndefined();
  });
});

describe('friendProfileSchema · 관계 칸', () => {
  it('옛 서버 프로필은 새 칸이 전부 undefined 다', () => {
    const parsed = friendProfileSchema.parse(profileFixture);
    expect(parsed.is_private).toBeUndefined();
    expect(parsed.follow_relation).toBeUndefined();
    expect(parsed.i_follow).toBeUndefined();
    expect(parsed.follows_me).toBeUndefined();
    expect(parsed.blocked_by_me).toBeUndefined();
    expect(parsed.can_message).toBeUndefined();
  });

  it('새 서버 칸을 읽고, 모르는 관계 값은 undefined 로 받는다(응답 전체를 버리지 않는다)', () => {
    const parsed = friendProfileSchema.parse({
      ...profileFixture,
      is_private: true,
      follow_relation: 'blocked',
      i_follow: false,
      follows_me: true,
      blocked_by_me: true,
      can_message: false,
    });
    expect(parsed).toEqual(
      expect.objectContaining({
        is_private: true,
        follow_relation: 'blocked',
        i_follow: false,
        follows_me: true,
        blocked_by_me: true,
        can_message: false,
      }),
    );
    expect(
      friendProfileSchema.parse({ ...profileFixture, follow_relation: 'close_friend' })
        .follow_relation,
    ).toBeUndefined();
  });
});

describe('userSearchResultSchema · 관계 칸', () => {
  const item = { user_id: 'u1', username: 'u1', nickname: 'A', relation: 'requested' };

  it('옛 relation 값은 그대로 두고 새 값은 follow_relation 에만 싣는다', () => {
    const parsed = userSearchResultSchema.parse({
      ...item,
      follow_relation: 'following',
      is_private: false,
    });
    expect(parsed.relation).toBe('requested');
    expect(parsed.follow_relation).toBe('following');
    expect(parsed.is_private).toBe(false);
  });

  it('옛 서버 결과는 새 칸이 없다', () => {
    const parsed = userSearchResultSchema.parse(item);
    expect(parsed.follow_relation).toBeUndefined();
    expect(parsed.is_private).toBeUndefined();
  });
});

describe('blockedUserSchema · blockUserResponseSchema', () => {
  it('GET /blocks 한 줄 — nickname 이 없으면 빈 문자열, blocked_at 은 선택', () => {
    expect(
      blockedUserSchema.parse({ user_id: 'u1', username: 'u1', handle: null, blocked_at: 'x' }),
    ).toEqual({ user_id: 'u1', username: 'u1', handle: null, nickname: '', blocked_at: 'x' });
  });

  it('POST /blocks 응답은 status + user', () => {
    const parsed = blockUserResponseSchema.parse({
      status: 'blocked',
      user: { user_id: 'u1', username: 'u1', nickname: 'A', profile_image_url: null },
    });
    expect(parsed.user.username).toBe('u1');
    expect(parsed.user.blocked_at).toBeUndefined();
  });
});
