import { createMMKV } from 'react-native-mmkv';
import { create } from 'zustand';

import {
  moveGroup,
  parseFriendGroups,
  removeGroup,
  renameGroup,
  setGroupMember,
  validGroupName,
  type FriendGroup,
} from './friend-groups-model';

const STORAGE_KEY = 'friend-groups.v1';

let storage: ReturnType<typeof createMMKV> | null = null;
const groupStorage = () => (storage ??= createMMKV({ id: 'binu.friend-groups' }));

function load(): readonly FriendGroup[] {
  return parseFriendGroups(groupStorage().getString(STORAGE_KEY));
}

function save(groups: readonly FriendGroup[]): void {
  groupStorage().set(STORAGE_KEY, JSON.stringify(groups));
}

interface FriendGroupsState {
  groups: readonly FriendGroup[];
  /** 이름이 비었거나 같은 이름이 있으면 false. */
  create(name: string): boolean;
  rename(id: string, name: string): boolean;
  remove(id: string): void;
  move(id: string, delta: -1 | 1): void;
  setMember(id: string, username: string, member: boolean): void;
  /** 로그아웃 · 계정 전환 — 다른 계정에 이전 계정의 그룹이 보이면 안 된다. */
  clear(): void;
}

let nextId = 0;
const newGroupId = () => `g${Date.now().toString(36)}${(nextId++).toString(36)}`;

export const useFriendGroupsStore = create<FriendGroupsState>((set, get) => {
  const apply = (groups: readonly FriendGroup[]) => {
    set({ groups });
    save(groups);
  };
  return {
    groups: load(),
    create: (name) => {
      const { groups } = get();
      const valid = validGroupName(groups, name);
      if (valid === null) return false;
      apply([...groups, { id: newGroupId(), name: valid, members: [] }]);
      return true;
    },
    rename: (id, name) => {
      const { groups } = get();
      const valid = validGroupName(groups, name, id);
      if (valid === null) return false;
      apply(renameGroup(groups, id, valid));
      return true;
    },
    remove: (id) => apply(removeGroup(get().groups, id)),
    move: (id, delta) => apply(moveGroup(get().groups, id, delta)),
    setMember: (id, username, member) => apply(setGroupMember(get().groups, id, username, member)),
    clear: () => apply([]),
  };
});
