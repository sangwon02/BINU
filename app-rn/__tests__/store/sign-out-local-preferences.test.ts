/**
 * 계정 전환 정리가 **방별 로컬 설정**까지 지우는가.
 *
 * 회귀 배경: 고정 · 잠금 PIN · 알림 끄기 · 읽음 커서 · 눌러서 보기는 방 id 를 키로
 * SecureStore 에 남는데, 정리가 이 저장소들을 건드리지 않았다. 방 id 는 계정을 가리지 않고
 * 겹치므로(일반 1:1 = 상대 username), 같은 폰에서 다른 계정으로 로그인하면 같은 상대와의
 * 방에서 **이전 계정이 건 PIN 에 막히거나** 알림을 못 받았다.
 *
 * 같은 계정이 다시 로그인하는 경우의 기존 동작(설정 유지)은 바꾸지 않는다 — 일반 로그아웃
 * (`runSignOutCleanup`)은 남기고, 다른 계정이 로그인할 때(`runAccountSwitchCleanup`) 지운다.
 *
 * 정리 함수는 각 단계가 `safe()` 로 감싸여 jest 에서도 끝까지 완주하므로 배선을 흉내내지
 * 않고 실제 함수를 그대로 돌린다.
 */

import * as SecureStore from 'expo-secure-store';

import { usePinnedConversationsStore } from '@/features/chats/pinned-conversations-store';
import { useReadReceiptStore } from '@/features/chats/read-receipt-store';
import { isRoomLocked, useRoomLockStore } from '@/features/chats/room-lock-store';
import { useTapToRevealStore } from '@/features/chats/tap-to-reveal-store';
import {
  CONTACT_AUTO_ADD_STORAGE_KEY,
  useContactAutoAddStore,
} from '@/features/friends/contact-sync';
import { useModuleConnectionLog } from '@/features/module/module-connection-log';
import {
  isConversationMuted,
  useNotificationMuteStore,
} from '@/features/notifications/notification-mute-store';
import { runAccountSwitchCleanup, runSignOutCleanup } from '@/store/sign-out-cleanup';

// jest.mock 은 babel-jest 가 import 위로 끌어올린다 — 팩토리 안의 mock 접두 변수는 호출 시점에 읽힌다.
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

const KEYS = {
  pinned: 'binu.chats.pinned-rooms',
  locked: 'binu.chats.locked-rooms',
  pinCarol: 'binu.secret-pin.carol',
  pinDave: 'binu.secret-pin.dave',
  muted: 'binu.notifications.muted-rooms',
  cursors: 'binu.chats.read-cursors',
  tapToReveal: 'binu.chats.tap-to-reveal-rooms',
  connectionLog: 'binu.module.connection.log',
};

const PENDING_SECRET_BLASTS_KEY = 'binu.chats.pending-secret-blasts';

beforeEach(() => {
  mockSecureStore.clear();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  usePinnedConversationsStore.setState({ pinned: {}, hydrated: false });
  useRoomLockStore.setState({ locked: {}, hydrated: false });
  useNotificationMuteStore.setState({ muted: {}, hydrated: false });
  useReadReceiptStore.setState({ cursors: {}, hydrated: false });
  useTapToRevealStore.setState({ enabled: {}, hydrated: false });
  useModuleConnectionLog.setState({ entries: [], hydrated: false });
});

afterEach(() => {
  jest.restoreAllMocks();
});

/** 이전 계정의 방별 설정을 메모리 · 디스크에 깔아 둔다. dave 는 디스크에만 있다. */
function seedPreferences(): void {
  usePinnedConversationsStore.setState({ pinned: { 'normal:carol': 0 }, hydrated: true });
  mockSecureStore.set(KEYS.pinned, JSON.stringify(['normal:carol']));
  // dave 는 디스크에만 있다 — 앱을 켜고 hydrate 전에 로그아웃/전환하는 경우.
  useRoomLockStore.setState({ locked: { carol: true }, hydrated: true });
  mockSecureStore.set(KEYS.locked, JSON.stringify(['carol', 'dave']));
  mockSecureStore.set(KEYS.pinCarol, 'hash-carol');
  mockSecureStore.set(KEYS.pinDave, 'hash-dave');
  useNotificationMuteStore.setState({ muted: { carol: true }, hydrated: true });
  mockSecureStore.set(KEYS.muted, JSON.stringify(['carol']));
  useReadReceiptStore.setState({ cursors: { carol: { carol: 123 } }, hydrated: true });
  mockSecureStore.set(KEYS.cursors, JSON.stringify({ carol: { carol: 123 } }));
  useTapToRevealStore.setState({ enabled: { carol: true }, hydrated: true });
  mockSecureStore.set(KEYS.tapToReveal, JSON.stringify(['carol']));
  useModuleConnectionLog.setState({ entries: [{ at: 1, event: 'connected' }], hydrated: true });
  mockSecureStore.set(KEYS.connectionLog, JSON.stringify([{ at: 1, event: 'connected' }]));
}

describe('runSignOutCleanup · 방별 로컬 설정', () => {
  it('일반 로그아웃은 남긴다 — 같은 계정이 다시 로그인하면 그대로 쓴다(기존 동작)', async () => {
    seedPreferences();

    await runSignOutCleanup();

    expect(usePinnedConversationsStore.getState().pinned).toEqual({ 'normal:carol': 0 });
    expect(isRoomLocked('carol')).toBe(true);
    expect(isConversationMuted('carol')).toBe(true);
    for (const key of Object.values(KEYS)) {
      expect(mockSecureStore.has(key)).toBe(true);
    }
  });

  it('아직 전달되지 않은 폭파 지시는 남긴다 — 강제 로그아웃마다 지우면 상대 폰에 방이 남는다', async () => {
    const pending = JSON.stringify([
      { roomId: 'sd_x', peerUserId: 'carol', ownerUsername: 'alice', createdAt: 1 },
    ]);
    mockSecureStore.set(PENDING_SECRET_BLASTS_KEY, pending);

    await runSignOutCleanup();

    expect(mockSecureStore.get(PENDING_SECRET_BLASTS_KEY)).toBe(pending);
  });
});

describe('runAccountSwitchCleanup · 방별 로컬 설정', () => {
  it('다른 계정이 로그인하면 메모리와 SecureStore 저장본을 모두 비운다', async () => {
    seedPreferences();

    await runAccountSwitchCleanup();

    expect(usePinnedConversationsStore.getState().pinned).toEqual({});
    expect(isRoomLocked('carol')).toBe(false);
    expect(isConversationMuted('carol')).toBe(false);
    expect(useReadReceiptStore.getState().cursors).toEqual({});
    expect(useTapToRevealStore.getState().enabled).toEqual({});
    expect(useModuleConnectionLog.getState().entries).toEqual([]);
    for (const key of Object.values(KEYS)) {
      expect(mockSecureStore.has(key)).toBe(false);
    }
  });

  it('비운 뒤에는 hydrate 가 이전 계정 값을 다시 읽지 않는다', async () => {
    mockSecureStore.set(KEYS.muted, JSON.stringify(['carol']));

    await runAccountSwitchCleanup();
    await useNotificationMuteStore.getState().hydrate();

    expect(isConversationMuted('carol')).toBe(false);
  });

  it('연락처로 친구 자동 추가 동의도 비운다 (2026-10-31) — 새 계정에게 다시 묻는다', async () => {
    useContactAutoAddStore.setState({
      owner: 'alice',
      enabled: true,
      lastSyncAt: 123,
      hydrated: true,
    });
    mockSecureStore.set(
      CONTACT_AUTO_ADD_STORAGE_KEY,
      JSON.stringify({ owner: 'alice', enabled: true, lastSyncAt: 123 }),
    );

    await runAccountSwitchCleanup();

    const state = useContactAutoAddStore.getState();
    expect(state.enabled).toBeNull();
    expect(state.lastSyncAt).toBe(0);
    expect(state.owner).toBeNull();
    expect(mockSecureStore.has(CONTACT_AUTO_ADD_STORAGE_KEY)).toBe(false);
  });
});

describe('runSignOutCleanup · 연락처 자동 추가 (2026-10-31)', () => {
  it('일반 로그아웃은 동의를 남긴다 — 같은 계정이 다시 로그인하면 그대로 쓴다', async () => {
    useContactAutoAddStore.setState({ owner: 'alice', enabled: true, hydrated: true });
    mockSecureStore.set(
      CONTACT_AUTO_ADD_STORAGE_KEY,
      JSON.stringify({ owner: 'alice', enabled: true, lastSyncAt: 1 }),
    );

    await runSignOutCleanup();

    expect(useContactAutoAddStore.getState().enabled).toBe(true);
    expect(mockSecureStore.has(CONTACT_AUTO_ADD_STORAGE_KEY)).toBe(true);
  });
});

describe('clearAll · hydrate 경합', () => {
  it('비우는 도중 끝난 hydrate 가 이전 계정 값을 되살리지 않는다', async () => {
    mockSecureStore.set(KEYS.pinned, JSON.stringify(['normal:carol']));
    // 읽기는 wipe 전에 끝났지만 결과 전달은 wipe 뒤에 오는 경우를 만든다.
    let release: () => void = () => undefined;
    jest.mocked(SecureStore.getItemAsync).mockImplementationOnce(async (key: string) => {
      const value = mockSecureStore.get(key) ?? null;
      return new Promise<string | null>((resolve) => {
        release = () => resolve(value);
      });
    });

    const hydrating = usePinnedConversationsStore.getState().hydrate();
    await usePinnedConversationsStore.getState().clearAll();
    release();
    await hydrating;

    expect(usePinnedConversationsStore.getState().pinned).toEqual({});
    expect(mockSecureStore.has(KEYS.pinned)).toBe(false);
  });
});
