import type { FriendSummary } from '@/api/schemas/friends';

/**
 * 친구 그룹 — 내 친구 목록을 내가 나눠 보는 묶음(가족 · 회사 …). 순서는 배열 순서다.
 *
 * 내 기기에만 있는 정리 취향이라 서버에 올리지 않는다. 상대는 자기가 어느 그룹에 있는지 모른다.
 * 친구 한 명이 여러 그룹에 들어갈 수 있고, 그룹에 넣어도 아래 전체 목록에서 빠지지 않는다.
 *
 * 멤버는 소문자 username 으로 둔다 — 서버 비교 규칙과 같은 축이다. 친구를 끊으면 그룹을 고치지 않아도
 * 화면에서 저절로 빠진다({@link friendGroupSections}).
 */
export interface FriendGroup {
  id: string;
  name: string;
  members: readonly string[];
}

export interface FriendGroupSection {
  group: FriendGroup;
  friends: FriendSummary[];
}

export const FRIEND_GROUP_NAME_MAX = 20;

export const memberKey = (username: string): string => username.trim().toLowerCase();

/** 앞뒤 공백을 지운 이름. 비었거나 같은 이름이 있으면 null. */
export function validGroupName(
  groups: readonly FriendGroup[],
  name: string,
  exceptId?: string,
): string | null {
  const trimmed = name.trim().slice(0, FRIEND_GROUP_NAME_MAX);
  if (trimmed.length === 0) return null;
  const key = trimmed.toLowerCase();
  const taken = groups.some((g) => g.id !== exceptId && g.name.toLowerCase() === key);
  return taken ? null : trimmed;
}

export function renameGroup(
  groups: readonly FriendGroup[],
  id: string,
  name: string,
): readonly FriendGroup[] {
  return groups.map((g) => (g.id === id ? { ...g, name } : g));
}

export function removeGroup(groups: readonly FriendGroup[], id: string): readonly FriendGroup[] {
  return groups.filter((g) => g.id !== id);
}

/** 한 칸 위(-1) · 아래(+1)로. 끝에서는 그대로. */
export function moveGroup(
  groups: readonly FriendGroup[],
  id: string,
  delta: -1 | 1,
): readonly FriendGroup[] {
  const from = groups.findIndex((g) => g.id === id);
  const to = from + delta;
  const moving = groups[from];
  if (from < 0 || to < 0 || to >= groups.length || moving === undefined) return groups;
  const next = groups.filter((g) => g.id !== id);
  next.splice(to, 0, moving);
  return next;
}

export function setGroupMember(
  groups: readonly FriendGroup[],
  id: string,
  username: string,
  member: boolean,
): readonly FriendGroup[] {
  const key = memberKey(username);
  return groups.map((g) => {
    if (g.id !== id) return g;
    const others = g.members.filter((m) => m !== key);
    return { ...g, members: member ? [...others, key] : others };
  });
}

/** 지금 친구 목록의 정렬을 따라 그룹별 친구를 고른다. 친구가 아닌 사람은 빠진다. */
export function friendGroupSections(
  groups: readonly FriendGroup[],
  friends: readonly FriendSummary[],
): FriendGroupSection[] {
  return groups.map((group) => {
    const members = new Set(group.members);
    return { group, friends: friends.filter((f) => members.has(memberKey(f.username))) };
  });
}

/** 저장본 읽기 — 깨진 값은 빈 목록이다. 그룹 때문에 친구 탭이 못 뜨면 안 된다. */
export function parseFriendGroups(raw: string | undefined): readonly FriendGroup[] {
  if (raw === undefined) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.flatMap((item: unknown) => {
      const g = item as Partial<FriendGroup> | null;
      if (typeof g?.id !== 'string' || typeof g.name !== 'string' || !Array.isArray(g.members)) {
        return [];
      }
      const members = g.members.filter((m): m is string => typeof m === 'string');
      return [{ id: g.id, name: g.name, members }];
    });
  } catch {
    return [];
  }
}
