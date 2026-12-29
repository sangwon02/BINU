/**
 * 로그아웃은 대화 · 키를 남기고, 다른 계정이 로그인할 때(전체 삭제) 지운다 (2026-10-20).
 *
 * 예전에는 로그아웃할 때마다 대화 DB · Signal 키 · 모듈 페어링까지 전부 지워서, 같은
 * 계정으로 다시 로그인해도 대화가 사라졌다.
 */

const mockPurges = {
  normal: jest.fn(async () => undefined),
  group: jest.fn(async () => undefined),
  reactions: jest.fn(async () => undefined),
  secret1to1: jest.fn(async () => undefined),
  secretGroup: jest.fn(async () => undefined),
  legacySecret: jest.fn(async () => undefined),
};

const mockClearModuleUpload = jest.fn(async () => undefined);
const mockClearDeviceMarker = jest.fn(async () => undefined);
const mockClearIdentityCheck = jest.fn(async () => undefined);
jest.mock('@/features/crypto/identity-takeover-check', () => ({
  ...jest.requireActual('@/features/crypto/identity-takeover-check'),
  clearIdentityCheckMarker: () => mockClearIdentityCheck(),
}));
jest.mock('@/features/module/option-b/module-identity-registration', () => ({
  ...jest.requireActual('@/features/module/option-b/module-identity-registration'),
  clearUploadedModuleIdentityCache: () => mockClearModuleUpload(),
}));
jest.mock('@/features/module/device-register-one-shot', () => ({
  ...jest.requireActual('@/features/module/device-register-one-shot'),
  clearDeviceRegisteredMarker: () => mockClearDeviceMarker(),
}));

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

import { assistantService } from '@/features/assistant/assistant-service';
import { useAssistantSettingsStore } from '@/features/assistant/assistant-settings-store';
import {
  isConversationMuted,
  useNotificationMuteStore,
} from '@/features/notifications/notification-mute-store';
import { useSystemNoticeStore } from '@/features/chats/system-notice-store';
import { knownNickname, useUserAvatarStore } from '@/features/friends/user-avatar-store';
import { isBlockedUser, useBlockedUsersStore } from '@/features/friends/blocked-users-store';
import { useContactAutoAddStore } from '@/features/friends/contact-sync';
import { useUnreadStore } from '@/features/notifications/unread-store';
import { useCryptoStore } from '@/store/crypto-store';
import { runLocalDataWipe, runSignOutCleanup } from '@/store/sign-out-cleanup';
import { loadCharacterRecipe, saveCharacterRecipe } from '@/features/pixel-character/pixel-storage';
import { DEFAULT_RECIPE } from '@/features/pixel-character/pixel-recipe';

jest.setTimeout(30_000);

beforeEach(() => {
  for (const fn of Object.values(mockPurges)) fn.mockClear();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('로그아웃 (runSignOutCleanup)', () => {
  it('대화 DB 를 지우지 않고 Signal 키도 그대로 둔다', async () => {
    const reset = jest.spyOn(useCryptoStore.getState(), 'reset');
    useCryptoStore.setState({ identityRegistered: true });

    await runSignOutCleanup();

    for (const fn of Object.values(mockPurges)) expect(fn).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
  });

  it('다음 로그인에서 identity · prekey 를 서버에 다시 올리게 표시한다', async () => {
    // 그 사이 같은 계정이 다른 기기에서 로그인했다면 서버 identity 는 그 기기 것이다.
    useCryptoStore.setState({ identityRegistered: true });

    await runSignOutCleanup();

    expect(useCryptoStore.getState().identityRegistered).toBe(false);
  });

  it('다음 로그인에서 다른 설치본을 다시 확인하게 표시를 지운다', async () => {
    mockClearIdentityCheck.mockClear();

    await runSignOutCleanup();

    expect(mockClearIdentityCheck).toHaveBeenCalledTimes(1);
  });

  it('모듈 identity · 기기 등록은 다음 로그인에서 다시 올린다 — "올렸다" 표시만 지운다', async () => {
    // 그 사이 같은 계정이 다른 기기에서 로그인했다면 서버의 모듈 키는 그 기기 것이다.
    mockClearModuleUpload.mockClear();
    mockClearDeviceMarker.mockClear();

    await runSignOutCleanup();

    expect(mockClearModuleUpload).toHaveBeenCalledTimes(1);
    expect(mockClearDeviceMarker).toHaveBeenCalledTimes(1);
  });

  it('방별 설정(알림 끄기 등)은 남긴다', async () => {
    useNotificationMuteStore.getState().setMuted('carol', true);

    await runSignOutCleanup();

    expect(isConversationMuted('carol')).toBe(true);
  });

  // 친구 아닌 단톡 멤버까지 모아 둔 사진 · 닉네임 (2026-10-27) — 서버 응답 캐시와 같은 수명이다.
  it('앱 공용 프로필 저장소(사진 · 닉네임)는 비운다', async () => {
    useUserAvatarStore
      .getState()
      .remember([{ username: 'uold000000001', nickname: '옛멤버', profile_image_url: null }]);

    await runSignOutCleanup();

    expect(useUserAvatarStore.getState().known).toEqual({});
    expect(knownNickname('uold000000001')).toBeNull();
  });

  // 차단 목록 (2026-10-27) — RAM 사본은 비우고(다음 계정이 이전 계정 목록으로 메시지를 버리지
  // 않게), 계정별 저장분은 남긴다(같은 계정이 다시 로그인하면 서버 목록이 오기 전에도 거른다).
  it('차단 목록은 RAM 사본만 비우고, 같은 계정의 저장분은 남긴다', async () => {
    useBlockedUsersStore.getState().hydrate('ublk_signout');
    useBlockedUsersStore.getState().replaceAll([{ username: 'u_blocked' }]);

    await runSignOutCleanup();

    expect(isBlockedUser('u_blocked')).toBe(false);
    useBlockedUsersStore.getState().hydrate('ublk_signout');
    expect(isBlockedUser('u_blocked')).toBe(true);
    useBlockedUsersStore.getState().reset();
  });

  // 라임이 — 봉인 DB 의 기억이 남으니 설정도 남는다. 켰던 방 표시를 지우면 남은 기억이 메시지 삭제를 못 따라가고,
  // 끈 ‘휴대폰 캘린더에도 저장’ 이 켜짐으로 되살아났다.
  it('라임이 설정(켬 · 켰던 방 · 휴대폰 캘린더)은 DB 처럼 남긴다', async () => {
    const resetSession = jest.spyOn(assistantService, 'resetSession').mockResolvedValue(undefined);
    const wipeAll = jest.spyOn(assistantService, 'wipeAll').mockResolvedValue(undefined);
    useAssistantSettingsStore.setState({
      aiRooms: { 'normal:carol': true },
      aiRoomsSeen: { 'normal:carol': true, 'group:g_1': true },
      phoneCalendar: false,
      hydrated: true,
    });

    await runSignOutCleanup();

    expect(resetSession).toHaveBeenCalledTimes(1);
    expect(wipeAll).not.toHaveBeenCalled();
    expect(useAssistantSettingsStore.getState()).toMatchObject({
      aiRooms: { 'normal:carol': true },
      aiRoomsSeen: { 'normal:carol': true, 'group:g_1': true },
      phoneCalendar: false,
    });
  });
});

describe('다른 계정 로그인 · 계정 없음 (runLocalDataWipe)', () => {
  it('대화 DB 를 전부 지우고 Signal 키를 초기화한다', async () => {
    const reset = jest.spyOn(useCryptoStore.getState(), 'reset').mockResolvedValue(undefined);

    await runLocalDataWipe();

    for (const fn of Object.values(mockPurges)) expect(fn).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('픽셀 캐릭터 기록은 지우고, 로그아웃만 했을 때는 남긴다', async () => {
    jest.spyOn(useCryptoStore.getState(), 'reset').mockResolvedValue(undefined);
    saveCharacterRecipe('u_old', { ...DEFAULT_RECIPE });

    await runSignOutCleanup();
    expect(loadCharacterRecipe('u_old')).not.toBeNull();

    await runLocalDataWipe();
    expect(loadCharacterRecipe('u_old')).toBeNull();
  });

  it('안읽음 배지도 비운다 — 이전 계정의 숫자가 새 계정에 남지 않게', async () => {
    jest.spyOn(useCryptoStore.getState(), 'reset').mockResolvedValue(undefined);
    useUnreadStore.setState({ counts: { bob: 3 } });

    await runLocalDataWipe();

    expect(useUnreadStore.getState().counts).toEqual({});
  });

  it('메모리의 안내줄도 비운다 — 이전 계정의 방 · 사람 이름이 남지 않게', async () => {
    jest.spyOn(useCryptoStore.getState(), 'reset').mockResolvedValue(undefined);
    useSystemNoticeStore.setState({
      byRoom: { g_old: [{ text: '갤럭시님이 나갔습니다.', ts: 1, sortTs: 1, byUserId: 'gal' }] },
    });

    await runLocalDataWipe();

    expect(useSystemNoticeStore.getState().byRoom).toEqual({});
  });

  it('앱 공용 프로필 저장소도 비운다 — 이전 계정이 본 단톡 멤버 이름이 남지 않게', async () => {
    jest.spyOn(useCryptoStore.getState(), 'reset').mockResolvedValue(undefined);
    useUserAvatarStore
      .getState()
      .remember([{ username: 'uold000000001', nickname: '옛멤버', profile_image_url: null }]);

    await runLocalDataWipe();

    expect(useUserAvatarStore.getState().known).toEqual({});
  });

  it('차단 목록 저장분까지 지운다 — 이전 계정의 차단 목록이 이 기기에 남지 않게', async () => {
    jest.spyOn(useCryptoStore.getState(), 'reset').mockResolvedValue(undefined);
    useBlockedUsersStore.getState().hydrate('ublk_wipe');
    useBlockedUsersStore.getState().replaceAll([{ username: 'u_blocked' }]);

    await runLocalDataWipe();

    expect(isBlockedUser('u_blocked')).toBe(false);
    useBlockedUsersStore.getState().hydrate('ublk_wipe');
    expect(isBlockedUser('u_blocked')).toBe(false);
    useBlockedUsersStore.getState().reset();
  });

  it('연락처로 친구 자동 추가 동의도 지운다 (2026-10-31) — 다음 계정에게 묻지도 않고 보내지 않게', async () => {
    jest.spyOn(useCryptoStore.getState(), 'reset').mockResolvedValue(undefined);
    useContactAutoAddStore.setState({
      owner: 'uwipe',
      enabled: true,
      lastSyncAt: 5,
      hydrated: true,
    });

    await runLocalDataWipe();

    expect(useContactAutoAddStore.getState()).toMatchObject({
      owner: null,
      enabled: null,
      lastSyncAt: 0,
    });
  });

  it('로그아웃 정리가 도는 중이면 끝난 뒤에 돈다 — 같은 핸들을 동시에 건드리지 않는다', async () => {
    const order: string[] = [];
    jest.spyOn(useCryptoStore.getState(), 'reset').mockImplementation(async () => {
      order.push('wipe:crypto-reset');
    });
    mockPurges.normal.mockImplementationOnce(async () => {
      order.push('wipe:purge');
    });
    const signOut = runSignOutCleanup().then(() => order.push('signout:done'));
    const wipe = runLocalDataWipe();
    await Promise.all([signOut, wipe]);
    expect(order[0]).toBe('signout:done');
    expect(order).toContain('wipe:purge');
  });

  it('라임이 DB 와 설정을 함께 지운다', async () => {
    jest.spyOn(useCryptoStore.getState(), 'reset').mockResolvedValue(undefined);
    const wipeAll = jest.spyOn(assistantService, 'wipeAll').mockResolvedValue(undefined);
    useAssistantSettingsStore.setState({
      aiRooms: { 'normal:carol': true },
      aiRoomsSeen: { 'normal:carol': true },
      phoneCalendar: false,
      hydrated: true,
    });

    await runLocalDataWipe();

    expect(wipeAll).toHaveBeenCalledTimes(1);
    expect(useAssistantSettingsStore.getState()).toMatchObject({
      aiRooms: {},
      aiRoomsSeen: {},
      phoneCalendar: true,
    });
  });
});
