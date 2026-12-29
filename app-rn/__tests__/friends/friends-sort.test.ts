import type { FriendSummary } from '@/api/schemas/friends';
import { sortFriends } from '@/features/friends/friends-model';

/**
 * `A–Z · Recent` 토글의 정렬 규칙.
 *
 * 여기서 잡으려는 것: (1) 캐시 오염 — 넘긴 배열을 제자리 정렬하면 React Query 가
 * 들고 있는 바로 그 배열이 뒤집힌다. (2) 한글 정렬 — 서버는 SQL 콜레이션으로
 * `nickname ASC` 를 주는데 그게 한국어 사전 순과 다르다. (3) 최근순의 동점 처리 —
 * **대화한 적 없는 친구가 대다수**라서(친구 응답에 시간 필드가 없어 대화 목록에서
 * 점수를 빌려온다) 동점이 기본값에 가깝고, 여기가 흔들리면 렌더마다 목록 순서가
 * 바뀐다.
 */

function friend(username: string, nickname: string): FriendSummary {
  return {
    user_id: username,
    username,
    handle: null,
    nickname,
    profile_image_url: null,
    is_favorite: false,
    is_online: false,
  };
}

describe('sortFriends — name', () => {
  it('한국어 사전 순으로 정렬한다', () => {
    const list = [friend('c', '하늘'), friend('a', '가람'), friend('b', '나비')];
    expect(sortFriends(list, 'name').map((f) => f.nickname)).toEqual(['가람', '나비', '하늘']);
  });

  it('닉네임이 비면 화면에 보이는 값(=아이디)으로 비교한다', () => {
    // displayName 폴백과 정렬 기준이 어긋나면 목록이 뒤죽박죽으로 보인다.
    const list = [friend('zed', ''), friend('amy', '')];
    expect(sortFriends(list, 'name').map((f) => f.username)).toEqual(['amy', 'zed']);
  });

  it('원본 배열을 건드리지 않는다 (React Query 캐시 오염 방지)', () => {
    const list = [friend('c', '하늘'), friend('a', '가람')];
    const before = list.map((f) => f.user_id);
    sortFriends(list, 'name');
    expect(list.map((f) => f.user_id)).toEqual(before);
  });
});

describe('sortFriends — recent', () => {
  const list = [friend('a', '가람'), friend('b', '나비'), friend('c', '하늘')];

  it('마지막 대화가 최근인 순으로 정렬한다', () => {
    const recency = new Map([
      ['a', 1_000],
      ['b', 3_000],
      ['c', 2_000],
    ]);
    expect(sortFriends(list, 'recent', recency).map((f) => f.username)).toEqual(['b', 'c', 'a']);
  });

  it('대화한 적 없는 친구는 뒤로 밀고, 그들 사이에서는 이름순을 지킨다', () => {
    const recency = new Map([['c', 5_000]]);
    // c 만 점수가 있으니 맨 위. a·b 는 둘 다 0 점이라 이름순(가람 < 나비).
    expect(sortFriends(list, 'recent', recency).map((f) => f.username)).toEqual(['c', 'a', 'b']);
  });

  it('점수가 하나도 없으면 이름순으로 완전히 결정된다 (순서가 흔들리지 않는다)', () => {
    const shuffled = [friend('c', '하늘'), friend('a', '가람'), friend('b', '나비')];
    expect(sortFriends(shuffled, 'recent', new Map()).map((f) => f.username)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('recency 맵을 아예 안 넘겨도 죽지 않고 이름순으로 떨어진다', () => {
    expect(sortFriends(list, 'recent').map((f) => f.username)).toEqual(['a', 'b', 'c']);
  });

  it('원본 배열을 건드리지 않는다', () => {
    const input = [friend('a', '가람'), friend('b', '나비')];
    const before = input.map((f) => f.user_id);
    sortFriends(input, 'recent', new Map([['b', 9]]));
    expect(input.map((f) => f.user_id)).toEqual(before);
  });
});
