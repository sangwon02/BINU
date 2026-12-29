/**
 * 주변 찾기 권한 — 창을 두 번 띄우지 않는다 (2026-10-30 · `ensureNearbyPermissions`).
 *
 * 권한 창이 뜨면 앱이 잠깐 뒤로 가 Find 화면이 찾기를 끄고, 돌아오면 다시 켜며 또 물었다 — "거부" 를
 * 누르면 같은 창이 바로 다시 떴다. 지키는 것: 다 허용돼 있으면 묻지 않는다 · 묻는 중이면 그 답을
 * 같이 기다린다 · 방금 받은 답은 몇 초 동안 그대로 쓴다 · 그 뒤에는 다시 묻는다. iOS 는 묻지 않는다.
 */
import { PermissionsAndroid, Platform } from 'react-native';

import {
  __resetNearbyPermissionMemo,
  ensureNearbyPermissions,
  NEARBY_PERMISSION_ANSWER_REUSE_MS,
} from '@/features/nearby/nearby-native';

const GRANTED = PermissionsAndroid.RESULTS.GRANTED;
const DENIED = PermissionsAndroid.RESULTS.DENIED;

let checkSpy: jest.SpyInstance;
let requestSpy: jest.SpyInstance;

beforeEach(() => {
  __resetNearbyPermissionMemo();
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.spyOn(Platform, 'Version', 'get').mockReturnValue(34);
  checkSpy = jest.spyOn(PermissionsAndroid, 'check').mockResolvedValue(false);
  requestSpy = jest.spyOn(PermissionsAndroid, 'requestMultiple');
});

afterEach(() => {
  jest.restoreAllMocks();
});

const answer = (value: string) => ({
  [PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN]: value,
  [PermissionsAndroid.PERMISSIONS.BLUETOOTH_ADVERTISE]: value,
  [PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT]: value,
});

it('다 허용돼 있으면 묻지 않는다', async () => {
  checkSpy.mockResolvedValue(true);
  await expect(ensureNearbyPermissions()).resolves.toBe(true);
  expect(requestSpy).not.toHaveBeenCalled();
});

it('묻는 중에 또 부르면 같은 창의 답을 기다린다', async () => {
  let reply!: (v: Record<string, string>) => void;
  requestSpy.mockImplementation(
    () => new Promise((resolve) => (reply = resolve as (v: Record<string, string>) => void)),
  );
  const first = ensureNearbyPermissions();
  const second = ensureNearbyPermissions();
  await Promise.resolve();
  await Promise.resolve();
  reply(answer(GRANTED));
  await expect(first).resolves.toBe(true);
  await expect(second).resolves.toBe(true);
  expect(requestSpy).toHaveBeenCalledTimes(1);
});

it('방금 거부한 답은 몇 초 동안 그대로 쓴다 — 그 뒤에는 다시 묻는다', async () => {
  let now = 1_000;
  requestSpy.mockResolvedValue(answer(DENIED));
  await expect(ensureNearbyPermissions(() => now)).resolves.toBe(false);
  now += NEARBY_PERMISSION_ANSWER_REUSE_MS - 1;
  await expect(ensureNearbyPermissions(() => now)).resolves.toBe(false);
  expect(requestSpy).toHaveBeenCalledTimes(1);
  now += 1;
  await ensureNearbyPermissions(() => now);
  expect(requestSpy).toHaveBeenCalledTimes(2);
});

it('iOS 는 묻지 않는다', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  await expect(ensureNearbyPermissions()).resolves.toBe(true);
  expect(checkSpy).not.toHaveBeenCalled();
});
