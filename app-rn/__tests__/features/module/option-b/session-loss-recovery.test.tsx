/**
 * 세션을 잃으면(봉인 요청 timeout · 응답 tag 실패) 링크를 놓고 다시 연결한다 (2026-11-15).
 *
 * 예전에는 세션만 버리고 링크와 `status_ = ready` 를 남겼다. 그러면 봉인 요청은 전부
 * not_connected 로 로컬에서 죽고, `connect()` 는 ready 라 곧바로 돌아오고, 평문 핑은 계속 와서
 * 15초 워치독도 안 터졌다. 모듈은 연결이 하나뿐이라 광고도 안 하고, 주인(S4) 연결은 펌웨어
 * link guard 도 끊지 않는다 — 화면은 "연결됨" 인데 비밀 채팅이 자석을 뗐다 붙일 때까지 죽어
 * 있었다("좀비 세션").
 *
 * 실제 `useSecretModuleBootstrap` · store · `RealSecretModuleClient`(iOS 경로)를 암호까지 실제로
 * 도는 가짜 모듈(support/fake-ios-module.ts) 위에서 돌린다.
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
import { Platform } from 'react-native';

import type { PrekeyStore } from '@/crypto/normal/prekeys';
import { InMemoryPrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';
import { __resetFaultLogPauseForTest } from '@/features/module/option-b/module-fault-log';
import { serialTextToBytes } from '@/features/module/option-b/module-serial';
import type { RealSecretModuleClient } from '@/features/module/option-b/real-secret-module-client';
import { getSecretModuleClient } from '@/features/module/option-b/secret-module-provider';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import type { SecretVaultOpener } from '@/features/module/option-b/secret-vault-opener';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';
import type { LivenessEvent } from '@/features/module/option-b/types';
import { SecretModuleRequestError } from '@/features/module/option-b/types';
import { useSecretModuleBootstrap } from '@/features/module/option-b/use-secret-module-bootstrap';
import { useAuthStore } from '@/store/auth-store';

import { FakeModule, radio } from './support/fake-ios-module';
/* eslint-enable import/first */

// 실제 X25519/Ed25519/AES-GCM 을 돈다 — 부하가 걸린 병렬 실행에서 기본 5초를 넘길 수 있다.
jest.setTimeout(30_000);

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

function client(): RealSecretModuleClient {
  return getSecretModuleClient() as unknown as RealSecretModuleClient;
}

/** 이 폰이 모듈에 인증을 시도한 횟수 (AUTH_INIT 0x10). */
function authAttempts(mod: FakeModule): number {
  return mod.handled.filter((op) => op === '0x10').length;
}

/** 결과를 곧바로 붙잡는다 — 성공이면 'ok', 실패면 오류 종류. act() 를 열지 않는다. */
function outcome(p: Promise<unknown>): Promise<string> {
  return p.then(
    () => 'ok',
    (e: unknown) => (e instanceof SecretModuleRequestError ? e.kind : String(e)),
  );
}

/** 요청을 보내고 ms 만큼 진행한 뒤 결과를 본다. ⚠️ 반드시 await 한다 — 안에서 act() 를 연다. */
async function settle(p: Promise<unknown>, ms: number): Promise<string> {
  const out = outcome(p);
  await run(ms);
  return out;
}

const liveness: LivenessEvent[] = [];
function sessionLostCount(): number {
  return liveness.filter((e) => e.kind === 'disconnected' && e.reason === 'session_lost').length;
}

function fullyReady(mod: FakeModule): boolean {
  return (
    useSecretModuleStore.getState().phase === 'ready' &&
    mod.link !== null &&
    client().status() === 'ready'
  );
}

/** 최초 등록(device-registration-screen.tsx 가 하는 일)을 마치고 부트스트랩이 ready 가 된다. */
async function registerOwner(mod: FakeModule): Promise<void> {
  hooks.push(await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener })));
  await run(500);
  const c = client();
  c.onLivenessEvent((e) => liveness.push(e));
  useSecretModuleStore.getState().setEnrollmentFlowActive(true);
  await run(50);
  const judged = outcome(c.connectForEnrollment(SERIAL_TEXT));
  await run(8_000);
  expect(await judged).toBe('ok'); // PEER_STATE.unbound
  const enroll = outcome(c.enrollOwner(sha256(new TextEncoder().encode('alice')), 'abc123'));
  await run(1_000);
  expect(await enroll).toBe('ok');
  useSecretModuleStore.getState().markDisconnected();
  useSecretModuleStore.getState().setEnrollmentFlowActive(false);
  expect(await until(() => fullyReady(mod), 10_000)).toBeGreaterThanOrEqual(0);
  // 첫 ready 뒤의 0x33 · 0x74 가 끝날 때까지.
  await run(3_000);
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
  liveness.length = 0;
  __resetFaultLogPauseForTest();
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
  // 앞 테스트의 클라이언트가 링크 · 대기 연결을 쥔 채 남으면 다음 테스트의 가짜 무선에 섞인다.
  // 훅을 먼저 내린 뒤 끊는다 — 훅이 살아 있으면 끊김을 보고 재부트스트랩을 건다.
  try {
    (mockClient as RealSecretModuleClient | null)?.disconnect();
  } catch {
    // 이미 끊김
  }
  jest.clearAllTimers();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('주인 세션을 잃으면 링크를 놓고 다시 연결한다', () => {
  it('봉인 응답 하나가 사라져 timeout 나면 — 호출자는 timeout, 곧 다시 연결되고 다음 요청이 모듈에 닿는다', async () => {
    const mod = new FakeModule('IOS-UUID-A', serialTextToBytes(SERIAL_TEXT), -40, 'A');
    await registerOwner(mod);
    const auth0 = authAttempts(mod);

    mod.dropResponseOps.add(0x72);
    expect(await settle(client().getOwnerInfo(), 4_000)).toBe('timeout');
    expect(sessionLostCount()).toBe(1);

    expect(await until(() => fullyReady(mod), 15_000)).toBeGreaterThanOrEqual(0);
    expect(authAttempts(mod) - auth0).toBe(1);
    const writes0 = mod.sealedWritesSeen;
    expect(await settle(client().getOwnerInfo(), 1_000)).toBe('ok');
    expect(mod.sealedWritesSeen).toBeGreaterThan(writes0);
    expect(sessionLostCount()).toBe(1);
  });

  it('응답 tag 가 깨지면(모듈 쪽 카운터만 앞서감) — 호출자는 auth_fail, 곧 다시 연결된다', async () => {
    const mod = new FakeModule('IOS-UUID-A', serialTextToBytes(SERIAL_TEXT), -40, 'A');
    await registerOwner(mod);
    const auth0 = authAttempts(mod);

    mod.consumeM2aSilently();
    expect(await settle(client().getOwnerInfo(), 1_000)).toBe('auth_fail');
    expect(sessionLostCount()).toBe(1);

    expect(await until(() => fullyReady(mod), 15_000)).toBeGreaterThanOrEqual(0);
    expect(authAttempts(mod) - auth0).toBe(1);
    expect(await settle(client().getKSeal(), 1_000)).toBe('ok');
  });

  it('모듈이 고장 기록(0x74)에 끝내 답하지 않아도 재연결은 한 번뿐이다', async () => {
    const mod = new FakeModule('IOS-UUID-A', serialTextToBytes(SERIAL_TEXT), -40, 'A');
    mod.dropAlwaysOps.add(0x74);
    await registerOwner(mod);

    await run(180_000);
    expect(sessionLostCount()).toBe(1);
    expect(fullyReady(mod)).toBe(true);
    // 0x74 는 첫 ready 에서 한 번, 그 뒤로는 이번 실행 동안 묻지 않는다.
    expect(mod.handled.filter((op) => op.startsWith('0x74')).length).toBe(1);
    expect(await settle(client().getKSeal(), 1_000)).toBe('ok');
  });
});

describe('등록 흐름 중 keepalive 가 사라지면', () => {
  it('링크를 곧바로 놓고(15초 정리를 기다리지 않음) 부트스트랩은 쉬며, 다시 붙으면 등록된다', async () => {
    const mod = new FakeModule('IOS-UUID-A', serialTextToBytes(SERIAL_TEXT), -40, 'A');
    hooks.push(await renderHook(() => useSecretModuleBootstrap({ vaultOpener: fakeOpener })));
    await run(500);
    const c = client();
    c.onLivenessEvent((e) => liveness.push(e));
    useSecretModuleStore.getState().setEnrollmentFlowActive(true);
    await run(50);
    const judged = c.connectForEnrollment(SERIAL_TEXT);
    judged.catch(() => undefined);
    await run(8_000);
    await expect(judged).resolves.toBe(1);
    const auth0 = authAttempts(mod);

    // 다음 keepalive(5초마다) 응답이 사라진다 → 3초 뒤 timeout → 링크를 놓는다.
    mod.dropResponseOps.add(0x72);
    expect(await until(() => mod.link === null, 9_000)).toBeGreaterThanOrEqual(0);
    expect(sessionLostCount()).toBe(1);

    // 등록 흐름 중이라 부트스트랩은 다시 붙으러 가지 않는다.
    await run(30_000);
    expect(authAttempts(mod)).toBe(auth0);
    expect(
      await settle(c.enrollOwner(sha256(new TextEncoder().encode('alice')), 'abc123'), 1_000),
    ).toBe('not_connected');

    // 화면의 재시도 — 다시 붙어 등록한다.
    const again = c.connectForEnrollment(SERIAL_TEXT);
    again.catch(() => undefined);
    await run(8_000);
    await expect(again).resolves.toBe(1);
    expect(
      await settle(c.enrollOwner(sha256(new TextEncoder().encode('alice')), 'abc123'), 1_000),
    ).toBe('ok');
    expect(mod.session?.peer).toBe('owner');
  });
});

describe('생존 신호 해석', () => {
  it('둘째 바이트가 0x60 인 18B 봉인 프레임을 핑으로 읽지 않는다', async () => {
    const mod = new FakeModule('IOS-UUID-A', serialTextToBytes(SERIAL_TEXT), -40, 'A');
    await registerOwner(mod);

    // 봉인된 DETACH_IMMINENT 는 18B(암호문 2B + tag 16B)다. 우연히 둘째 바이트가 0x60 이면
    // 예전 조건(>= 9)은 이것을 헤더 붙은 핑으로 읽어 [8] 을 상태 바이트로 썼다.
    const frame = new Uint8Array(18);
    frame[0] = 0x01;
    frame[1] = 0x60;
    frame[8] = 0x01; // battery_low 로 읽힐 자리
    const before = liveness.length;
    mod.link?.notify('liveness', frame);
    await run(10);
    const odd = liveness
      .slice(before)
      .filter((e) => e.kind === 'ping' && e.payload.status !== 'healthy');
    expect(odd).toHaveLength(0);

    // 세션은 그대로 쓸 수 있다.
    expect(await settle(client().getOwnerInfo(), 1_000)).toBe('ok');
    expect(sessionLostCount()).toBe(0);
  });

  it('제대로 봉인된 DETACH_IMMINENT 는 그대로 분리 신호다', async () => {
    const mod = new FakeModule('IOS-UUID-A', serialTextToBytes(SERIAL_TEXT), -40, 'A');
    await registerOwner(mod);
    mod.detach();
    await run(400);
    expect(liveness.some((e) => e.kind === 'detach_imminent')).toBe(true);
  });
});

describe('요청 중 링크 끊김', () => {
  it('요청 중에 링크가 먼저 끊기면 호출자는 not_connected, 다시 연결된 세션은 그대로다', async () => {
    const mod = new FakeModule('IOS-UUID-A', serialTextToBytes(SERIAL_TEXT), -40, 'A');
    await registerOwner(mod);

    mod.dropResponseOps.add(0x72);
    const pending = outcome(client().getOwnerInfo());
    await run(500);
    mod.onLinkDown('supervision timeout');
    // 끊김이 대기 요청을 not_connected 로 끝내고 그 timer 를 지운다(cleanup → finish → clearTimeout).
    expect(await pending).toBe('not_connected');
    expect(await until(() => fullyReady(mod), 15_000)).toBeGreaterThanOrEqual(0);
    // 3초 뒤에 늦은 timeout 이 새 세션을 버리거나 링크를 다시 놓지 않는다.
    await run(10_000);
    expect(sessionLostCount()).toBe(0);
    expect(fullyReady(mod)).toBe(true);
    expect(await settle(client().getOwnerInfo(), 1_000)).toBe('ok');
  });
});

describe('연달아 세션을 잃으면 기다렸다 다시 붙는다', () => {
  // 모듈이 연결마다 같은 요청에 끝내 답하지 않으면(펌웨어 계약 버그 등) 세션 잃음 → 곧바로
  // 재연결이 끝없이 돈다 — 시뮬레이션 0x33 무응답 3분에 ~105번 (2026-11-15 리뷰). 첫 번째는
  // 곧바로, 2분 안에 이어지면 2 → 5 → 15 → 30 → 60초를 기다린다.
  it.each([
    ['ready 직후의 0x33', 0x33],
    ['부트스트랩의 0x20', 0x20],
  ])(
    '%s 가 끝내 답하지 않아도 3분에 몇 번만 다시 붙고, 모듈이 낫으면 다시 연결된다',
    async (_label, op) => {
      const mod = new FakeModule('IOS-UUID-A', serialTextToBytes(SERIAL_TEXT), -40, 'A');
      await registerOwner(mod);
      const auth0 = authAttempts(mod);

      mod.dropAlwaysOps.add(op);
      // 다음 요청이 그 op 를 쓰게 한 번 끊었다 붙인다 — 0x33 은 ready 마다, 0x20 은 부트스트랩마다.
      mod.onLinkDown('supervision timeout');
      // 1초씩 진행한다 — 한 번에 크게 건너뛰면 가짜 무선의 연결 · 응답 순서가 실제와 달라진다.
      for (let i = 0; i < 180; i++) await run(1_000);
      const losses = sessionLostCount();
      expect(losses).toBeGreaterThanOrEqual(3);
      expect(losses).toBeLessThanOrEqual(10);
      expect(authAttempts(mod) - auth0).toBeLessThanOrEqual(12);

      // 모듈이 다시 답하면 기다림이 끝난 뒤 붙고 그대로 유지된다.
      mod.dropAlwaysOps.delete(op);
      expect(await until(() => fullyReady(mod), 90_000)).toBeGreaterThanOrEqual(0);
      const lossesAfter = sessionLostCount();
      await run(30_000);
      expect(sessionLostCount()).toBe(lossesAfter);
      expect(await settle(client().getKSeal(), 1_000)).toBe('ok');
    },
  );

  it('세션 잃음이 2분 넘게 떨어져 있으면 다시 곧바로 붙는다', async () => {
    const mod = new FakeModule('IOS-UUID-A', serialTextToBytes(SERIAL_TEXT), -40, 'A');
    await registerOwner(mod);

    mod.dropResponseOps.add(0x72);
    expect(await settle(client().getOwnerInfo(), 4_000)).toBe('timeout');
    expect(await until(() => fullyReady(mod), 15_000)).toBeGreaterThanOrEqual(0);
    await run(125_000);

    mod.dropResponseOps.add(0x72);
    expect(await settle(client().getOwnerInfo(), 4_000)).toBe('timeout');
    // 연속이 아니다 — 기다리지 않고 곧바로(가짜 모듈 기준 몇 초 안에) 붙는다.
    expect(await until(() => fullyReady(mod), 5_000)).toBeGreaterThanOrEqual(0);
    expect(sessionLostCount()).toBe(2);
  });
});
