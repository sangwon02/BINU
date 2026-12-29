/**
 * 내가 한 강퇴 · 초대 줄은 **앱을 다시 켜도 남는다** (2026-10-21 · 5대 QA).
 *
 * 서버는 보낸 사람에게 그 신호를 돌려주지 않아, 방장이 앱을 다시 켜면 자기가 한 일만 방에서
 * 사라졌다. 남이 한 일은 서버가 다시 재생해 주므로 저장하지 않는다.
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

import { recordOwnKickNotice } from '@/features/chats/app-leave-notice-handler';
import {
  __resetOwnNoticeRestore,
  clearAllOwnNotices,
  useSystemNoticeStore,
} from '@/features/chats/system-notice-store';

const G = 'g_' + 'a'.repeat(64);
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const kick = { text: '아이폰17님이 내보내졌습니다.', ts: 1_000, sortTs: 900, byUserId: 'u17' };

beforeEach(() => {
  mockSecure.clear();
  __resetOwnNoticeRestore();
  useSystemNoticeStore.setState({ byRoom: {} });
});

it('내 강퇴 줄은 재시작 뒤 방을 그릴 때 되살아난다 — 한 번만', async () => {
  useSystemNoticeStore.getState().addOwn(G, kick);
  await flush();

  useSystemNoticeStore.setState({ byRoom: {} }); // 재시작
  __resetOwnNoticeRestore();
  await useSystemNoticeStore.getState().restoreOwn(G);
  await useSystemNoticeStore.getState().restoreOwn(G);
  expect(useSystemNoticeStore.getState().byRoom[G]).toEqual([kick]);
});

it('남이 한 일(add)은 저장하지 않는다 — 서버가 다시 보내 준다', async () => {
  useSystemNoticeStore.getState().add(G, { ...kick, byUserId: 'other' });
  await flush();
  expect(mockSecure.size).toBe(0);
});

it('방을 지우면 그 방의 내 줄도 지운다', async () => {
  useSystemNoticeStore.getState().addOwn(G, kick);
  await flush();
  useSystemNoticeStore.getState().clearRoom(G);
  await flush();
  __resetOwnNoticeRestore();
  await useSystemNoticeStore.getState().restoreOwn(G);
  expect(useSystemNoticeStore.getState().byRoom[G]).toBeUndefined();
});

it('다른 계정 로그인은 모든 방의 내 줄을 지운다', async () => {
  useSystemNoticeStore.getState().addOwn(G, kick);
  await flush();
  await clearAllOwnNotices();
  expect(mockSecure.size).toBe(0);
});

/** 회귀 (2026-10-21 · 2차 QA): 같은 사람을 두 번째로 내보내면 줄이 안 생겼다(같은 사람 · 같은 문장 = 중복). */
it('같은 사람을 다시 내보내면 줄이 하나 더 생긴다', () => {
  recordOwnKickNotice(G, { displayName: '아이폰17', targetUsername: 'u17' }, () => 1_000);
  recordOwnKickNotice(G, { displayName: '아이폰17', targetUsername: 'u17' }, () => 900_000);
  expect(useSystemNoticeStore.getState().byRoom[G]).toHaveLength(2);
});
