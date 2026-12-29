/**
 * useSecretModuleBootstrap · React hook · unit tests.
 */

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

import type { PrekeyStore } from '@/crypto/normal/prekeys';
import { InMemoryPrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';

import {
  __resetSecretModuleProvider,
  getSecretModuleClient,
} from '@/features/module/option-b/secret-module-provider';
import { useSecretModuleBootstrap } from '@/features/module/option-b/use-secret-module-bootstrap';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import type { SecretVaultOpener } from '@/features/module/option-b/secret-vault-opener';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';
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
  async close(): Promise<void> {
    // noop
  },
});

beforeEach(async () => {
  __resetSecretModuleProvider();
  // 부트스트랩은 auth hydrate 완료 + username 을 요구한다 — 그 전에 클라이언트를
  // 만들면 K_seal 이 `''` 스코프로 잡혀 나중에 vault 가 삭제된다
  // (secret-module-provider-username-scope.test.ts 의 주석 참고).
  useAuthStore.setState({ username: 'alice', hydrated: true });
  useSecretModuleStore.setState({
    client: null,
    phase: 'idle',
    error: null,
    errorKind: null,
    // 탭 화면 진입 5초 게이트는 이미 지난 상태로 시작한다 — 게이트 자체는 아래 테스트가 본다.
    connectArmed: true,
  });
  await useSecretVaultStore.getState().close();
});

describe('useSecretModuleBootstrap', () => {
  // 로그인은 끝났어도 탭 화면 진입 후 5초(useArmModuleConnect)가 지나기 전엔 붙지 않는다
  // (2026-10-04 · 10-05 머지에서 빠졌다가 10-16 복원).
  it('does not touch the module until connect is armed', async () => {
    useSecretModuleStore.setState({ connectArmed: false });
    const { rerender } = await renderHook(() =>
      useSecretModuleBootstrap({ vaultOpener: fakeOpener }),
    );
    expect(useSecretModuleStore.getState().client).toBeNull();
    expect(useSecretModuleStore.getState().phase).toBe('idle');

    useSecretModuleStore.setState({ connectArmed: true });
    await rerender({});
    await waitFor(() => {
      expect(useSecretModuleStore.getState().phase).toBe('ready');
    });
  });

  it('injects client · runs bootstrap · vault open · secret module phase → ready', async () => {
    await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener }));
    await waitFor(() => {
      expect(useSecretModuleStore.getState().phase).toBe('ready');
    });
    expect(useSecretModuleStore.getState().client).toBe(getSecretModuleClient());
    expect(useSecretModuleStore.getState().error).toBeNull();
    // Vault store · open · sessionStore + prekeyStore 게시.
    await waitFor(() => {
      expect(useSecretVaultStore.getState().phase).toBe('open');
    });
    expect(useSecretVaultStore.getState().sessionStore).not.toBeNull();
    expect(useSecretVaultStore.getState().prekeyStore).not.toBeNull();
  });

  it('does not re-bootstrap once phase is ready', async () => {
    await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener }));
    await waitFor(() => {
      expect(useSecretModuleStore.getState().phase).toBe('ready');
    });
    const spy = jest.spyOn(useSecretModuleStore.getState(), 'runBootstrap');
    await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener }));
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('idempotent · multiple concurrent mounts', async () => {
    await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener }));
    await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener }));
    await waitFor(() => {
      expect(useSecretModuleStore.getState().phase).toBe('ready');
    });
    await waitFor(() => {
      expect(useSecretVaultStore.getState().phase).toBe('open');
    });
  });

  it('vault open failure · secret module still ready · vault phase = error', async () => {
    const failingOpener: SecretVaultOpener = async () => {
      throw new Error('SQLCipher not available');
    };
    await renderHook(() => useSecretModuleBootstrap({ vaultOpener: failingOpener }));
    // Bootstrap 성공 (K_seal 등 · Mock) · vault open 실패.
    await waitFor(() => {
      expect(useSecretVaultStore.getState().phase).toBe('error');
    });
    expect(useSecretVaultStore.getState().error).toMatch(/SQLCipher/);
  });

  /**
   * 재시도 루프는 "모듈을 아직 못 찾았다" 를 위한 것이다. `not_bound` 은 성질이 다르다 —
   * 모듈이 아직 아무에게도 등록되지 않은 상태라 몇 번을 다시 붙어도 펌웨어가 같은 0x07 을
   * 돌려준다. 걸러내지 않으면 1.5초마다 연결→거절을 영원히 반복하면서 사용자에겐 아무것도
   * 안 알린다 (2026-09-08 실기기: `getKSeal FAILED status=NOT_BOUND` 무한 반복).
   */
  it('not_bound 는 자동 재시도하지 않는다 (등록 전엔 절대 안 풀린다)', async () => {
    await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener }));
    await waitFor(() => {
      expect(useSecretModuleStore.getState().client).not.toBeNull();
    });

    useSecretModuleStore.setState({
      phase: 'error',
      error: 'SecretModuleRequestError(not_bound)',
      errorKind: 'not_bound',
    });

    // 재시도 간격(1.5초)을 넉넉히 넘겨도 error 에 머물러야 한다.
    await new Promise((resolve) => setTimeout(resolve, 2500));

    expect(useSecretModuleStore.getState().phase).toBe('error');
    expect(useSecretModuleStore.getState().errorKind).toBe('not_bound');
  });

  it('사유를 모르는 실패는 기존대로 재시도한다 (스캔 실패는 기다리면 풀린다)', async () => {
    await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener }));
    await waitFor(() => {
      expect(useSecretModuleStore.getState().client).not.toBeNull();
    });

    useSecretModuleStore.setState({ phase: 'error', error: 'scan timeout', errorKind: null });

    // clearError() 로 idle 로 되돌아가야 한다 — 이쪽 루프를 죽이면 안 된다.
    await waitFor(
      () => {
        expect(useSecretModuleStore.getState().phase).not.toBe('error');
      },
      { timeout: 5000 },
    );
  });

  /**
   * 등록에 **성공한 뒤에도** 막혀 있으면 안 된다.
   *
   * 2026-09-08 실기기 회귀: `ENROLL_OWNER · 등록 성공` 바로 다음 줄이 `자동 재시도
   * 중단` 이었다. not_bound 가드가 과거 판단을 붙들고 재부트스트랩을 막아, 등록이
   * 끝났는데도 K_seal 을 못 받아 앱이 계속 "연결 안 됨" 이었다. 등록 흐름이 끝나면
   * 그 판단을 무효로 보고 한 번 다시 물어봐야 한다.
   */
  it('등록 흐름이 끝나면 not_bound 를 재평가한다 (등록 성공 후 복구)', async () => {
    await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener }));
    await waitFor(() => {
      expect(useSecretModuleStore.getState().client).not.toBeNull();
    });

    // 미바인딩으로 막힌 상태에서 등록 화면이 열린다.
    useSecretModuleStore.setState({
      phase: 'error',
      error: 'not bound',
      errorKind: 'not_bound',
      enrollmentFlowActive: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // 등록 흐름 중에는 그대로 머문다.
    expect(useSecretModuleStore.getState().phase).toBe('error');

    // 등록이 끝났다 → 판단을 다시 해야 한다.
    useSecretModuleStore.setState({ enrollmentFlowActive: false });

    await waitFor(() => {
      expect(useSecretModuleStore.getState().errorKind).not.toBe('not_bound');
    });
  });

  /**
   * 초기화 → 재등록 성공 뒤에도 vault 가 다시 열려야 한다.
   *
   * 2026-09-09 코드리뷰가 잡은 회귀: 재평가를 `not_bound` 일 때만 하도록 좁혀 뒀는데,
   * **성공하면 errorKind 가 null** 이라 그 가드에 안 걸린다. 그러면 `bootRanRef` 가
   * true 로 굳어 부트스트랩 effect 가 즉시 return 하고, `runModuleResetLocalCleanup` 이
   * 닫아 둔 vault 를 아무도 다시 열지 않는다 — 앱을 껐다 켤 때까지 비밀채팅이 죽는다.
   */
  it('등록 흐름이 성공으로 끝나도 vault 를 다시 연다', async () => {
    await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener }));
    await waitFor(() => {
      expect(useSecretModuleStore.getState().phase).toBe('ready');
    });

    // 초기화가 한 일: vault 를 닫고 등록 흐름을 연다.
    await useSecretVaultStore.getState().close();
    useSecretModuleStore.setState({ enrollmentFlowActive: true });
    // 두 setState 를 붙여 쓰면 한 렌더로 합쳐져 true→false 전이가 사라진다.
    // 실제 등록은 수 초가 걸리므로, 중간 상태를 실제로 커밋시켜 그 흐름을 재현한다.
    await waitFor(() => {
      expect(useSecretModuleStore.getState().enrollmentFlowActive).toBe(true);
    });

    // 재등록 성공 — 오류가 없으므로 errorKind 는 null 이고 세션은 끊겨 idle 이다.
    useSecretModuleStore.setState({
      phase: 'idle',
      error: null,
      errorKind: null,
      enrollmentFlowActive: false,
    });

    await waitFor(() => {
      expect(useSecretVaultStore.getState().phase).toBe('open');
    });
  });
});
