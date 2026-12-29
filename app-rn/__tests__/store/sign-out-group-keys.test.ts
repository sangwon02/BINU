/**
 * 계정 전환 정리가 이전 계정의 그룹 마스터키와 **방장 서명키**까지 지우는가.
 *
 * 회귀 배경 (2026-10-14 검토): SecureStore 는 키를 열거할 수 없어서 정리가 그룹 키를 하나도
 * 지우지 못했다. 같은 폰에서 A 가 로그아웃하고 B 가 로그인했을 때 B 가 A 가 만든 그룹의
 * 멤버라면, B 화면에 폭파 버튼이 뜨고(`canBlastGroup` 은 서명키가 있으면 true) A 의 키로
 * 서명한 폭파를 서버가 받아들였다.
 *
 * 같은 계정이 다시 로그인하는 경우의 기존 동작(그룹 키 유지)은 바꾸지 않는다 — 일반
 * 로그아웃은 그룹 id 를 기록만 하고, 지우는 것은 다른 계정이 로그인할 때다.
 */

import * as SecureStore from 'expo-secure-store';

import { conversationsQueryKey } from '@/api/hooks/useConversations';
import {
  deleteAllGroupKeys,
  deleteGroupMasterKey,
  getGroupMasterKey,
  getGroupOwnerPriv,
  saveGroupMasterKey,
  saveGroupOwnerPriv,
} from '@/features/chats/group-master-key-store';
import { canBlastGroup } from '@/features/chats/secret-blast';
import { queryClient } from '@/lib/query-client';
import { runAccountSwitchCleanup, runSignOutCleanup } from '@/store/sign-out-cleanup';

// jest.mock 은 babel-jest 가 import 위로 끌어올린다 — 팩토리 안의 mock 접두 변수는 호출 시점에 읽힌다.
const mockSecureStore = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK: 0,
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

jest.setTimeout(30_000);

const KEY = new Uint8Array(32).fill(7);
const G_INDEXED = `sg_${'a'.repeat(32)}`;
const G_SECOND = `g_${'b'.repeat(32)}`;
/** 인덱스가 생기기 전에 저장된 키 — 서버 대화 목록으로만 찾을 수 있다. */
const G_LEGACY = `sg_${'c'.repeat(32)}`;

function groupKeys(): string[] {
  return [...mockSecureStore.keys()].filter((key) => key.startsWith('group.'));
}

beforeEach(() => {
  mockSecureStore.clear();
  queryClient.clear();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.mocked(SecureStore.setItemAsync).mockClear();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('그룹 키 인덱스', () => {
  it('저장한 그룹은 인덱스로 찾아 모두 지운다', async () => {
    await saveGroupMasterKey(G_INDEXED, KEY);
    await saveGroupOwnerPriv(G_INDEXED, KEY);
    await saveGroupMasterKey(G_SECOND, KEY);

    await deleteAllGroupKeys();

    expect(groupKeys()).toEqual([]);
    expect(await getGroupOwnerPriv(G_INDEXED)).toBeNull();
  });

  it('인덱스에 없는 옛 키도 호출부가 넘긴 id 로 지운다', async () => {
    mockSecureStore.set(`group.owner_priv.${G_LEGACY}`, 'legacy');
    mockSecureStore.set(`group.master_key.${G_LEGACY}`, 'legacy');

    await deleteAllGroupKeys([G_LEGACY]);

    expect(groupKeys()).toEqual([]);
  });

  it('그룹 하나를 지우면 인덱스에서도 빠진다', async () => {
    await saveGroupMasterKey(G_INDEXED, KEY);
    await saveGroupMasterKey(G_SECOND, KEY);

    await deleteGroupMasterKey(G_INDEXED);

    expect(JSON.parse(mockSecureStore.get('group.key-index') ?? '[]')).toEqual([G_SECOND]);
    expect(await getGroupMasterKey(G_SECOND)).not.toBeNull();
  });
});

describe('로그아웃 · 계정 전환 · 그룹 키', () => {
  it('일반 로그아웃은 그룹 키를 지우지 않는다 — 같은 계정이 다시 로그인하면 그대로 쓴다', async () => {
    await saveGroupOwnerPriv(G_INDEXED, KEY);
    await saveGroupMasterKey(G_INDEXED, KEY);

    await runSignOutCleanup();

    expect(await getGroupOwnerPriv(G_INDEXED)).not.toBeNull();
    expect(await getGroupMasterKey(G_INDEXED)).not.toBeNull();
  });

  it('다른 계정이 로그인하면 이전 계정의 서명키가 남지 않아 그 그룹을 폭파할 수 없다', async () => {
    await saveGroupOwnerPriv(G_INDEXED, KEY);
    await saveGroupMasterKey(G_INDEXED, KEY);
    // 인덱스가 생기기 전에 저장된 키 — 로그아웃 때 목록에 있던 그룹이라 기록된다.
    mockSecureStore.set(`group.owner_priv.${G_LEGACY}`, 'legacy');
    queryClient.setQueryData(conversationsQueryKey(), [
      { conversation_id: G_LEGACY, type: 'group' },
    ]);
    expect(await canBlastGroup(G_INDEXED, 'member')).toBe(true);

    // auth.ts 의 계정 전환 순서 그대로: 로그아웃 정리 → 전환 정리.
    await runSignOutCleanup();
    await runAccountSwitchCleanup();

    expect(groupKeys()).toEqual([]);
    expect(await canBlastGroup(G_INDEXED, 'member')).toBe(false);
  });
});
