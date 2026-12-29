/**
 * 토큰 갱신이 비밀 모듈 부트스트랩의 "로그인 완료" effect 를 다시 돌리지 않는다 (2026-10-27).
 *
 * 이 effect 들은 "로그인이 끝나 토큰이 생겼나" 를 보려고 토큰을 deps 로 잡았다. 갱신은 같은
 * 로그인에서 토큰 문자열만 바꾸므로, 문자열을 잡고 있으면 갱신할 때마다 모듈 공개키 등록 ·
 * author_online 방송이 다시 나갔다. 토큰이 없다가 생기는 전이(로그인)에는 그대로 돌아야 한다.
 */
const mockEnsureRegistered = jest.fn(async () => {});
jest.mock('@/features/module/option-b/module-identity-registration', () => ({
  ensureModuleIdentityRegistered: () => mockEnsureRegistered(),
}));

// 앱의 provider 는 실 BLE 클라이언트만 만든다(2026-11-12 목업 삭제). 이 파일은 하드웨어 없이 부트스트랩
// 흐름을 보므로 provider 자리에 테스트 대역(in-memory Mock 클라이언트)을 꽂는다.
jest.mock('@/features/module/option-b/secret-module-provider', () => {
  const { createMockSecretModuleClient } = jest.requireActual(
    '@/features/module/option-b/mock-secret-module-client',
  );
  const { useAuthStore: authStore } = jest.requireActual('@/store/auth-store');
  let cached: { disconnect(): void } | null = null;
  return {
    getSecretModuleClient: () => {
      cached ??= createMockSecretModuleClient({
        autoConnect: true,
        selfUserId: authStore.getState().username,
      });
      return cached;
    },
    __resetSecretModuleProvider: () => {
      cached = null;
    },
    resetSecretModuleClient: () => {
      cached?.disconnect();
      cached = null;
    },
  };
});

/* eslint-disable import/first -- jest.mock 팩토리가 위에 와야 mock 으로 로드된다 */
import { renderHook, waitFor } from '@testing-library/react-native';

import { InMemoryPrekeyStore, type PrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';
import { chatSocket } from '@/api/ws/socket-client';
import { kauthorRelayDispatcher } from '@/features/module/option-b/kauthor-relay-dispatcher';
import { __resetSecretModuleProvider } from '@/features/module/option-b/secret-module-provider';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import type { SecretVaultOpener } from '@/features/module/option-b/secret-vault-opener';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';
import { useSecretModuleBootstrap } from '@/features/module/option-b/use-secret-module-bootstrap';
import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';
/* eslint-enable import/first */

const fakeOpener: SecretVaultOpener = async () => ({
  sessionStore: {
    loadSession: jest.fn(),
    saveSession: jest.fn(),
    deleteSession: jest.fn(),
    loadSenderChain: jest.fn(),
    saveSenderChain: jest.fn(),
    deleteSenderChain: jest.fn(),
    clear: jest.fn(),
  } as unknown as SessionStore,
  prekeyStore: new InMemoryPrekeyStore() as PrekeyStore,
  async close(): Promise<void> {},
});

let authorOnline: jest.SpyInstance;

beforeEach(async () => {
  mockEnsureRegistered.mockClear();
  authorOnline = jest
    .spyOn(kauthorRelayDispatcher, 'sendAuthorOnline')
    .mockImplementation(() => {});
  __resetSecretModuleProvider();
  useAuthStore.setState({
    status: AUTH_STATUS.authenticated,
    username: 'alice',
    hydrated: true,
    token: 'tok-1',
    signingOut: false,
  });
  useSecretModuleStore.setState({
    client: null,
    phase: 'idle',
    error: null,
    errorKind: null,
    connectArmed: true,
  });
  await useSecretVaultStore.getState().close();
});

afterEach(() => {
  authorOnline.mockRestore();
  useAuthStore.setState({ status: AUTH_STATUS.unauthenticated, token: null, username: '' });
});

it('토큰 문자열만 바뀌면(갱신) 모듈 등록 · author_online 을 다시 보내지 않는다', async () => {
  const { rerender } = await renderHook(() =>
    useSecretModuleBootstrap({ vaultOpener: fakeOpener }),
  );
  await waitFor(() => {
    expect(useSecretModuleStore.getState().phase).toBe('ready');
  });
  await waitFor(() => {
    expect(authorOnline).toHaveBeenCalledTimes(1);
  });
  expect(mockEnsureRegistered).toHaveBeenCalledTimes(1);

  useAuthStore.setState({ token: 'tok-2' });
  await rerender({});
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(mockEnsureRegistered).toHaveBeenCalledTimes(1);
  expect(authorOnline).toHaveBeenCalledTimes(1);
});

it('토큰이 없다가 생기면(로그인) 예전처럼 다시 돈다', async () => {
  const { rerender } = await renderHook(() =>
    useSecretModuleBootstrap({ vaultOpener: fakeOpener }),
  );
  await waitFor(() => {
    expect(mockEnsureRegistered).toHaveBeenCalledTimes(1);
  });

  useAuthStore.setState({ token: null });
  await rerender({});
  useAuthStore.setState({ token: 'tok-3' });
  await rerender({});

  await waitFor(() => {
    expect(mockEnsureRegistered).toHaveBeenCalledTimes(2);
  });
});

it('뒤에서 쉬던 `/ws` 가 다시 붙으면 모듈이 붙어 있다고 다시 알린다', async () => {
  const opens = new Set<(e: never) => void>();
  const onType = jest.spyOn(chatSocket, 'onType').mockImplementation((type, fn) => {
    if (type === 'ws_open') opens.add(fn as never);
    return () => opens.delete(fn as never);
  });
  await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener }));
  await waitFor(() => expect(authorOnline).toHaveBeenCalledTimes(1));

  for (const fn of opens) fn({ type: 'ws_open' } as never);
  expect(authorOnline).toHaveBeenCalledTimes(2);
  onType.mockRestore();
});
