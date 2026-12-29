/**
 * useSecretConversation · React hook · unit tests · noop 계약 검증 중심.
 *
 * Full Signal pipeline 검증은 · use-normal-conversation.test.ts 가 · 이미 담당.
 * 여기선 · vault store · 준비 여부에 · 따른 · noop vs delegate 만 검증.
 */

import { renderHook } from '@testing-library/react-native';

import { InMemoryPrekeyStore } from '@/crypto/normal/prekeys';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

import { secretDirectRoomId } from '@/features/chats/secret-direct-room-id';
import { useSecretConversation } from '@/features/module/option-b/use-secret-conversation';
import type { SecretVaultOpener } from '@/features/module/option-b/secret-vault-opener';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';
import { deriveAllVaultKeys } from '@/features/module/option-b/k-seal-vault';

const K_SEAL = new Uint8Array(32).fill(0x9a);

const fakeOpener: SecretVaultOpener = async () => ({
  sessionStore: {
    loadSession: jest.fn(async () => null),
    saveSession: jest.fn(),
    deleteSession: jest.fn(),
    loadSenderChain: jest.fn(async () => null),
    saveSenderChain: jest.fn(),
    deleteSenderChain: jest.fn(),
    clear: jest.fn(),
  } as unknown as SessionStore,
  prekeyStore: new InMemoryPrekeyStore() as PrekeyStore,
  async close(): Promise<void> {
    // noop
  },
});

beforeEach(async () => {
  await useSecretVaultStore.getState().close();
  useAuthStore.setState({ username: '' } as never);
  useCryptoStore.setState({
    identityProvider: null,
    identityPub: null,
    sessionStore: null,
    prekeyStore: null,
    identityRegistered: false,
    ready: false,
  } as never);
});

describe('useSecretConversation · noop when vault closed', () => {
  it('returns empty messages and noop sendMessage', async () => {
    // 방장별 방 분리 (6단계) · 시그니처 · (roomId, peerUserId).
    const { result } = await renderHook(() =>
      useSecretConversation(secretDirectRoomId('alice', 'bob'), 'bob'),
    );
    expect(result.current.messages).toEqual([]);
    // sendMessage 계약이 Promise<string>(messageId) 로 바뀌었다 — 3초펑 타이머가
    // 반환된 id 로 disappear 시그널을 쏘기 때문. 미준비 fallback 은 빈 id.
    await expect(result.current.sendMessage('hi')).resolves.toBe('');
  });

  // 이 fallback 은 throw 하지 않아 호출부가 성공과 구분할 수 없다. 실기기에서
  // "비밀채팅 2개 보냈는데 양쪽 다 1개만 뜬다" 를 추적할 때, 조용히 버려진 전송이
  // 로그에 아무 흔적도 남기지 않아 원인을 짚을 수 없었다. 어떤 전제가 깨졌는지까지
  // 남기는 것이 이 fallback 의 계약이다.
  it('warns with the unmet preconditions so a dropped send is traceable', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // 방장별 방 분리 (6단계) · 시그니처 · (roomId, peerUserId).
      const { result } = await renderHook(() =>
        useSecretConversation(secretDirectRoomId('alice', 'bob'), 'bob'),
      );
      await result.current.sendMessage('hi');

      expect(warn).toHaveBeenCalled();
      const line = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(line).toContain('sendMessage NOOP');
      expect(line).toContain('peer=bob');
      // vault 가 닫혀 있고 auth/crypto 도 비어 있는 상태 — 사유가 열거돼야 한다.
      expect(line).toContain('currentUserId');
      expect(line).toContain('sessionStore');
      expect(line).toMatch(/vaultPhase=/);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('useSecretConversation · delegates when ready', () => {
  it('returns real hook result when auth · crypto · vault all ready', async () => {
    useAuthStore.setState({ username: 'alice' } as never);
    useCryptoStore.setState({
      identityProvider: {} as unknown as IdentityKeyProvider,
      identityPub: new Uint8Array(32).fill(0x01),
      ready: true,
      identityRegistered: true,
    } as never);
    await useSecretVaultStore.getState().open(deriveAllVaultKeys(K_SEAL), fakeOpener);

    // 방장별 방 분리 (6단계) · 시그니처 · (roomId, peerUserId).
    const { result } = await renderHook(() =>
      useSecretConversation(secretDirectRoomId('alice', 'bob'), 'bob'),
    );
    // Real 훅 · 반환 shape 유지 (messages array + 4 methods).
    expect(Array.isArray(result.current.messages)).toBe(true);
    expect(typeof result.current.sendMessage).toBe('function');
    expect(typeof result.current.sendMediaMessage).toBe('function');
    expect(typeof result.current.retryMessage).toBe('function');
    expect(typeof result.current.markRead).toBe('function');
  });
});
