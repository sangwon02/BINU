/**
 * 모듈 등록 이력 (2026-11-12) — '모듈 없으면 가리기' 스위치를 열어 주는 근거. 한 번 적으면 모듈 초기화 뒤에도
 * 남고, 이 기기 데이터 전체 삭제(다른 계정 로그인) 때만 지운다.
 */
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY',
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockSecure.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockSecure.delete(k);
  }),
}));

import { renderHook } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';

import {
  __testing,
  backfillModuleRegistrationFromAnchor,
  clearModuleRegistrationHistory,
  hydrateModuleRegistrationHistory,
  markModuleRegistered,
  useModuleGateSwitchUsable,
  useModuleRegistrationHistory,
} from '@/features/module/option-b/module-registration-history';

const KEY = 'binu.module.registration-history.v1';
const ANCHOR_KEY = 'binu.module.identity_pub.trusted.v1';
const registered = () => useModuleRegistrationHistory.getState().registered;

beforeEach(() => {
  mockSecure.clear();
  __testing.reset();
});

it('등록하면 바로 메모리와 저장소에 남는다', async () => {
  expect(registered()).toBe(false);
  await markModuleRegistered();
  expect(registered()).toBe(true);
  expect(mockSecure.get(KEY)).toBe('1');
});

it('저장해 둔 이력을 읽는다', async () => {
  mockSecure.set(KEY, '1');
  await hydrateModuleRegistrationHistory();
  expect(registered()).toBe(true);
});

it('이력은 없지만 예전 앵커가 있으면 등록한 것으로 치고 이력도 남긴다', async () => {
  mockSecure.set(ANCHOR_KEY, 'cd'.repeat(32));
  await hydrateModuleRegistrationHistory();
  expect(registered()).toBe(true);
  expect(mockSecure.get(KEY)).toBe('1');
});

it('이력도 앵커도 없으면 등록 전이다', async () => {
  await hydrateModuleRegistrationHistory();
  expect(registered()).toBe(false);
  expect(mockSecure.has(KEY)).toBe(false);
});

it('모듈 초기화 직전 보정 — 앵커가 있으면 이력을 남기고, 없으면 남기지 않는다', async () => {
  await backfillModuleRegistrationFromAnchor();
  expect(registered()).toBe(false);
  mockSecure.set(ANCHOR_KEY, 'ef'.repeat(32));
  await backfillModuleRegistrationFromAnchor();
  expect(registered()).toBe(true);
  // 초기화가 앵커를 지워도 이력은 남는다.
  mockSecure.delete(ANCHOR_KEY);
  __testing.reset();
  await hydrateModuleRegistrationHistory();
  expect(registered()).toBe(true);
});

it('이 기기 데이터 전체 삭제 때 지운다', async () => {
  await markModuleRegistered();
  await clearModuleRegistrationHistory();
  expect(registered()).toBe(false);
  expect(mockSecure.has(KEY)).toBe(false);
});

it('지우기 전에 시작한 읽기가 늦게 끝나도 옛 이력을 되살리지 않는다', async () => {
  mockSecure.set(KEY, '1');
  let release!: () => void;
  jest.mocked(SecureStore.getItemAsync).mockImplementationOnce(
    (k: string) =>
      new Promise((r) => {
        release = () => r(mockSecure.get(k) ?? null);
      }),
  );
  const pending = hydrateModuleRegistrationHistory();
  await clearModuleRegistrationHistory();
  release();
  await pending;
  expect(registered()).toBe(false);
});

it('읽는 사이 등록이 끝나면 그 등록을 덮지 않는다', async () => {
  let release!: () => void;
  jest.mocked(SecureStore.getItemAsync).mockImplementationOnce(
    () =>
      new Promise((r) => {
        release = () => r(null);
      }),
  );
  const pending = hydrateModuleRegistrationHistory();
  await markModuleRegistered();
  release();
  await pending;
  expect(registered()).toBe(true);
});

it('읽기가 한 번 실패하면 확정하지 않고 다음에 다시 읽는다', async () => {
  mockSecure.set(KEY, '1');
  jest.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error('keychain busy'));
  await hydrateModuleRegistrationHistory();
  expect(registered()).toBe(false);
  expect(useModuleRegistrationHistory.getState().hydrated).toBe(false);
  await hydrateModuleRegistrationHistory();
  expect(registered()).toBe(true);
});

it('저장이 실패해도 등록 흐름은 막지 않는다', async () => {
  jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error('keychain'));
  await expect(markModuleRegistered()).resolves.toBeUndefined();
  expect(registered()).toBe(true);
});

it('등록 전에는 스위치를 쓸 수 없고, 등록하면 쓸 수 있다', async () => {
  const { result } = await renderHook(() => useModuleGateSwitchUsable());
  expect(result.current).toBe(false);
  await markModuleRegistered();
  expect(useModuleRegistrationHistory.getState().registered).toBe(true);
});
