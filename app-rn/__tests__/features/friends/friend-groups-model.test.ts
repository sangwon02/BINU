import type { FriendSummary } from '@/api/schemas/friends';
import {
  friendGroupSections,
  moveGroup,
  parseFriendGroups,
  removeGroup,
  renameGroup,
  setGroupMember,
  validGroupName,
  type FriendGroup,
} from '@/features/friends/friend-groups-model';

const groups: FriendGroup[] = [
  { id: 'a', name: '가족', members: ['alice'] },
  { id: 'b', name: '회사', members: [] },
  { id: 'c', name: '동네', members: [] },
];
const friend = (username: string) => ({ username, user_id: username }) as FriendSummary;
const ids = (list: readonly FriendGroup[]) => list.map((g) => g.id);

describe('친구 그룹', () => {
  it('이름은 다듬고, 비었거나 겹치면 거절한다', () => {
    expect(validGroupName(groups, '  친구들 ')).toBe('친구들');
    expect(validGroupName(groups, '   ')).toBeNull();
    expect(validGroupName(groups, '가족')).toBeNull();
    expect(validGroupName(groups, '가족', 'a')).toBe('가족');
  });

  it('순서를 한 칸씩 바꾸고 끝에서는 그대로 둔다', () => {
    expect(ids(moveGroup(groups, 'b', -1))).toEqual(['b', 'a', 'c']);
    expect(ids(moveGroup(groups, 'b', 1))).toEqual(['a', 'c', 'b']);
    expect(moveGroup(groups, 'a', -1)).toBe(groups);
    expect(moveGroup(groups, 'c', 1)).toBe(groups);
    expect(moveGroup(groups, 'zzz', 1)).toBe(groups);
  });

  it('이름 바꾸기와 지우기', () => {
    expect(renameGroup(groups, 'b', '일')[1]?.name).toBe('일');
    expect(ids(removeGroup(groups, 'a'))).toEqual(['b', 'c']);
  });

  it('친구를 넣고 뺀다 — 대소문자는 서버 규칙과 같은 축이다', () => {
    const added = setGroupMember(groups, 'b', 'Bob', true);
    expect(added[1]?.members).toEqual(['bob']);
    expect(setGroupMember(added, 'b', 'BOB', true)[1]?.members).toEqual(['bob']);
    expect(setGroupMember(added, 'b', 'bob', false)[1]?.members).toEqual([]);
  });

  it('목록 순서를 따르고, 친구가 아니면 빠진다', () => {
    const members: FriendGroup[] = [{ id: 'a', name: '가족', members: ['zed', 'bob', 'gone'] }];
    const [section] = friendGroupSections(members, [friend('bob'), friend('amy'), friend('Zed')]);
    expect(section?.friends.map((f) => f.username)).toEqual(['bob', 'Zed']);
  });

  it('깨진 저장본은 빈 목록이다', () => {
    expect(parseFriendGroups(undefined)).toEqual([]);
    expect(parseFriendGroups('{')).toEqual([]);
    expect(parseFriendGroups('{"id":1}')).toEqual([]);
    expect(parseFriendGroups('[{"id":"a"},{"id":"b","name":"x","members":["m",1]}]')).toEqual([
      { id: 'b', name: 'x', members: ['m'] },
    ]);
  });
});
