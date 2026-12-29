/**
 * 안읽음 배지는 **앱을 다시 켜도 남는다** (2026-10-21 · 5대 QA).
 *
 * 예전엔 메모리에만 있어 재시작하면 0 이었다. 1:1 은 대화 DB 의 읽음 기준으로 다시 세지만
 * 단톡은 이 숫자뿐이라, 앱을 껐다 켜면 안 읽은 단톡 배지가 사라졌다.
 */

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockSecure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => {
    mockSecure.set(k, v);
  },
  deleteItemAsync: async (k: string) => {
    mockSecure.delete(k);
  },
}));

import { __resetUnreadPersistence, useUnreadStore } from '@/features/notifications/unread-store';

const G = 'g_' + 'a'.repeat(64);
const SG = 'sg_' + 'b'.repeat(64);
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const store = () => useUnreadStore.getState();

beforeEach(() => {
  mockSecure.clear();
  __resetUnreadPersistence();
});

it('재시작해도 단톡 배지가 남는다', async () => {
  await store().hydrate();
  store().increment(G);
  store().increment(G);
  store().increment(SG);
  await flush();

  __resetUnreadPersistence(); // 앱 재시작
  await store().hydrate();
  expect(store().counts).toEqual({ [G]: 2, [SG]: 1 });
});

it('복원 전에 도착한 것은 더하고, 복원 전에 연 방은 되살리지 않는다', async () => {
  await store().hydrate();
  store().increment(G);
  store().increment(SG);
  await flush();
  __resetUnreadPersistence();

  store().increment(G); // 켜자마자 밀린 메시지 도착
  store().clearRow(SG); // 복원 전에 그 방을 열었다
  await store().hydrate();
  expect(store().counts).toEqual({ [G]: 2 });
});

it('비밀 1:1 버킷은 저장하지 않는다 — 그 행은 비밀 대화 DB 로 다시 센다', async () => {
  await store().hydrate();
  store().increment('upeer', true);
  store().increment(G);
  await flush();
  expect(JSON.parse(mockSecure.get('unread_counts.v1') ?? '{}')).toEqual({ [G]: 1 });
});

it('다른 계정 로그인(clearAll)은 저장본까지 지운다', async () => {
  await store().hydrate();
  store().increment(G);
  await flush();
  await store().clearAll();

  __resetUnreadPersistence();
  await store().hydrate();
  expect(store().counts).toEqual({});
});

it('저장본을 읽기 전에는 쓰지 않는다 — 켜자마자 온 1건이 저장본을 덮지 않게', async () => {
  mockSecure.set('unread_counts.v1', JSON.stringify({ [G]: 4 }));
  store().increment(G);
  await flush();
  expect(JSON.parse(mockSecure.get('unread_counts.v1') ?? '{}')).toEqual({ [G]: 4 });
  await store().hydrate();
  await flush();
  expect(store().counts[G]).toBe(5);
  expect(JSON.parse(mockSecure.get('unread_counts.v1') ?? '{}')).toEqual({ [G]: 5 });
});

it('lowerTo — 내 PC 에서 읽은 만큼 일반 방 배지만 줄이고, 늘리거나 비밀 1:1 버킷을 건드리지 않는다', async () => {
  await store().hydrate();
  for (let i = 0; i < 3; i++) store().increment('bobby');
  store().increment('bobby', true);
  store().lowerTo('bobby', 1);
  expect(store().counts).toEqual({ bobby: 1, 'secret:bobby': 1 });
  store().lowerTo('bobby', 5);
  expect(store().counts.bobby).toBe(1);
  store().lowerTo('bobby', 0);
  expect(store().counts).toEqual({ 'secret:bobby': 1 });
});
