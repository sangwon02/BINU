/**
 * 프로필에서 본 나와 상대의 관계 — 대화는 친구일 때만 새로 시작한다.
 *
 * 입구마다 프로필을 여는 id 가 다르다(친구 탭 · 검색은 user_id, 말풍선 아바타는 username).
 * 어느 쪽으로 열어도 같은 사람이면 같은 관계여야 한다.
 */

import type { FriendRequest, FriendSummary } from '@/api/schemas/friends';
import {
  FRIEND_RELATION,
  isAddedRelation,
  isMutualRelation,
  resolveFriendRelation,
} from '@/features/friends/friend-relation';

const ME = 'u0me0000000me';
const BOB = { user_id: 'id-bob', username: 'u0bob00000bob', handle: 'user_bob' };

function friend(over: Partial<FriendSummary> = {}): FriendSummary {
  return { ...BOB, nickname: '밥', is_online: false, ...over } as FriendSummary;
}

function request(over: Partial<FriendRequest> = {}): FriendRequest {
  return {
    request_id: 'req-1',
    from_user_id: BOB.username,
    username: BOB.username,
    handle: BOB.handle,
    nickname: '밥',
    status: 'pending',
    ...over,
  } as FriendRequest;
}

function resolve(over: Partial<Parameters<typeof resolveFriendRelation>[0]> = {}) {
  return resolveFriendRelation({
    targetIds: [BOB.user_id, BOB.username, BOB.handle],
    me: ME,
    friends: [],
    sentRequests: [],
    receivedRequests: [],
    ...over,
  });
}

describe('resolveFriendRelation', () => {
  it('친구 목록에 있으면 friend', () => {
    expect(resolve({ friends: [friend()] }).relation).toBe(FRIEND_RELATION.friend);
  });

  it('user_id 로 열어도 username 으로 열어도 같은 사람이면 friend (대소문자 무시)', () => {
    expect(resolve({ targetIds: [BOB.user_id], friends: [friend()] }).relation).toBe(
      FRIEND_RELATION.friend,
    );
    expect(resolve({ targetIds: [BOB.username.toUpperCase()], friends: [friend()] }).relation).toBe(
      FRIEND_RELATION.friend,
    );
  });

  it('친구가 아니고 요청도 없으면 none', () => {
    expect(resolve().relation).toBe(FRIEND_RELATION.none);
  });

  it('상대가 보낸 요청이 있으면 incoming + 수락할 요청 id', () => {
    expect(resolve({ receivedRequests: [request({ request_id: 'req-bob' })] })).toEqual({
      relation: FRIEND_RELATION.incoming,
      incomingRequestId: 'req-bob',
    });
  });

  it('내가 보낸 요청이 있으면 requested', () => {
    expect(resolve({ sentRequests: [request()] }).relation).toBe(FRIEND_RELATION.requested);
  });

  it('친구 목록을 아직 못 받았으면 unknown — 버튼을 그리지 않는다', () => {
    expect(resolve({ friends: undefined }).relation).toBe(FRIEND_RELATION.unknown);
  });

  it('요청 목록을 아직 못 받았으면 unknown — 보낸 요청을 또 보내게 하지 않는다', () => {
    expect(resolve({ sentRequests: undefined }).relation).toBe(FRIEND_RELATION.unknown);
    expect(resolve({ receivedRequests: undefined }).relation).toBe(FRIEND_RELATION.unknown);
  });

  it('친구면 요청 목록을 기다리지 않는다', () => {
    expect(resolve({ friends: [friend()], sentRequests: undefined }).relation).toBe(
      FRIEND_RELATION.friend,
    );
  });

  it('내 프로필이면 self', () => {
    expect(resolve({ targetIds: [ME] }).relation).toBe(FRIEND_RELATION.self);
  });
});

/**
 * 한쪽 추가 · 차단 (2026-10-27). 요청 줄의 `follow_state` 로 승인 대기와 이미 유효한 추가를
 * 가른다. 옛 서버 줄은 그 칸이 없어 위 테스트들처럼 요청으로 읽힌다.
 */
describe('resolveFriendRelation · 한쪽 추가 · 차단', () => {
  const following = (over: Partial<FriendRequest> = {}) =>
    request({ follow_state: 'following', ...over });
  const pending = (over: Partial<FriendRequest> = {}) =>
    request({ follow_state: 'pending', ...over });
  const blocked = { user_id: BOB.username, username: BOB.username, handle: BOB.handle };

  it('보낸 줄이 following 이면 following, pending 이면 requested', () => {
    expect(resolve({ sentRequests: [following()] }).relation).toBe(FRIEND_RELATION.following);
    expect(resolve({ sentRequests: [pending()] }).relation).toBe(FRIEND_RELATION.requested);
  });

  it('받은 줄이 following 이면 follower(+ 그 줄 id), pending 이면 incoming', () => {
    expect(resolve({ receivedRequests: [following({ request_id: 'follow-bob-me' })] })).toEqual({
      relation: FRIEND_RELATION.follower,
      incomingRequestId: 'follow-bob-me',
    });
    expect(resolve({ receivedRequests: [pending()] }).relation).toBe(FRIEND_RELATION.incoming);
  });

  it('차단 목록에 있으면 blocked — 친구 · 요청보다 먼저, 나 자신보다는 나중', () => {
    expect(resolve({ blocks: [blocked] }).relation).toBe(FRIEND_RELATION.blocked);
    expect(resolve({ blocks: [blocked], friends: [friend()] }).relation).toBe(
      FRIEND_RELATION.blocked,
    );
    expect(resolve({ blocks: [blocked], friends: undefined }).relation).toBe(
      FRIEND_RELATION.blocked,
    );
    expect(resolve({ targetIds: [ME], blocks: [{ username: ME }] }).relation).toBe(
      FRIEND_RELATION.self,
    );
  });

  it('우선순위: friend > incoming > requested > following > follower', () => {
    expect(resolve({ friends: [friend()], sentRequests: [following()] }).relation).toBe(
      FRIEND_RELATION.friend,
    );
    expect(resolve({ receivedRequests: [pending()], sentRequests: [following()] }).relation).toBe(
      FRIEND_RELATION.incoming,
    );
    expect(resolve({ receivedRequests: [following()], sentRequests: [pending()] }).relation).toBe(
      FRIEND_RELATION.requested,
    );
    expect(resolve({ receivedRequests: [following()], sentRequests: [following()] }).relation).toBe(
      FRIEND_RELATION.following,
    );
  });

  it('차단 목록을 아직 못 받았으면(null) 친구가 아닌 사람은 unknown — 친구는 기다리지 않는다', () => {
    expect(resolve({ blocks: null }).relation).toBe(FRIEND_RELATION.unknown);
    expect(resolve({ blocks: null, sentRequests: [following()] }).relation).toBe(
      FRIEND_RELATION.unknown,
    );
    expect(resolve({ blocks: null, friends: [friend()] }).relation).toBe(FRIEND_RELATION.friend);
  });

  it('차단을 모르면(undefined · 옛 서버) 판정에서 뺀다 — 빈 목록과 같다', () => {
    expect(resolve({ blocks: undefined }).relation).toBe(FRIEND_RELATION.none);
    expect(resolve({ blocks: [] }).relation).toBe(FRIEND_RELATION.none);
  });

  it('옛 서버 줄(follow_state 없음)은 예전과 같은 결과다', () => {
    const legacy = request();
    delete (legacy as Partial<FriendRequest>).follow_state;
    expect(resolve({ sentRequests: [legacy] }).relation).toBe(FRIEND_RELATION.requested);
    expect(resolve({ receivedRequests: [legacy] }).relation).toBe(FRIEND_RELATION.incoming);
  });
});

describe('isMutualRelation · isAddedRelation', () => {
  it('서로 추가는 friend 뿐이고, 내가 추가해 둔 관계는 friend · following', () => {
    for (const relation of Object.values(FRIEND_RELATION)) {
      expect(isMutualRelation(relation)).toBe(relation === FRIEND_RELATION.friend);
      expect(isAddedRelation(relation)).toBe(
        relation === FRIEND_RELATION.friend || relation === FRIEND_RELATION.following,
      );
    }
  });
});
