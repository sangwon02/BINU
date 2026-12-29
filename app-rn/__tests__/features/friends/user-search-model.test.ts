import { endpoints, publicPaths } from '@/api/endpoints';
import { userSearchKeys } from '@/api/hooks/useUserSearch';
import { userSearchResponseSchema, type FriendSummary } from '@/api/schemas/friends';
import { FRIEND_RELATION } from '@/features/friends/friend-relation';
import {
  normalizeUserSearchQuery,
  resolveUserSearchRelation,
} from '@/features/friends/user-search-model';

/**
 * 아이디 검색(친구 추가 화면)의 순수 규칙 — 검색어 정규화 · 관계 칩 · 응답 계약.
 *
 * 정규화는 서버 `normalize_user_search_query` 와 같아야 한다. 어긋나면 하이라이트가 안 칠해지거나
 * (`@kim` 그대로 칠하면 `@` 때문에 아무 데도 안 맞는다) 같은 검색어가 캐시 두 칸을 쓴다.
 */

describe('normalizeUserSearchQuery', () => {
  it.each([
    ['  @User_AB12CD  ', 'user_ab12cd'],
    ['@ kim', 'kim'],
    // `@` 는 하나만 뗀다(서버와 같다).
    ['@@kim', '@kim'],
    ['KIM', 'kim'],
    ['김민수', '김민수'],
    ['', ''],
    ['   ', ''],
    ['@', ''],
    ['a'.repeat(40), 'a'.repeat(30)],
  ])('%j → %j', (raw, expected) => {
    expect(normalizeUserSearchQuery(raw)).toBe(expected);
  });

  it('30자는 글자(코드포인트)로 센다 — 30번째 이모지를 반으로 가르지 않는다 (서버와 같은 기준)', () => {
    // 영문 29자 + 이모지 = 30글자(UTF-16 으로는 31단위). 예전 `slice(0, 30)` 은 서로게이트 반쪽을 남겼다.
    const nickname = `${'a'.repeat(29)}😀`;
    expect(normalizeUserSearchQuery(nickname)).toBe(nickname);
    expect(normalizeUserSearchQuery(`${nickname}b`)).toBe(nickname);
    expect(normalizeUserSearchQuery(`${'a'.repeat(30)}😀`)).toBe('a'.repeat(30));
    // 반쪽이 남으면 요청 주소를 만들 때 던졌다(URIError → "연결 오류").
    expect(() => encodeURIComponent(normalizeUserSearchQuery(`${nickname}b`))).not.toThrow();
  });
});

function friend(over: Partial<FriendSummary> = {}): FriendSummary {
  return {
    user_id: 'u1',
    username: 'u1',
    handle: 'kim',
    nickname: '김',
    profile_image_url: null,
    is_favorite: false,
    is_online: false,
    ...over,
  };
}

const item = { user_id: 'u1', username: 'u1', handle: 'kim', relation: 'none' as const };

describe('resolveUserSearchRelation', () => {
  it('이 기기의 친구 목록이 서버 값보다 먼저다 — 검색 뒤 프로필에서 바뀐 관계가 바로 보인다', () => {
    expect(
      resolveUserSearchRelation(item, {
        me: 'me',
        friends: [friend()],
        sentRequests: [],
        receivedRequests: [],
      }),
    ).toBe(FRIEND_RELATION.friend);
  });

  it('받은 요청 · 보낸 요청도 목록으로 가른다 (핸들로만 맞아도 같은 사람)', () => {
    const request = {
      request_id: 'follow-u1-me',
      from_user_id: 'u1',
      username: 'u1',
      handle: 'kim',
      nickname: '김',
      status: 'pending',
      follow_state: 'pending' as const,
    };
    expect(
      resolveUserSearchRelation(item, {
        me: 'me',
        friends: [],
        sentRequests: [],
        receivedRequests: [request],
      }),
    ).toBe(FRIEND_RELATION.incoming);
    expect(
      resolveUserSearchRelation(item, {
        me: 'me',
        friends: [],
        sentRequests: [{ ...request, request_id: 'follow-me-u1', username: 'x', handle: 'KIM' }],
        receivedRequests: [],
      }),
    ).toBe(FRIEND_RELATION.requested);
  });

  it('목록을 아직 못 받았으면(unknown) 서버 값을 쓴다', () => {
    expect(
      resolveUserSearchRelation(
        { ...item, relation: 'requested' },
        { me: 'me', friends: undefined, sentRequests: undefined, receivedRequests: undefined },
      ),
    ).toBe(FRIEND_RELATION.requested);
    // 친구 목록만 받고 요청 목록이 아직이면 그것도 unknown 이다.
    expect(
      resolveUserSearchRelation(
        { ...item, relation: 'incoming' },
        { me: 'me', friends: [], sentRequests: undefined, receivedRequests: undefined },
      ),
    ).toBe(FRIEND_RELATION.incoming);
  });
});

describe('GET /users/search 계약', () => {
  it('경로는 /users/search 이고 로그인이 필요하다 (/friends/search 는 옛 서버가 사람 조회로 받는다)', () => {
    expect(endpoints.userSearch).toBe('/users/search');
    expect(publicPaths).not.toContain(endpoints.userSearch);
  });

  it('쿼리 키가 friends 아래가 아니다 — 프로필 저장의 [friends] 무효화에 딸려가지 않는다', () => {
    expect(userSearchKeys.search('kim')[0]).not.toBe('friends');
  });

  it('응답은 {items, truncated} 객체다 — 모르는 관계는 none, truncated 가 없으면 false', () => {
    const parsed = userSearchResponseSchema.parse({
      items: [
        {
          user_id: 'u1',
          username: 'u1',
          handle: null,
          nickname: '김',
          relation: 'blocked',
        },
      ],
    });
    expect(parsed.truncated).toBe(false);
    expect(parsed.items[0]?.relation).toBe('none');
    expect(parsed.items[0]?.is_online).toBe(false);
  });

  it('배열 응답은 받지 않는다', () => {
    expect(userSearchResponseSchema.safeParse([]).success).toBe(false);
  });
});
