import type { FriendSummary } from '@/api/schemas/friends';
import { findFriendById } from '@/features/friends/friends-model';

function friend(username: string, handle: string | null): FriendSummary {
  return { user_id: username, username, nickname: username, handle } as FriendSummary;
}

describe('findFriendById', () => {
  const holder = friend('carol', 'bobby');
  const bobby = friend('bobby', 'bob-handle');

  it('다른 사람의 핸들이 같아도 아이디가 같은 사람을 고른다 — 목록 순서와 무관', () => {
    expect(findFriendById([holder, bobby], 'bobby')).toBe(bobby);
    expect(findFriendById([bobby, holder], 'bobby')).toBe(bobby);
  });

  it('아이디가 없으면 핸들로 찾는다', () => {
    expect(findFriendById([holder], 'bobby')).toBe(holder);
    expect(findFriendById([holder, bobby], 'BOB-HANDLE')).toBe(bobby);
  });

  it('빈 값과 없는 사람은 null', () => {
    expect(findFriendById([holder], '  ')).toBeNull();
    expect(findFriendById([holder], 'nobody')).toBeNull();
  });
});
