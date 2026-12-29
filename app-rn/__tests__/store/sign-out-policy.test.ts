/**
 * 보안 파일과 로그아웃 · 전체 삭제 — 로그아웃은 메모리만 비우고(같은 계정이 다시 들어오면 이어 쓴다),
 * 전체 삭제(다른 계정 로그인 · 계정 없음)는 저장분 · 저장소 열쇠 · 솔트까지 지운다.
 * 정리 함수는 단계마다 `safe()` 로 감싸여 있어 실제 함수를 그대로 돌린다(sign-out-keeps-data.test 와 같은 틀).
 */
import { createMMKV } from 'react-native-mmkv';

import { assistantService } from '@/features/assistant/assistant-service';
import { POLICY_SALT_KEY } from '@/features/policy/policy-salt';
import {
  __resetPolicyStorageForTests,
  POLICY_STORAGE_KEY_NAME,
  readPolicyJson,
} from '@/features/policy/policy-storage';
import { usePolicyStore } from '@/features/policy/policy-store';
import { useCryptoStore } from '@/store/crypto-store';
import { runLocalDataWipe, runSignOutCleanup } from '@/store/sign-out-cleanup';

// jest.mock 은 babel-jest 가 import 위로 끌어올린다 — 팩토리 안의 mock 접두 변수는 호출 시점에 읽힌다.
const mockPurges = {
  normal: jest.fn(async () => undefined),
  group: jest.fn(async () => undefined),
  reactions: jest.fn(async () => undefined),
  secret1to1: jest.fn(async () => undefined),
  secretGroup: jest.fn(async () => undefined),
  legacySecret: jest.fn(async () => undefined),
};

jest.mock('@/features/chats/normal-signal-message-store-instance', () => ({
  ...jest.requireActual('@/features/chats/normal-signal-message-store-instance'),
  purgeNormalSignalPersistence: () => mockPurges.normal(),
}));
jest.mock('@/features/chats/normal-group-store-instance', () => ({
  ...jest.requireActual('@/features/chats/normal-group-store-instance'),
  purgeNormalGroupPersistence: () => mockPurges.group(),
}));
jest.mock('@/features/chats/message-reactions-store-instance', () => ({
  ...jest.requireActual('@/features/chats/message-reactions-store-instance'),
  purgeMessageReactionsPersistence: () => mockPurges.reactions(),
}));
jest.mock('@/features/chats/secret-signal-message-store-instance', () => ({
  ...jest.requireActual('@/features/chats/secret-signal-message-store-instance'),
  purgeSecretSignalPersistence: () => mockPurges.secret1to1(),
}));
jest.mock('@/features/chats/secret-group-message-store-instance', () => ({
  ...jest.requireActual('@/features/chats/secret-group-message-store-instance'),
  purgeSecretGroupPersistence: () => mockPurges.secretGroup(),
}));
jest.mock('@/features/chats/secret-message-store-instance', () => ({
  ...jest.requireActual('@/features/chats/secret-message-store-instance'),
  purgeSecretPersistence: () => mockPurges.legacySecret(),
}));

const mockSecureStore = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

jest.setTimeout(30_000);

beforeEach(async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(assistantService, 'resetSession').mockResolvedValue(undefined);
  jest.spyOn(assistantService, 'wipeAll').mockResolvedValue(undefined);
  mockSecureStore.clear();
  createMMKV({ id: 'binu.policy' }).clearAll();
  usePolicyStore.getState().reset();
  __resetPolicyStorageForTests();
  await usePolicyStore.getState().hydrate('alice');
  const result = await usePolicyStore.getState().applyPreset('회사원');
  expect(result.ok).toBe(true);
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('로그아웃은 메모리 사본만 비우고, 같은 계정이 다시 들어오면 이어 쓴다', async () => {
  await runSignOutCleanup();

  expect(usePolicyStore.getState()).toMatchObject({ account: null, policy: null, salt: null });
  expect(await readPolicyJson('alice')).not.toBeNull();
  expect(mockSecureStore.has(POLICY_SALT_KEY)).toBe(true);

  await usePolicyStore.getState().hydrate('alice');
  expect(usePolicyStore.getState().policy?.name).toBe('회사원 예시');
});

it('전체 삭제는 메모리 · 저장분 · 저장소 열쇠 · 솔트를 모두 지운다', async () => {
  jest.spyOn(useCryptoStore.getState(), 'reset').mockResolvedValue(undefined);

  await runLocalDataWipe();

  expect(usePolicyStore.getState().policy).toBeNull();
  expect(mockSecureStore.has(POLICY_SALT_KEY)).toBe(false);
  expect(mockSecureStore.has(POLICY_STORAGE_KEY_NAME)).toBe(false);
  expect(createMMKV({ id: 'binu.policy' }).getAllKeys()).toEqual([]);

  await usePolicyStore.getState().hydrate('alice');
  expect(usePolicyStore.getState().policy).toBeNull();
});
