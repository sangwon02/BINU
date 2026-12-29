import { friendRequestSchema } from '@/api/schemas/friends';
import { MASTICON_IDS } from '@/features/chats/veil-masticon';
import { FRIEND_RELATION, resolveFriendRelation } from '@/features/friends/friend-relation';
import {
  assignSlots,
  canBroadcastName,
  isNearbyCode,
  masticonFor,
  NEARBY_NAME_MAX,
  NEARBY_PEER_STATE,
  NEARBY_PEER_TTL_MS,
  NEARBY_SIGHTING_REFRESH_MS,
  NEARBY_SLOTS,
  nearbyDisplayState,
  nearbyStateAfterFollow,
  nearbyStateForRelation,
  noteSighting,
  pruneSightings,
  shortName,
  slotPosition,
} from '@/features/nearby/nearby-model';

describe('nearby-model — 신호에 싣는 이름', () => {
  it('24바이트 안의 username 만 싣는다', () => {
    expect(canBroadcastName('yunsoo')).toBe(true);
    expect(canBroadcastName('a'.repeat(NEARBY_NAME_MAX))).toBe(true);
    expect(canBroadcastName('a'.repeat(NEARBY_NAME_MAX + 1))).toBe(false);
    expect(canBroadcastName('')).toBe(false);
    expect(canBroadcastName('윤수')).toBe(false);
    expect(canBroadcastName('a b')).toBe(false);
  });
});

describe('nearby-model — 들린 사람', () => {
  it('같은 사람은 하나로, 시각만 갱신', () => {
    let list = noteSighting([], 'alice', 1000);
    list = noteSighting(list, 'bob', 1500);
    list = noteSighting(list, 'alice', 2000);
    expect(list.map((s) => s.username)).toEqual(['alice', 'bob']);
    expect(list[0]).toMatchObject({ seenAt: 2000, firstSeenAt: 1000 });
  });

  it('형식이 틀린 이름은 받지 않는다', () => {
    expect(noteSighting([], '<script>', 1)).toEqual([]);
  });

  it('오래 안 들린 사람은 내리고, 바뀐 게 없으면 같은 배열', () => {
    const list = noteSighting(noteSighting([], 'alice', 0), 'bob', 10_000);
    const now = NEARBY_PEER_TTL_MS + 1;
    expect(pruneSightings(list, now).map((s) => s.username)).toEqual(['bob']);
    expect(pruneSightings(list, 5_000)).toBe(list);
  });
});

describe('nearby-model — 마스티콘 · 자리', () => {
  it('같은 사람은 늘 같은 마스티콘', () => {
    expect(masticonFor('alice')).toBe(masticonFor('alice'));
    expect(MASTICON_IDS).toContain(masticonFor('bob'));
  });

  it('자리는 겹치지 않고, 다 차면 null', () => {
    const names = Array.from({ length: NEARBY_SLOTS + 2 }, (_, i) => `user${i}`);
    const slots = assignSlots(names);
    const used = slots.filter((s): s is number => s !== null);
    expect(new Set(used).size).toBe(NEARBY_SLOTS);
    expect(slots.slice(NEARBY_SLOTS)).toEqual([null, null]);
  });

  it('같은 순서면 같은 자리(다시 그려도 안 움직인다)', () => {
    expect(assignSlots(['a', 'b', 'c'])).toEqual(assignSlots(['a', 'b', 'c']));
  });

  it('자리는 반지름 위, 정확히 위 · 아래는 피한다', () => {
    for (let i = 0; i < NEARBY_SLOTS; i += 1) {
      const { x, y } = slotPosition(i, 164);
      expect(Math.abs(Math.hypot(x, y) - 164)).toBeLessThan(1);
      expect(Math.abs(x)).toBeGreaterThan(10);
    }
  });

  it('이름표는 한 줄로 줄인다', () => {
    expect(shortName('윤수')).toBe('윤수');
    expect(shortName('가나다라마바사아자차')).toBe('가나다라마바사…');
  });
});

describe('nearby-model — 관계마다 레이더 위 모습 (2026-10-29 한쪽 추가)', () => {
  it('나는 세우지 않는다 · 친구는 "친구" 로 세운다(2026-10-30 · 예전에는 숨겼다)', () => {
    expect(nearbyStateForRelation(FRIEND_RELATION.self)).toBeNull();
    expect(nearbyStateForRelation(FRIEND_RELATION.friend)).toBe(NEARBY_PEER_STATE.friend);
  });

  it('받은 요청 · 나를 추가함 · 없음 · 모름은 누를 수 있다', () => {
    expect(nearbyStateForRelation(FRIEND_RELATION.incoming)).toBe(NEARBY_PEER_STATE.idle);
    expect(nearbyStateForRelation(FRIEND_RELATION.follower)).toBe(NEARBY_PEER_STATE.idle);
    expect(nearbyStateForRelation(FRIEND_RELATION.none)).toBe(NEARBY_PEER_STATE.idle);
    expect(nearbyStateForRelation(FRIEND_RELATION.unknown)).toBe(NEARBY_PEER_STATE.idle);
  });

  it('보낸 요청은 요청됨, 추가함은 추가됨, 차단은 차단됨 — 셋 다 누를 수 없다', () => {
    expect(nearbyStateForRelation(FRIEND_RELATION.requested)).toBe(NEARBY_PEER_STATE.sent);
    expect(nearbyStateForRelation(FRIEND_RELATION.following)).toBe(NEARBY_PEER_STATE.added);
    expect(nearbyStateForRelation(FRIEND_RELATION.blocked)).toBe(NEARBY_PEER_STATE.blocked);
  });

  it('옛 서버(follow_state 없음)는 예전 그대로 — 보낸 줄은 요청됨, 받은 줄은 누를 수 있음', () => {
    // 옛 서버 줄에는 follow_state 가 없다 — 스키마가 pending 으로 채운다.
    const lists = {
      me: 'u_jun',
      friends: [],
      sentRequests: [
        friendRequestSchema.parse({ request_id: 'r1', username: 'u_mina', nickname: 'Mina' }),
      ],
      receivedRequests: [
        friendRequestSchema.parse({ request_id: 'r2', username: 'u_hana', nickname: 'Hana' }),
      ],
    };
    const stateOf = (id: string) =>
      nearbyStateForRelation(resolveFriendRelation({ ...lists, targetIds: [id] }).relation);
    expect(stateOf('u_mina')).toBe(NEARBY_PEER_STATE.sent);
    expect(stateOf('u_hana')).toBe(NEARBY_PEER_STATE.idle);
    expect(stateOf('u_other')).toBe(NEARBY_PEER_STATE.idle);
  });

  it('차단이 친구 · 요청보다 앞선다(관계 우선순위)', () => {
    const relation = resolveFriendRelation({
      targetIds: ['u_hana'],
      me: 'u_jun',
      friends: [],
      sentRequests: [
        {
          request_id: 'r1',
          username: 'u_hana',
          nickname: 'Hana',
          status: 'pending',
          follow_state: 'following',
        },
      ],
      receivedRequests: [],
      blocks: [{ username: 'u_hana' }],
    }).relation;
    expect(nearbyStateForRelation(relation)).toBe(NEARBY_PEER_STATE.blocked);
  });

  it('추가 결과 — 공개는 추가됨, 비공개는 요청됨, 서로 추가는 친구, 옛 서버는 요청됨', () => {
    expect(nearbyStateAfterFollow('following')).toBe(NEARBY_PEER_STATE.added);
    expect(nearbyStateAfterFollow('pending')).toBe(NEARBY_PEER_STATE.sent);
    expect(nearbyStateAfterFollow('friend')).toBe(NEARBY_PEER_STATE.friend);
    expect(nearbyStateAfterFollow(undefined)).toBe(NEARBY_PEER_STATE.sent);
  });

  it('목록이 말하면 목록이 정본, 아직 누를 수 있음이면 이 화면에서 누른 결과', () => {
    const { idle, sending, sent, added, blocked } = NEARBY_PEER_STATE;
    expect(nearbyDisplayState(idle, undefined)).toBe(idle);
    expect(nearbyDisplayState(idle, sending)).toBe(sending);
    expect(nearbyDisplayState(idle, added)).toBe(added);
    // 눌러서 요청됨이었는데 목록이 추가됨(상대가 그 사이 공개로 바꿈)이면 목록을 따른다.
    expect(nearbyDisplayState(added, sent)).toBe(added);
    expect(nearbyDisplayState(blocked, undefined)).toBe(blocked);
  });
});

describe('nearby-model — 임시 코드 · 아이폰 길이 · 리렌더 줄이기 (2026-10-30)', () => {
  it('임시 코드는 `~` + 헷갈리는 글자를 뺀 7자 — username 과 섞이지 않는다', () => {
    expect(isNearbyCode('~abcdefg')).toBe(true);
    expect(isNearbyCode('~abcdef')).toBe(false);
    expect(isNearbyCode('~abcde0g')).toBe(false);
    expect(isNearbyCode('uuf1asjez3n2z')).toBe(false);
  });

  it('아이폰은 8바이트까지만 알린다 — 코드는 언제나 된다', () => {
    expect(canBroadcastName('uuf1asjez3n2z', 'android')).toBe(true);
    expect(canBroadcastName('uuf1asjez3n2z', 'ios')).toBe(false);
    expect(canBroadcastName('alice', 'ios')).toBe(true);
    expect(canBroadcastName('~abcdefg', 'ios')).toBe(true);
  });

  it('이상한 이름 · 1초 안에 또 들린 신호는 같은 배열을 돌려준다(광고 패킷마다 리렌더하지 않게)', () => {
    const list = noteSighting([], 'u_hana', 1_000);
    expect(noteSighting(list, 'bad name!', 1_100)).toBe(list);
    expect(noteSighting(list, 'u_hana', 1_000 + NEARBY_SIGHTING_REFRESH_MS - 1)).toBe(list);
    const later = noteSighting(list, 'u_hana', 1_000 + NEARBY_SIGHTING_REFRESH_MS);
    expect(later).not.toBe(list);
    expect(later[0]?.seenAt).toBe(1_000 + NEARBY_SIGHTING_REFRESH_MS);
    expect(noteSighting(list, '~abcdefg', 1_200).map((s) => s.username)).toEqual([
      'u_hana',
      '~abcdefg',
    ]);
  });
});
