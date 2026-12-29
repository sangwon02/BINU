import type { FriendSummary } from '@/api/schemas/friends';
import {
  matchesFriendQuery,
  MATCH_RANK,
  matchRange,
  scoreFriend,
  sortByMatch,
} from '@/features/friends/friend-search-model';

/**
 * 일치 검색어 표시 — 스펙 `친구 검색 - 일치 검색어 표시`.
 * 하이라이트 구간과 "일치도 기준 정렬" 두 축을 렌더 없이 확인한다.
 */

function friend(over: Partial<FriendSummary> = {}): FriendSummary {
  return {
    user_id: over.nickname ?? 'u1',
    username: 'uxe99po2s1p6x',
    handle: null,
    nickname: '가람',
    profile_image_url: null,
    is_favorite: false,
    is_online: false,
    ...over,
  };
}

describe('matchRange', () => {
  it('일치 구간을 돌려준다', () => {
    expect(matchRange('ABCD', 'ABC')).toEqual({ start: 0, end: 3 });
  });

  it('가운데에서 일치해도 잡는다', () => {
    expect(matchRange('xxABCyy', 'ABC')).toEqual({ start: 2, end: 5 });
  });

  it('대소문자를 무시한다 (서버 매처와 같은 규칙)', () => {
    expect(matchRange('abcd', 'ABC')).toEqual({ start: 0, end: 3 });
    expect(matchRange('ABCD', 'abc')).toEqual({ start: 0, end: 3 });
  });

  it('한글도 잡는다', () => {
    expect(matchRange('나비야', '비야')).toEqual({ start: 1, end: 3 });
  });

  it('일치가 없거나 검색어가 비면 null', () => {
    expect(matchRange('ABCD', 'ZZ')).toBeNull();
    expect(matchRange('ABCD', '')).toBeNull();
    expect(matchRange('ABCD', '   ')).toBeNull();
  });
});

describe('scoreFriend', () => {
  it('이름 일치가 핸들 일치보다 항상 앞선다', () => {
    // 이름 쪽은 **포함**(가장 약한 이름 등급), 핸들 쪽은 **정확**(가장 강한 핸들 등급).
    // 가장 약한 이름 일치가 가장 강한 핸들 일치를 이기는 것이 이 규칙의 요점이다.
    const byName = friend({ nickname: 'zABCz' });
    const byHandle = friend({ nickname: 'ZZZ', handle: 'ABC' });

    expect(scoreFriend(byName, 'ABC').rank).toBe(MATCH_RANK.nameContains);
    expect(scoreFriend(byHandle, 'ABC').rank).toBe(MATCH_RANK.handleExact);
    expect(scoreFriend(byName, 'ABC').rank).toBeLessThan(scoreFriend(byHandle, 'ABC').rank);
  });

  it('정확 → 앞부분 → 포함 순으로 등급이 매겨진다', () => {
    expect(scoreFriend(friend({ nickname: 'ABC' }), 'ABC').rank).toBe(MATCH_RANK.nameExact);
    expect(scoreFriend(friend({ nickname: 'ABCD' }), 'ABC').rank).toBe(MATCH_RANK.namePrefix);
    expect(scoreFriend(friend({ nickname: 'zABCz' }), 'ABC').rank).toBe(MATCH_RANK.nameContains);
  });

  it('화면에 보이는 글자에 일치가 없으면 맨 뒤 등급이다', () => {
    // 서버가 난수 username 으로 찾아 준 경우 — 결과에서 빼지는 않고 뒤로 민다.
    expect(scoreFriend(friend({ nickname: '가람' }), 'uxe99').rank).toBe(MATCH_RANK.none);
  });
});

describe('sortByMatch', () => {
  it('목업의 `ABC` 검색 순서를 그대로 만든다', () => {
    // 목업: ABC → ABCD → ABCDE → DEFGH @ABC
    const scrambled = [
      friend({ nickname: 'ABCDE' }),
      friend({ nickname: 'DEFGH', handle: 'ABC' }),
      friend({ nickname: 'ABC' }),
      friend({ nickname: 'ABCD' }),
    ];

    expect(sortByMatch(scrambled, 'ABC').map((f) => f.nickname)).toEqual([
      'ABC',
      'ABCD',
      'ABCDE',
      'DEFGH',
    ]);
  });

  it('같은 등급이면 짧은 쪽이 위다', () => {
    const list = [friend({ nickname: 'ABCDE' }), friend({ nickname: 'ABCD' })];
    expect(sortByMatch(list, 'ABC').map((f) => f.nickname)).toEqual(['ABCD', 'ABCDE']);
  });

  it('입력 배열을 제자리에서 정렬하지 않는다 (쿼리 캐시 오염 방지)', () => {
    const list = [friend({ nickname: 'ABCD' }), friend({ nickname: 'ABC' })];
    const before = [...list];
    sortByMatch(list, 'ABC');
    expect(list).toEqual(before);
  });

  it('검색어가 비면 순서를 건드리지 않는다', () => {
    const list = [friend({ nickname: '나' }), friend({ nickname: '가' })];
    expect(sortByMatch(list, '').map((f) => f.nickname)).toEqual(['나', '가']);
  });
});

/**
 * 한쪽으로 추가한 사람은 서버가 거르지 않는다(서버 검색은 서로 추가한 친구만) — 앱이 서버와
 * **같은 규칙**(username · nickname · handle 대소문자 무시 부분일치)으로 거른다 (2026-10-27).
 */
describe('matchesFriendQuery', () => {
  const dave = { username: 'u0dave00000dv', nickname: '데이브 Kim', handle: 'Davy_K' };

  it('세 칸 중 하나라도 부분일치하면 남긴다 — 대소문자 무시', () => {
    expect(matchesFriendQuery(dave, 'dave0')).toBe(true);
    expect(matchesFriendQuery(dave, 'kim')).toBe(true);
    expect(matchesFriendQuery(dave, 'davy')).toBe(true);
    expect(matchesFriendQuery(dave, '데이')).toBe(true);
  });

  it('아무 데도 안 맞으면 뺀다 · 빈 검색어는 다 남긴다', () => {
    expect(matchesFriendQuery(dave, 'zzz')).toBe(false);
    expect(matchesFriendQuery(dave, '  ')).toBe(true);
    expect(matchesFriendQuery({ ...dave, handle: null }, 'davy')).toBe(false);
  });
});
