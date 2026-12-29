/**
 * 모듈 초기화 뒤 비밀채팅 DB 를 다시 연다 (2026-09-14).
 *
 * 초기화 정리는 옛 K_seal 로 봉인된 DB 파일을 지우면서 스토어의 DAO 참조를 null 로
 * 떨군다. 그런데 그걸 다시 묶는 곳은 `_layout.tsx` 의 effect 하나뿐이고, 그 effect 는
 * **아이디가 바뀔 때만** 돈다. 모듈 초기화는 아이디를 바꾸지 않으므로 영영 안 돌았다.
 *
 * 증상: 재등록을 마치고 모듈이 정상으로 붙어도 메시지를 보낼 때마다 **"전송 실패"**.
 * 앱을 껐다 켜야만 풀렸다. 로그아웃 경로는 아이디가 ''로 바뀌어 자연히 다시 묶이므로
 * 이 경로만 남아 있었다.
 */

const mockBindSignal = jest.fn(async (_opts: unknown) => {});
const mockBindGroup = jest.fn(async (_opts: unknown) => {});
let mockUsername = 'alice';

jest.mock('@/features/chats/secret-group-message-store-instance', () => ({
  purgeSecretGroupPersistence: async () => {},
  bindSecretGroupMessageDao: (opts: unknown) => mockBindGroup(opts),
}));
jest.mock('@/features/chats/secret-signal-message-store-instance', () => ({
  purgeSecretSignalPersistence: async () => {},
  bindSecretSignalMessageDao: (opts: unknown) => mockBindSignal(opts),
}));
jest.mock('@/features/chats/secret-message-db', () => ({ deleteSecretDatabase: async () => {} }));
jest.mock('@/features/chats/unknown-sender-pending-store', () => ({
  clearUnknownSenderPending: () => {},
}));
jest.mock('@/store/auth-store', () => ({
  useAuthStore: { getState: () => ({ username: mockUsername }) },
}));
jest.mock('@/features/module/option-b/ct-double-pending-store', () => ({
  getCtDoublePendingStore: () => ({ clear: () => {} }),
}));
jest.mock('@/features/module/option-b/group-kauthor-session-store', () => ({
  useGroupKAuthorSessionStore: { getState: () => ({ flushAll: () => {} }) },
}));
jest.mock('@/features/module/option-b/k-author-session-store', () => ({
  useKAuthorSessionStore: { getState: () => ({ flushAll: () => {} }) },
}));
jest.mock('@/features/module/option-b/module-fingerprint-store', () => ({
  clearStoredFingerprint: async () => {},
}));
jest.mock('@/features/module/option-b/module-identity-pub-store', () => ({
  clearStoredTrustedIdentityPub: async () => {},
}));
jest.mock('@/features/module/option-b/reset-code-store', () => ({
  clearStoredResetCode: async () => {},
}));
jest.mock('@/features/module/option-b/secret-vault-store', () => ({
  useSecretVaultStore: { getState: () => ({ close: async () => {} }) },
}));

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

import { hasUploadedModuleIdentity } from '@/features/module/option-b/module-identity-registration';
import { runModuleResetLocalCleanup } from '@/features/module/option-b/module-reset';

beforeEach(() => {
  mockBindSignal.mockClear();
  mockBindGroup.mockClear();
  mockUsername = 'alice';
});

describe('모듈 초기화 · 폰 쪽 정리', () => {
  it('정리 후 비밀채팅 1:1 · 그룹 DAO 를 다시 묶는다', async () => {
    await runModuleResetLocalCleanup();

    expect(mockBindSignal).toHaveBeenCalledWith({ selfUserId: 'alice' });
    expect(mockBindGroup).toHaveBeenCalledWith({ selfUserId: 'alice' });
  });

  it('로그인 전이면 묶지 않는다 — 그때는 로그인 시점 effect 가 제대로 묶는다', async () => {
    mockUsername = '';

    await runModuleResetLocalCleanup();

    expect(mockBindSignal).not.toHaveBeenCalled();
    expect(mockBindGroup).not.toHaveBeenCalled();
  });

  it('재바인딩이 실패해도 정리 자체는 끝까지 간다', async () => {
    mockBindSignal.mockRejectedValueOnce(new Error('sqlcipher unavailable'));

    await expect(runModuleResetLocalCleanup()).resolves.toBeUndefined();

    // 1:1 이 실패해도 그룹은 시도한다 — best-effort 규율.
    expect(mockBindGroup).toHaveBeenCalled();
  });
  it('모듈 신원을 올린 기록도 지운다 — 다시 등록하기 전까지 일반 채팅 보호가 꺼진다 (2026-11-03)', async () => {
    mockSecure.set('binu.module.identity_pub.uploaded.v1', 'ab'.repeat(32));
    expect(await hasUploadedModuleIdentity()).toBe(true);
    await runModuleResetLocalCleanup();
    expect(await hasUploadedModuleIdentity()).toBe(false);
  });
});
