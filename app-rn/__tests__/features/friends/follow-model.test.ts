/**
 * 한쪽 추가 · 비공개 계정의 순수 규칙 (2026-10-27).
 *
 * 요청 목록 줄의 `follow_state` 로 승인 대기(`pending`)와 이미 유효한 추가(`following`)를 가른다.
 * 옛 서버 줄은 그 칸이 없어 스키마가 `pending` 으로 채운다 — 그래서 옛 서버에서는 결과가 예전과
 * 같아야 한다(추가함 · 나를 추가함이 생기지 않는다).
 */
import type { FriendRequest, FriendSummary } from '@/api/schemas/friends';
import {
  countPendingRequests,
  countUnseenFollowers,
  followingToSummary,
  followNeedsApproval,
  followRequestId,
  followResultMessage,
  isActiveFollow,
  mergeAddedPeople,
  splitRequests,
} from '@/features/friends/follow-model';
import {
  EMPTY_ROW_MARKS,
  existingRowMark,
  requestRowKey,
  toRowMarks,
} from '@/features/friends/request-row-marks';
import { useLanguageStore } from '@/features/i18n/language-store';

function req(username: string, state?: 'pending' | 'following'): FriendRequest {
  return {
    request_id: `follow-me-${username}`,
    from_user_id: username,
    username,
    handle: `${username}_h`,
    nickname: username.toUpperCase(),
    status: 'pending',
    ...(state !== undefined && { follow_state: state }),
  } as FriendRequest;
}

function friend(username: string): FriendSummary {
  return {
    user_id: username,
    username,
    handle: null,
    nickname: username,
    is_favorite: false,
    is_online: true,
  };
}

describe('isActiveFollow · splitRequests', () => {
  it('following 만 유효한 추가 — pending · 칸 없음(옛 서버)은 요청', () => {
    expect(isActiveFollow(req('a', 'following'))).toBe(true);
    expect(isActiveFollow(req('a', 'pending'))).toBe(false);
    expect(isActiveFollow(req('a'))).toBe(false);
  });

  it('서버 순서를 지키며 둘로 가른다', () => {
    const { pending, following } = splitRequests([
      req('a', 'following'),
      req('b'),
      req('c', 'pending'),
      req('d', 'following'),
    ]);
    expect(pending.map((r) => r.username)).toEqual(['b', 'c']);
    expect(following.map((r) => r.username)).toEqual(['a', 'd']);
  });

  it('목록을 아직 못 받았으면 둘 다 비어 있다', () => {
    expect(splitRequests(undefined)).toEqual({ pending: [], following: [] });
  });
});

describe('mergeAddedPeople — 친구 탭 목록 = 서로 추가 + 한쪽 추가', () => {
  it('보낸 줄의 following 만 더한다(승인 대기는 빠진다) — 친구가 먼저', () => {
    const merged = mergeAddedPeople(
      [friend('bob')],
      [req('dave', 'following'), req('erin', 'pending')],
    );
    expect(merged.map((f) => f.username)).toEqual(['bob', 'dave']);
  });

  it('한쪽 추가 줄은 친구 목록 줄 모양이다 — user_id = username, 접속은 모른다(false)', () => {
    expect(
      followingToSummary({ ...req('dave', 'following'), profile_image_url: '/p.png' }),
    ).toEqual({
      user_id: 'dave',
      username: 'dave',
      handle: 'dave_h',
      nickname: 'DAVE',
      profile_image_url: '/p.png',
      bio: null,
      is_favorite: false,
      is_online: false,
    });
  });

  it('같은 사람이 두 목록에 있으면(갱신 사이) 친구 쪽만 남는다', () => {
    const merged = mergeAddedPeople([friend('Bob')], [req('bob', 'following')]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.is_online).toBe(true);
  });

  it('공개일 때 추가한 사람이 비공개로 바뀌면 빠진다 — 서버는 그 줄을 지금 값으로 pending 이라 싣는다', () => {
    // 서버 `list_sent_friend_requests` 는 줄마다 상대의 **현재** is_private 로 follow_state 를 만든다.
    const before = mergeAddedPeople([friend('bob')], [req('dave', 'following')]);
    const after = mergeAddedPeople([friend('bob')], [req('dave', 'pending')]);
    expect(before.map((f) => f.username)).toEqual(['bob', 'dave']);
    expect(after.map((f) => f.username)).toEqual(['bob']);
  });

  it('옛 서버(보낸 줄이 전부 요청)면 친구 목록 그대로 — 캐시 배열은 건드리지 않는다', () => {
    const friends = [friend('bob')];
    const merged = mergeAddedPeople(friends, [req('dave'), req('erin')]);
    expect(merged).toEqual(friends);
    expect(merged).not.toBe(friends);
  });
});

describe('배지 수 — 받은 요청 + 아직 안 본 나를 추가한 사람', () => {
  const received = [req('a'), req('b', 'pending'), req('c', 'following'), req('d', 'following')];

  it('받은 요청은 승인 대기만 센다 — 옛 서버면 받은 줄 전부(예전 배지)', () => {
    expect(countPendingRequests(received)).toBe(2);
    expect(countPendingRequests([req('a'), req('b')])).toBe(2);
    expect(countPendingRequests(undefined)).toBe(0);
  });

  it('본 줄은 빼고, 기록을 아직 못 읽었으면(null) 세지 않는다', () => {
    expect(countUnseenFollowers(received, EMPTY_ROW_MARKS)).toBe(2);
    expect(countUnseenFollowers(received, toRowMarks([requestRowKey(req('c'))]))).toBe(1);
    expect(countUnseenFollowers(received, null)).toBe(0);
  });

  it('이미 알던 사람(본 기록)이 승인 대기로 다시 온 줄은 새 요청이 아니라 안 센다 — 못 읽었으면(null) 전부', () => {
    // 비공개로 바꿔 나를 추가한 사람이 승인 대기로 돌아왔거나, 내가 친구 삭제해 상대 줄만 남은 경우.
    expect(countPendingRequests(received, toRowMarks([requestRowKey(req('b'))]))).toBe(1);
    expect(countPendingRequests(received, EMPTY_ROW_MARKS)).toBe(2);
    expect(countPendingRequests(received, null)).toBe(2);
  });

  it('표시는 그 줄에 달린다 — 지워진 뒤 같은 사람이 다시 보낸 줄(같은 id · 새 시각)은 센다', () => {
    const old = { ...req('b', 'pending'), created_at: '2026-10-01T00:00:00+00:00' };
    const again = { ...req('b', 'pending'), created_at: '2026-10-27T09:00:00+00:00' };
    const seen = toRowMarks([requestRowKey(old)]);
    expect(countPendingRequests([old], seen)).toBe(0);
    expect(countPendingRequests([again], seen)).toBe(1);
    const follower = { ...old, follow_state: 'following' as const };
    const followerAgain = { ...again, follow_state: 'following' as const };
    expect(countUnseenFollowers([follower], seen)).toBe(0);
    expect(countUnseenFollowers([followerAgain], seen)).toBe(1);
  });

  it('미리 단 표시(친구 삭제 직후)는 그때 있던 줄만 빼고, 그 뒤에 만든 줄은 센다', () => {
    const markedAt = Date.parse('2026-10-27T09:00:00+00:00');
    const seen = toRowMarks([existingRowMark('follow-me-b', markedAt)]);
    const before = { ...req('b', 'pending'), created_at: '2026-10-01T00:00:00+00:00' };
    const later = { ...req('b', 'pending'), created_at: '2026-10-28T00:00:00+00:00' };
    expect(countPendingRequests([before], seen)).toBe(0);
    expect(countPendingRequests([later], seen)).toBe(1);
  });
});

describe('followRequestId', () => {
  it('서버 build_follow_request_id 와 같은 모양 — follow-{추가한 사람}-{추가된 사람}', () => {
    expect(followRequestId('u_bob', 'u_me')).toBe('follow-u_bob-u_me');
  });
});

describe('followResultMessage', () => {
  afterEach(() => useLanguageStore.setState({ language: 'en' }));

  it('결과마다 다른 말 — 옛 서버(없음)는 예전 문구', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(followResultMessage('following')).toBe('추가했어요');
    expect(followResultMessage('pending')).toBe('요청을 보냈어요');
    expect(followResultMessage('friend')).toBe('친구가 됐어요');
    expect(followResultMessage(undefined)).toBe('친구 요청을 보냈어요.');
  });
});

/**
 * 2026-10-29 — 친구 추가 확인 창 본문. 서버 `create_friend_request` 와 같은 규칙: 비공개 계정은
 * 승인 대기지만, 상대가 이미 나를 추가해 뒀으면 바로 친구다. `is_private` 를 모르면(옛 서버 ·
 * 조회 전 · 실패) null — 화면은 예전 문구를 쓴다.
 */
describe('followNeedsApproval', () => {
  it('비공개 계정이고 상대가 나를 추가하지 않았으면 요청이다', () => {
    expect(followNeedsApproval({ is_private: true })).toBe(true);
    expect(followNeedsApproval({ is_private: true, follows_me: false })).toBe(true);
  });

  it('공개 계정 · 나를 이미 추가한 비공개 계정은 바로 추가된다', () => {
    expect(followNeedsApproval({ is_private: false })).toBe(false);
    expect(followNeedsApproval({ is_private: false, follows_me: true })).toBe(false);
    expect(followNeedsApproval({ is_private: true, follows_me: true })).toBe(false);
  });

  it('모르면 null — 프로필 없음(조회 전 · 실패) · is_private 를 안 싣는 옛 서버', () => {
    expect(followNeedsApproval(null)).toBeNull();
    expect(followNeedsApproval(undefined)).toBeNull();
    expect(followNeedsApproval({})).toBeNull();
    expect(followNeedsApproval({ follows_me: true })).toBeNull();
  });
});
