/**
 * 평소 연결에서 "주인 아님" 답을 받으면 링크를 놓고, 다시 붙으러 가지 않는다.
 *
 * 실기기(2026-11-14, iOS): "최초 등록 후 떼었다 붙이면 안 붙음 · 쓰다가 갑자기 안 붙음" 이
 * 모듈마다, 시도마다 다르게 났다. 원인은 그 모듈을 **예전에 등록했던 다른 폰**이었다.
 *
 *   - 모듈 신원 키는 초기화해도 바뀌지 않아, 그 폰의 신뢰 앵커가 그대로 맞는다.
 *   - 그 폰의 iOS 대기 연결은 시간 제한이 없어, 모듈이 재부팅해 광고하는 순간 먼저 잡는다.
 *   - 모듈은 남(S5) 또는 미등록(S3)이라고 답하는데, 앱은 연결을 **유지**한 채 K_seal 을
 *     거절당하며 재시도했다. 모듈은 연결을 하나만 받고 연결 중에는 광고하지 않으므로
 *     진짜 주인 폰은 영영 못 붙었다.
 *
 * 이 테스트는 실제 `useSecretModuleBootstrap` · store · `RealSecretModuleClient`(iOS 경로)를
 * 암호까지 실제로 도는 가짜 모듈(support/fake-ios-module.ts) 위에서 돌린다.
 */
jest.mock('react-native-ble-plx', () =>
  jest
    .requireActual<typeof import('./support/fake-ios-module')>('./support/fake-ios-module')
    .bleMockFactory(),
);
jest.mock('@/features/module/ble/ble-permissions', () => ({
  ensureBlePermissions: jest.fn(async () => true),
}));
const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY',
}));
let mockClient: unknown = null;
jest.mock('@/features/module/option-b/secret-module-provider', () => ({
  getSecretModuleClient: () => {
    if (mockClient === null) {
      const { RealSecretModuleClient } = jest.requireActual(
        '@/features/module/option-b/real-secret-module-client',
      );
      mockClient = new RealSecretModuleClient('alice');
    }
    return mockClient;
  },
  __resetSecretModuleProvider: () => {
    mockClient = null;
  },
  resetSecretModuleClient: () => {
    mockClient = null;
  },
}));
const mockServerPub: { value: Uint8Array | null } = { value: null };
jest.mock('@/features/module/option-b/module-identity-api', () => ({
  ...jest.requireActual('@/features/module/option-b/module-identity-api'),
  fetchOwnModuleIdentityPub: jest.fn(async () => mockServerPub.value),
  registerModuleIdentityPub: jest.fn(async (pub: Uint8Array) => {
    mockServerPub.value = pub;
  }),
}));
jest.mock('@/features/module/option-b/kauthor-relay-dispatcher', () => ({
  kauthorRelayDispatcher: {
    sendAuthorOnline: () => undefined,
    sendAuthorOffline: () => undefined,
    sendAuthorAlive: () => undefined,
  },
}));
jest.mock('@/api/ws/kauthor-relay-socket', () => ({
  kauthorRelaySocket: { onOpen: () => () => undefined },
}));
jest.mock('@/api/client', () => ({
  ...jest.requireActual('@/api/client'),
  apiClient: { request: jest.fn(async () => ({ stored: 0 })) },
}));

/* eslint-disable import/first */
import { sha256 } from '@noble/hashes/sha2.js';
import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus, Platform } from 'react-native';

import type { PrekeyStore } from '@/crypto/normal/prekeys';
import { InMemoryPrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';
import { serialTextToBytes } from '@/features/module/option-b/module-serial';
import type { RealSecretModuleClient } from '@/features/module/option-b/real-secret-module-client';
import { getSecretModuleClient } from '@/features/module/option-b/secret-module-provider';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import type { SecretVaultOpener } from '@/features/module/option-b/secret-vault-opener';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';
import { useSecretModuleBootstrap } from '@/features/module/option-b/use-secret-module-bootstrap';
import { useAuthStore } from '@/store/auth-store';

import { FakeModule, radio } from './support/fake-ios-module';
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

const SERIAL_TEXT = 'JXDCGI';
const originalOs = Platform.OS;

interface ClientInternals {
  status(): string;
}

async function run(ms: number): Promise<void> {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

/** 100ms 씩 진행하며 cond 가 참이 될 때까지 기다린다. 걸린 시간(ms) 또는 -1. */
async function until(cond: () => boolean, maxMs: number): Promise<number> {
  for (let t = 0; t <= maxMs; t += 100) {
    if (cond()) return t;
    await run(100);
  }
  return -1;
}

function hex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** 이 폰이 예전에 그 모듈을 등록했던 흔적 — 앵커와 기억해 둔 iOS 주변기기 id. */
function seedStaleAnchors(mod: FakeModule): void {
  mockStore.set('binu.module.fingerprint.v1', hex(mod.fingerprint));
  mockStore.set('binu.module.identity_pub.trusted.v1', hex(mod.identityPub));
  mockStore.set('binu.module.known_device.v1', `${hex(mod.fingerprint)}|${mod.id}`);
}

/** 이 폰이 모듈에 인증을 시도한 횟수 (AUTH_INIT 0x10). */
function authAttempts(mod: FakeModule): number {
  return mod.handled.filter((op) => op === '0x10').length;
}

beforeAll(() => {
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
});
afterAll(() => {
  Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true });
});

beforeEach(async () => {
  jest.useFakeTimers();
  mockStore.clear();
  radio.reset();
  mockClient = null;
  mockServerPub.value = null;
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  useAuthStore.setState({ username: 'alice', hydrated: true, token: 'tkn', signingOut: false });
  useSecretModuleStore.setState({
    client: null,
    phase: 'idle',
    error: null,
    errorKind: null,
    searchFailures: 0,
    enrollmentFlowActive: false,
    connectArmed: true,
    moduleExpected: null,
  });
  await useSecretVaultStore.getState().close();
});

const hooks: { unmount(): unknown }[] = [];
afterEach(async () => {
  for (const h of hooks.splice(0)) {
    try {
      await h.unmount();
    } catch {
      // 이미 언마운트됨
    }
  }
  jest.clearAllTimers();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('예전에 이 모듈을 등록했던 폰 (앵커가 그대로 맞음)', () => {
  it.each([
    ['다른 폰에 다시 등록된 모듈 (stranger)', 'stranger', 'not_owner'],
    ['다른 곳에서 초기화된 모듈 (unbound)', 'unbound', 'not_bound'],
  ])(
    '%s — 재부팅한 모듈을 먼저 잡아도 곧바로 놓고, 다시 잡으러 가지 않는다',
    async (_label, peer, kind) => {
      const mod = new FakeModule('IOS-UUID-A', serialTextToBytes(SERIAL_TEXT), -40, 'A');
      mod.binding =
        peer === 'stranger'
          ? { devicePub: new Uint8Array(32).fill(7), accountHash: new Uint8Array(32) }
          : null;
      seedStaleAnchors(mod);
      mod.detach();
      await run(1_000);
      hooks.push(await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener })));
      await run(1_000);

      // 모듈을 다시 붙였다 → 부팅해 광고 → 이 폰의 iOS 대기 연결이 먼저 잡는다.
      mod.attach();
      const t = await until(() => useSecretModuleStore.getState().errorKind === kind, 15_000);
      expect(t).toBeGreaterThanOrEqual(0);
      expect(authAttempts(mod)).toBe(1);

      const client = getSecretModuleClient() as unknown as ClientInternals;
      expect(client.status()).not.toBe('ready');
      // 링크를 놓았다 → 모듈이 다시 광고한다 = 진짜 주인 폰이 잡을 수 있다.
      expect(mod.link).toBeNull();
      expect(mod.advertising()).toBe(true);

      // 3분 동안 다시 붙으러 가지 않는다 (예전에는 1.5~20초 백오프로 계속 가로챘다).
      await run(180_000);
      expect(authAttempts(mod)).toBe(1);
      expect(mod.link).toBeNull();
      expect(mod.advertising()).toBe(true);
      expect(useSecretModuleStore.getState().errorKind).toBe(kind);
    },
  );
});

describe('앵커 없는 폰 · 이 계정의 모듈이 다른 폰에 등록됨', () => {
  // 안드로이드 재설치 · 새 폰 · 모듈을 넘겼는데 서버의 이 계정 기록이 남은 경우 (2026-11-15).
  // 예전에는 "TOFU 고정 회피 · 재스캔" 으로 같은 모듈을 ~10초마다 다시 잡았다.
  function strangerModule(): FakeModule {
    const mod = new FakeModule('IOS-UUID-A', serialTextToBytes(SERIAL_TEXT), -40, 'A');
    mod.binding = { devicePub: new Uint8Array(32).fill(7), accountHash: new Uint8Array(32) };
    return mod;
  }

  async function startBootstrap(mod: FakeModule): Promise<void> {
    mod.detach();
    await run(1_000);
    hooks.push(await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener })));
    await run(1_000);
    mod.attach();
  }

  it('앵커가 없고 서버 공개키가 맞는 모듈이 stranger 면 한 번만 붙고 not_owner 로 멈춘다', async () => {
    const mod = strangerModule();
    mockServerPub.value = mod.identityPub;
    let onAppState: ((next: AppStateStatus) => void) | null = null;
    // react-native jest 설정의 AppState.addEventListener 는 이미 jest.fn 이다 — 원본을 부르지
    // 않고 핸들러만 붙잡는다.
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type, handler) => {
      if (type === 'change') onAppState = handler as (next: AppStateStatus) => void;
      return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
    });
    await startBootstrap(mod);

    const t = await until(() => useSecretModuleStore.getState().errorKind === 'not_owner', 15_000);
    expect(t).toBeGreaterThanOrEqual(0);
    expect(authAttempts(mod)).toBe(1);
    expect(mod.handled.filter((op) => op === '0x11')).toHaveLength(1);
    expect(mod.link).toBeNull();
    expect(mod.advertising()).toBe(true);
    expect(mockStore.has('binu.module.identity_pub.trusted.v1')).toBe(false);
    expect(mockStore.has('binu.module.fingerprint.v1')).toBe(false);
    expect(
      (getSecretModuleClient() as unknown as RealSecretModuleClient).unauthorizedModuleSeen(),
    ).toBe(true);

    await run(180_000);
    expect(authAttempts(mod)).toBe(1);
    expect(useSecretModuleStore.getState().errorKind).toBe('not_owner');

    // 앱을 앞으로 가져와도 다시 붙으러 가지 않는다.
    expect(onAppState).not.toBeNull();
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        onAppState?.('background');
        onAppState?.('active');
      });
      await run(5_000);
    }
    expect(authAttempts(mod)).toBe(1);
  });

  it('앵커가 하나만 남은 폰(identity_pub)도 stranger 면 not_owner 로 멈추고 지문 앵커를 박지 않는다', async () => {
    const mod = strangerModule();
    mockStore.set('binu.module.identity_pub.trusted.v1', hex(mod.identityPub));
    await startBootstrap(mod);

    const t = await until(() => useSecretModuleStore.getState().errorKind === 'not_owner', 15_000);
    expect(t).toBeGreaterThanOrEqual(0);
    await run(180_000);
    expect(authAttempts(mod)).toBe(1);
    expect(useSecretModuleStore.getState().errorKind).toBe('not_owner');
    expect(mockStore.has('binu.module.fingerprint.v1')).toBe(false);
  });

  it('정말 다른 모듈(서버 공개키와 다름)은 예전처럼 검증 전에 건너뛴다 (tofu_mismatch)', async () => {
    const mod = strangerModule();
    mockServerPub.value = new Uint8Array(32).fill(0x22);
    // 재시도마다 bootstrapping 이 errorKind 를 지우므로, 한 시점이 아니라 지나간 값을 모두 본다.
    const kinds = new Set<string>();
    const unsub = useSecretModuleStore.subscribe((s) => {
      if (s.errorKind !== null) kinds.add(s.errorKind);
    });
    await startBootstrap(mod);

    // 한 번의 connect() 는 스캔 시간을 다 쓴 뒤 tofu_mismatch 로 끝난다 (~40초).
    await run(120_000);
    unsub();
    expect(mod.handled).not.toContain('0x11');
    expect(kinds.has('tofu_mismatch')).toBe(true);
    expect(kinds.has('not_owner')).toBe(false);
  });
});

describe('주인 폰은 그대로', () => {
  it('최초 등록 직후 떼었다 붙이면 다시 연결된다', async () => {
    const mod = new FakeModule('IOS-UUID-A', serialTextToBytes(SERIAL_TEXT), -40, 'A');
    hooks.push(await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener })));
    await run(500);
    const client = getSecretModuleClient() as unknown as RealSecretModuleClient;

    // device-registration-screen.tsx 가 미등록 모듈에 하는 일 (최초 등록).
    useSecretModuleStore.getState().setEnrollmentFlowActive(true);
    await run(50);
    const judged = client.connectForEnrollment(SERIAL_TEXT);
    await run(8_000);
    await expect(judged).resolves.toBe(1); // PEER_STATE.unbound
    const enroll = client.enrollOwner(sha256(new TextEncoder().encode('alice')), 'abc123');
    await run(1_000);
    await enroll;
    useSecretModuleStore.getState().markDisconnected();
    useSecretModuleStore.getState().setEnrollmentFlowActive(false);
    expect(
      await until(() => useSecretModuleStore.getState().phase === 'ready', 10_000),
    ).toBeGreaterThanOrEqual(0);

    mod.detach();
    await run(10_000);
    mod.attach();
    const back = await until(
      () => useSecretModuleStore.getState().phase === 'ready' && mod.link !== null,
      15_000,
    );
    expect(back).toBeGreaterThanOrEqual(0);
    expect((client as unknown as ClientInternals).status()).toBe('ready');
  });
});
