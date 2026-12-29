import type { GroupMember } from '@/api/schemas/group';
import {
  canActOnMember,
  canManageGroup,
  canPostMessage,
  isGroupConversation,
  isOwner,
  roleLabel,
  roleRank,
  sortGroupMembers,
} from '@/features/chats/group-model';

function member(username: string, role: string, nickname = username): GroupMember {
  return { username, nickname, role, joined_at: null, profile_image_url: null };
}

describe('roleRank / roleLabel', () => {
  it('ranks owner > admin > member > unknown', () => {
    expect(roleRank('owner')).toBeGreaterThan(roleRank('admin'));
    expect(roleRank('admin')).toBeGreaterThan(roleRank('member'));
    expect(roleRank('member')).toBeGreaterThan(roleRank('???'));
    expect(roleRank(null)).toBe(0);
  });
  it('labels owner/admin in English, blank for member', () => {
    expect(roleLabel('owner')).toBe('Owner');
    expect(roleLabel('admin')).toBe('Admin');
    expect(roleLabel('member')).toBe('');
  });
});

describe('isGroupConversation', () => {
  it('is true only for group type (case-insensitive)', () => {
    expect(isGroupConversation({ type: 'group' })).toBe(true);
    expect(isGroupConversation({ type: 'GROUP' })).toBe(true);
    expect(isGroupConversation({ type: 'normal' })).toBe(false);
    expect(isGroupConversation({ type: 'secret' })).toBe(false);
  });
});

describe('sortGroupMembers', () => {
  it('orders owner → admin → member then nickname', () => {
    const sorted = sortGroupMembers([
      member('c', 'member', '나나'),
      member('a', 'owner', '가가'),
      member('b', 'admin', '다다'),
      member('d', 'member', '가나'),
    ]);
    expect(sorted.map((m) => m.username)).toEqual(['a', 'b', 'd', 'c']);
  });
  it('does not mutate the input', () => {
    const input = [member('b', 'member'), member('a', 'owner')];
    sortGroupMembers(input);
    expect(input.map((m) => m.username)).toEqual(['b', 'a']);
  });
});

describe('canManageGroup / isOwner', () => {
  it('owner and admin can manage; member cannot', () => {
    expect(canManageGroup('owner')).toBe(true);
    expect(canManageGroup('admin')).toBe(true);
    expect(canManageGroup('member')).toBe(false);
    expect(canManageGroup(null)).toBe(false);
  });
  it('only owner is owner', () => {
    expect(isOwner('owner')).toBe(true);
    expect(isOwner('admin')).toBe(false);
  });
});

describe('canPostMessage', () => {
  it('everyone posts when owner-only mode is off', () => {
    expect(canPostMessage(false, 'member')).toBe(true);
    expect(canPostMessage(null, 'member')).toBe(true);
  });
  it('blocks plain members when owner-only mode is on', () => {
    expect(canPostMessage(true, 'member')).toBe(false);
    expect(canPostMessage(true, 'admin')).toBe(true);
    expect(canPostMessage(true, 'owner')).toBe(true);
  });
});

describe('canActOnMember', () => {
  it('requires strictly higher rank', () => {
    expect(canActOnMember('owner', 'admin')).toBe(true);
    expect(canActOnMember('admin', 'member')).toBe(true);
    expect(canActOnMember('admin', 'admin')).toBe(false);
    expect(canActOnMember('member', 'owner')).toBe(false);
  });
});
