/**
 * Crypto boot store · Phase 1 M8 (PROTOCOL_SPEC § 3 · § 4 · § 13.1)
 *
 * 커버리지:
 *   1. bootstrap · identity provider + session store 초기화
 *   2. bootstrap idempotent · 두 번 호출해도 · 같은 provider · 등록 1회
 *   3. reset · identity clear · store close · ready false
 *   4. lifecycle · 48h 넘으면 · 회전 (mock now)
 *   5. replenishment · 재고 < 20 이면 · 100개 재생성
 *   6. identity 등록 idempotency · 서버 호출 1회
 *
 * expo-secure-store · expo-sqlite · @/api/client 를 · 모킹 · 순수 로직만 검증.
 */

// ─── expo-secure-store mock (crypto-store 는 · passphrase.ts 를 통해 SecureStore 를 · 참조) ─
jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    __store: store,
    AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
    setItemAsync: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    getItemAsync: jest.fn(async (k: string) => (store.has(k) ? store.get(k)! : null)),
    deleteItemAsync: jest.fn(async (k: string) => {
      store.delete(k);
    }),
  };
});

// ─── expo-sqlite mock · session-store.test.ts 스타일 · 최소 SQLCipher 시뮬레이션 ─
jest.mock('expo-sqlite', () => {
  const createDb = () => ({
    tables: new Map<string, Map<string, string>>(),
    cipherKey: null as string | null,
    cipherVersion: '4.5.0',
    closed: false,
  });
  const dbByName = new Map<string, ReturnType<typeof createDb>>();

  function tableFor(db: ReturnType<typeof createDb>, name: string): Map<string, string> {
    let t = db.tables.get(name);
    if (!t) {
      t = new Map();
      db.tables.set(name, t);
    }
    return t;
  }

  function makeHandle(db: ReturnType<typeof createDb>) {
    return {
      execAsync: async (sql: string) => {
        if (db.closed) throw new Error('mock db closed');
        const trimmed = sql.trim();
        const keyMatch = trimmed.match(/PRAGMA\s+key\s*=\s*'([^']+)'/i);
        if (keyMatch) {
          db.cipherKey = keyMatch[1];
          return;
        }
        if (/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+sessions/i.test(trimmed)) {
          tableFor(db, 'sessions');
          return;
        }
        if (/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+sender_chains/i.test(trimmed)) {
          tableFor(db, 'sender_chains');
          return;
        }
      },
      getFirstAsync: async (sql: string) => {
        if (db.closed) throw new Error('mock db closed');
        if (/PRAGMA\s+cipher_version/i.test(sql.trim())) {
          return { cipher_version: db.cipherVersion };
        }
        return null;
      },
      getAllAsync: async (sql: string) => {
        if (db.closed) throw new Error('mock db closed');
        if (/SELECT\s+name\s+FROM\s+sqlite_master/i.test(sql)) {
          if (db.cipherKey === null) throw new Error('no key set');
          return [];
        }
        return [];
      },
      runAsync: async () => {
        if (db.closed) throw new Error('mock db closed');
      },
      closeAsync: async () => {
        db.closed = true;
      },
    };
  }

  return {
    openDatabaseAsync: jest.fn(async (name: string) => {
      let db = dbByName.get(name);
      if (!db || db.closed) {
        db = createDb();
        dbByName.set(name, db);
      }
      return makeHandle(db);
    }),
    deleteDatabaseAsync: jest.fn(async (name: string) => {
      dbByName.delete(name);
    }),
  };
});

// ─── @/api/client mock · crypto-store · lifecycle 은 · 서버 호출을 하지만 · deps override 로 ─
// ─ 대체 가능. 여기서는 · defaultCryptoBootstrapDeps 가 · load 될 때 · client 를 import 하기만 하고 ─
// ─ 실제로는 · deps override 로 · 모든 서버 호출을 · fake 로 대체한다.                          ─
jest.mock('@/api/client', () => ({
  apiClient: {
    request: jest.fn(),
  },
  ApiRequestError: class ApiRequestError extends Error {
    status: number;
    detail: string;
    constructor(status: number, detail: string) {
      super(`API ${status}: ${detail}`);
      this.status = status;
      this.detail = detail;
    }
  },
  setAuthTokenGetter: jest.fn(),
  setUnauthorizedHandler: jest.fn(),
  getAuthToken: jest.fn(() => null),
  serverBaseUrl: 'http://mock',
  createApiClient: jest.fn(),
}));

import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import { InMemoryPrekeyStore } from '@/crypto/normal/prekeys';
import { InMemorySessionStore, SqlcipherSessionStore } from '@/crypto/normal/session-store';
import { useCryptoStore, type CryptoBootstrapDeps } from '@/store/crypto-store';
import * as SecureStore from 'expo-secure-store';

// jest.setup 이 · webcrypto 를 globalThis.crypto 로 붙여둠 · @noble/hashes · randomBytes 사용 가능.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

interface FakeServerState {
  registeredIdentity: string | null;
  registerCalls: number;
  uploadedInitialCalls: number;
  rotationCalls: number;
  replenishCalls: number;
  inventory: { oneTimeCount: number; signedPrekeyAgeDays: number };
}

interface Harness {
  server: FakeServerState;
  identityProvider: MockIdentityKeyProvider;
  prekeyStore: InMemoryPrekeyStore;
  deps: Partial<CryptoBootstrapDeps>;
  stopTimer: jest.Mock;
  nowSource: { current: number };
}

async function buildHarness(opts?: {
  userId?: string | null;
  initialInventoryCount?: number;
  registerShouldFail?: boolean;
}): Promise<Harness> {
  const server: FakeServerState = {
    registeredIdentity: null,
    registerCalls: 0,
    uploadedInitialCalls: 0,
    rotationCalls: 0,
    replenishCalls: 0,
    inventory: {
      oneTimeCount: opts?.initialInventoryCount ?? 100,
      signedPrekeyAgeDays: 0,
    },
  };
  const identityProvider = await MockIdentityKeyProvider.generate();
  const prekeyStore = new InMemoryPrekeyStore();
  const stopTimer = jest.fn();
  const nowSource = { current: 1_700_000_000_000 };

  const deps: Partial<CryptoBootstrapDeps> = {
    createIdentityProvider: async () => identityProvider as unknown as IdentityKeyProvider,
    createPrekeyStore: async () => prekeyStore,
    // getSessionStoreKey · clearSessionStoreKey · openSessionStore 는 · default 에서 그대로 (mock 됨).
    getUserId: () => opts?.userId ?? null,
    registerIdentity: async () => {
      server.registerCalls += 1;
      if (opts?.registerShouldFail) throw new Error('boom');
      server.registeredIdentity = 'stored';
    },
    initializeInitialPrekeys: async () => {
      server.uploadedInitialCalls += 1;
      return { uploaded: true, signedPrekeyId: 1, oneTimeCount: 100 };
    },
    startRotationTimer: () => stopTimer,
    now: () => nowSource.current,
  };

  return { server, identityProvider, prekeyStore, deps, stopTimer, nowSource };
}

async function resetStore(): Promise<void> {
  await useCryptoStore.getState().reset();
}

// 스위트가 끝난 뒤에도 반드시 한 번 정리한다. 아래 'server registration fails'
// 테스트는 scheduleIdentityRetry 의 self-reschedule 타이머를 남기는데, 이걸 끄는
// 건 reset() 뿐이다. beforeEach 만 있으면 정리가 "뒤에 다른 describe 가 더 있다"
// 는 우연에 의존한다 — 그 테스트를 파일 끝으로 옮기거나 -t 로 하나만 돌리면
// pending 타이머가 남아 Node 이벤트 루프가 안 죽고, jest 가 종료를 못 해
// CI 잡이 타임아웃까지 매달린다 (2026-08 에 실제로 6시간 × 6런을 태웠다).
afterAll(async () => {
  await resetStore();
});

describe('crypto-store · bootstrap', () => {
  beforeEach(async () => {
    await resetStore();
  });

  it('creates identity provider · session store · prekey store · marks ready', async () => {
    const h = await buildHarness({ userId: null });
    await useCryptoStore.getState().bootstrap(h.deps);
    const s = useCryptoStore.getState();
    expect(s.ready).toBe(true);
    expect(s.error).toBeNull();
    expect(s.identityProvider).not.toBeNull();
    expect(s.sessionStore).not.toBeNull();
    expect(s.prekeyStore).not.toBeNull();
    expect(s.identityPub?.length).toBe(32);
    expect(s.sessionStore).toBeInstanceOf(SqlcipherSessionStore);
  });

  it('is idempotent · calling bootstrap twice keeps a single provider and re-uses state', async () => {
    const h = await buildHarness({ userId: 'alice' });
    await useCryptoStore.getState().bootstrap(h.deps);
    const first = useCryptoStore.getState();
    const providerRef = first.identityProvider;
    const sessionRef = first.sessionStore;

    // Second call · must not re-run bootstrap · same references retained.
    await useCryptoStore.getState().bootstrap(h.deps);
    const second = useCryptoStore.getState();
    expect(second.identityProvider).toBe(providerRef);
    expect(second.sessionStore).toBe(sessionRef);
    expect(h.server.registerCalls).toBe(1);
    expect(h.server.uploadedInitialCalls).toBe(1);
  });

  it('registers identity + uploads initial prekeys when user is logged in', async () => {
    const h = await buildHarness({ userId: 'alice' });
    await useCryptoStore.getState().bootstrap(h.deps);
    expect(h.server.registerCalls).toBe(1);
    expect(h.server.uploadedInitialCalls).toBe(1);
    expect(useCryptoStore.getState().identityRegistered).toBe(true);
  });

  // ⚠️ 회귀 방어 (2026-10-17): 수신 구독은 이 스토어들만 보고 열린다. 서버 등록 왕복을
  // 기다린 뒤에야 스토어가 나오면 앱을 켠 뒤 몇 초간 채팅이 안 오다가 몰려 온다.
  // 반대로 `ready` 는 등록이 끝난 뒤여야 한다 — 앞당기면 `_layout` 의
  // registerServerSide 가 같은 identity 를 한 번 더 올려 서버가 prekey 를 지운다.
  it('publishes the local stores before server registration finishes · ready stays false', async () => {
    const h = await buildHarness({ userId: 'alice' });
    let releaseRegister!: () => void;
    const registerGate = new Promise<void>((resolve) => {
      releaseRegister = resolve;
    });
    const boot = useCryptoStore.getState().bootstrap({
      ...h.deps,
      registerIdentity: async () => {
        await registerGate;
        h.server.registerCalls += 1;
      },
    });

    for (let i = 0; i < 20 && useCryptoStore.getState().sessionStore === null; i += 1) {
      await new Promise((r) => setTimeout(r, 0));
    }
    const during = useCryptoStore.getState();
    expect(during.identityProvider).not.toBeNull();
    expect(during.identityPub?.length).toBe(32);
    expect(during.sessionStore).not.toBeNull();
    expect(during.prekeyStore).not.toBeNull();
    expect(during.ready).toBe(false);
    expect(during.identityRegistered).toBe(false);

    releaseRegister();
    await boot;
    expect(useCryptoStore.getState().ready).toBe(true);
    expect(useCryptoStore.getState().identityRegistered).toBe(true);
    expect(h.server.registerCalls).toBe(1);
  });

  it('skips server registration when user is not authenticated', async () => {
    const h = await buildHarness({ userId: null });
    await useCryptoStore.getState().bootstrap(h.deps);
    expect(h.server.registerCalls).toBe(0);
    expect(h.server.uploadedInitialCalls).toBe(0);
    expect(useCryptoStore.getState().identityRegistered).toBe(false);
    // But provider · store · are still ready · device-scoped identity.
    expect(useCryptoStore.getState().ready).toBe(true);
    expect(useCryptoStore.getState().identityProvider).not.toBeNull();
  });

  it('marks bootstrap ready even when server registration fails (offline · retry later)', async () => {
    const h = await buildHarness({ userId: 'alice', registerShouldFail: true });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await useCryptoStore.getState().bootstrap(h.deps);
      expect(h.server.registerCalls).toBe(1);
      // fail is · swallowed · identityRegistered stays · false.
      expect(useCryptoStore.getState().identityRegistered).toBe(false);
      expect(useCryptoStore.getState().ready).toBe(true);
      expect(useCryptoStore.getState().error).toBeNull();
    } finally {
      warnSpy.mockRestore();
    }
  });
});

// ─── registerServerSide · 지수 백오프 · 재시도 · Fix A ────────────────────────
//
// registerServerSide 는 · CryptoBootstrapDeps 를 · 통과시키지 않고 · 직접 · 모듈
// 레벨 · @/features/crypto/prekey-api · 와 · prekey-lifecycle · 를 · 부른다.
// 실기기 · signOut·재로그인 시 · deps override 를 · 다시 · 넘길 지점이 · 없기
// 때문 (부트는 · idempotent 로 · state.ready · 게이트). 그래서 · 재시도 테스트는
// · 모듈 레벨 · spyOn 으로 · fault injection 한다.
import { ApiRequestError } from '@/api/client';
import * as prekeyApi2 from '@/features/crypto/prekey-api';
import * as prekeyLifecycle2 from '@/features/crypto/prekey-lifecycle';

describe('crypto-store · registerServerSide · 재시도', () => {
  beforeEach(async () => {
    await resetStore();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('registerServerSide · 실패 시 · 지수 백오프 · 재시도 · 결국 성공', async () => {
    const h = await buildHarness({ userId: null });
    // bootstrap 은 · userId=null · 이므로 · deps.registerIdentity · 는 · 호출 안 됨.
    await useCryptoStore.getState().bootstrap(h.deps);
    expect(useCryptoStore.getState().ready).toBe(true);
    expect(useCryptoStore.getState().identityRegistered).toBe(false);

    // 모듈 레벨 · registerIdentity · 첫 두 번 · 실패 · 세 번째 · 성공. initializeInitialPrekeys
    // 는 · 항상 · noop (attempt 안에서 · registerIdentity · 성공 · 후에만 · 호출).
    let attempts = 0;
    const spyRegister = jest.spyOn(prekeyApi2, 'registerIdentity').mockImplementation(async () => {
      attempts += 1;
      if (attempts < 3) throw new Error(`transient (${attempts})`);
    });
    const spyInit = jest
      .spyOn(prekeyLifecycle2, 'initializeInitialPrekeys')
      .mockResolvedValue({ uploaded: false, signedPrekeyId: 1, oneTimeCount: 0 });

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // 첫 호출 · 즉시 실패 · 재시도 · 예약.
      await useCryptoStore.getState().registerServerSide('alice');
      expect(attempts).toBe(1);
      expect(useCryptoStore.getState().identityRegistered).toBe(false);
      expect(useCryptoStore.getState().identityRegistrationRetrying).toBe(true);

      // 백오프 · 2s → 첫 재시도 · 여전히 · 실패.
      await jest.advanceTimersByTimeAsync(2_000);
      await Promise.resolve();
      await Promise.resolve();
      expect(attempts).toBe(2);
      expect(useCryptoStore.getState().identityRegistered).toBe(false);

      // 두 번째 · 백오프 · 5s → 다음 재시도 · 성공.
      await jest.advanceTimersByTimeAsync(5_000);
      await Promise.resolve();
      await Promise.resolve();
      expect(attempts).toBe(3);
      expect(useCryptoStore.getState().identityRegistered).toBe(true);
      expect(useCryptoStore.getState().identityRegistrationRetrying).toBe(false);
      expect(spyInit).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      spyRegister.mockRestore();
      spyInit.mockRestore();
    }
  });

  it('registerServerSide · 재시도 · 백오프 · 시퀀스 · 2s · 5s · 15s · 30s · 60s', async () => {
    // 초기 · 5회 · 백오프 · 스펙이 · 유지되는지 · 회귀 방지.
    const h = await buildHarness({ userId: null });
    await useCryptoStore.getState().bootstrap(h.deps);

    const attemptTimes: number[] = [];
    const spyRegister = jest.spyOn(prekeyApi2, 'registerIdentity').mockImplementation(async () => {
      attemptTimes.push(Date.now());
      throw new Error('always fail');
    });
    const spyInit = jest
      .spyOn(prekeyLifecycle2, 'initializeInitialPrekeys')
      .mockResolvedValue({ uploaded: false, signedPrekeyId: 1, oneTimeCount: 0 });

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      jest.setSystemTime(new Date(1_700_000_000_000));
      await useCryptoStore.getState().registerServerSide('alice');
      expect(attemptTimes.length).toBe(1);

      const expectedDelays = [2_000, 5_000, 15_000, 30_000, 60_000];
      for (const delay of expectedDelays) {
        await jest.advanceTimersByTimeAsync(delay);
        await Promise.resolve();
        await Promise.resolve();
      }
      // 초기 · 1회 + 5회 재시도 = 6회.
      expect(attemptTimes.length).toBe(6);
      // 6번째 · 이후에도 · 60s · 로 · 계속 · 재시도 (마지막 · 값 · clamp).
      await jest.advanceTimersByTimeAsync(60_000);
      await Promise.resolve();
      await Promise.resolve();
      expect(attemptTimes.length).toBe(7);
    } finally {
      warnSpy.mockRestore();
      spyRegister.mockRestore();
      spyInit.mockRestore();
    }
  });
});

// ─── 서버 identity 유실 자가복구 ─────────────────────────────────────────────
//
// ⚠️ 회귀 방어. `identityUploaded` 는 한 번 성공하면 다시 보내지 않는 래치다
// (신원 회전이 서버 prekey 를 cascade wipe 하므로 매 회차 재등록은 셀프공격 —
// crypto-store.ts 의 같은 이름 주석). 그 래치가 반대편 함정을 만들었다: 서버에
// identity 가 없어지면 `POST /prekeys/upload` 가 404 를 내는데, 래치 때문에
// identity 를 다시 올릴 길이 없어 prekey 만 영원히 재시도한다.
//
// 그 상태는 화면에 아무 표시가 없다. 내 번들이 서버에 없으니 **상대가 나에게
// 아무것도 못 보내고**(`상대가 아직 E2EE 키를 등록하지 않았습니다`) 실패는 보내는
// 쪽에만 보인다 (2026-08-30 실기기 노트8 이 attempt=9 까지 이 루프에 갇혔고, 그
// 사이 다른 기기의 일반채팅 발신이 전부 실패했다).
//
// 그래서 404 에서만 래치를 푼다. 아래 두 테스트가 "404 면 재등록" 과 "그 외에는
// 재등록 안 함(셀프공격 방어)" 을 동시에 못박는다.
describe('crypto-store · 서버 identity 유실 자가복구', () => {
  beforeEach(async () => {
    await resetStore();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('prekey 업로드가 404 면 · 다음 재시도에서 identity 를 다시 올린다', async () => {
    const h = await buildHarness({ userId: null });
    await useCryptoStore.getState().bootstrap(h.deps);

    const spyRegister = jest.spyOn(prekeyApi2, 'registerIdentity').mockResolvedValue(undefined);
    let uploads = 0;
    const spyInit = jest
      .spyOn(prekeyLifecycle2, 'initializeInitialPrekeys')
      .mockImplementation(async () => {
        uploads += 1;
        if (uploads < 3) throw new ApiRequestError(404, 'identity not registered');
        return { uploaded: true, signedPrekeyId: 1, oneTimeCount: 100 };
      });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      // 1회차 — identity 1번 · prekey 404.
      await useCryptoStore.getState().registerServerSide('alice');
      expect(spyRegister).toHaveBeenCalledTimes(1);
      expect(uploads).toBe(1);
      expect(useCryptoStore.getState().identityRegistered).toBe(false);

      // 2회차(2s) — 래치가 풀렸으니 identity 를 **다시** 올린다. 회귀 지점:
      // 고치기 전에는 여기서 registerIdentity 가 다시 불리지 않았다.
      await jest.advanceTimersByTimeAsync(2_000);
      await Promise.resolve();
      await Promise.resolve();
      expect(spyRegister).toHaveBeenCalledTimes(2);
      expect(uploads).toBe(2);

      // 3회차(5s) — 서버가 identity 를 되찾아 prekey 업로드 성공 · 등록 완료.
      await jest.advanceTimersByTimeAsync(5_000);
      await Promise.resolve();
      await Promise.resolve();
      expect(useCryptoStore.getState().identityRegistered).toBe(true);
      expect(useCryptoStore.getState().identityRegistrationRetrying).toBe(false);
    } finally {
      warnSpy.mockRestore();
      spyRegister.mockRestore();
      spyInit.mockRestore();
    }
  });

  it('404 가 아닌 실패(5xx)에서는 identity 를 다시 올리지 않는다 · 셀프공격 방어', async () => {
    const h = await buildHarness({ userId: null });
    await useCryptoStore.getState().bootstrap(h.deps);

    const spyRegister = jest.spyOn(prekeyApi2, 'registerIdentity').mockResolvedValue(undefined);
    let uploads = 0;
    const spyInit = jest
      .spyOn(prekeyLifecycle2, 'initializeInitialPrekeys')
      .mockImplementation(async () => {
        uploads += 1;
        throw new ApiRequestError(503, 'upstream unavailable');
      });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await useCryptoStore.getState().registerServerSide('alice');
      await jest.advanceTimersByTimeAsync(2_000);
      await Promise.resolve();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(5_000);
      await Promise.resolve();
      await Promise.resolve();

      // prekey 는 계속 재시도하되 identity 는 첫 1회 그대로.
      expect(uploads).toBeGreaterThanOrEqual(3);
      expect(spyRegister).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
      spyRegister.mockRestore();
      spyInit.mockRestore();
    }
  });

  it('404 가 계속되면 재등록을 상한에서 멈춘다 · 매분 신원 회전 방지', async () => {
    // 서버가 register 에 성공 응답을 주면서도 계속 404 를 내는 상태(토큰 subject
    // 불일치 등)에서 무한 재등록하면, 서버는 매 회차를 신원 회전으로 보고 그 사용자의
    // prekey 를 cascade wipe 한다 — 고치려던 상태를 매분 다시 깨뜨린다.
    const h = await buildHarness({ userId: null });
    await useCryptoStore.getState().bootstrap(h.deps);

    const spyRegister = jest.spyOn(prekeyApi2, 'registerIdentity').mockResolvedValue(undefined);
    const spyInit = jest
      .spyOn(prekeyLifecycle2, 'initializeInitialPrekeys')
      .mockImplementation(async () => {
        throw new ApiRequestError(404, 'identity not registered');
      });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await useCryptoStore.getState().registerServerSide('alice');
      // 백오프 5회분을 모두 태워도 재등록은 상한(3)까지만.
      for (const ms of [2_000, 5_000, 15_000, 30_000, 60_000, 60_000, 60_000]) {
        await jest.advanceTimersByTimeAsync(ms);
        await Promise.resolve();
        await Promise.resolve();
      }
      // 최초 1회 + 404 재등록 3회 = 4. 그 위로는 늘지 않는다.
      expect(spyRegister).toHaveBeenCalledTimes(1 + 3);
      // prekey 재시도 자체는 포기하지 않는다.
      expect(spyInit.mock.calls.length).toBeGreaterThan(4);
    } finally {
      warnSpy.mockRestore();
      spyRegister.mockRestore();
      spyInit.mockRestore();
    }
  });
});

describe('crypto-store · reset', () => {
  beforeEach(async () => {
    await resetStore();
  });

  it('clears identity · closes session store · ready becomes false', async () => {
    const h = await buildHarness({ userId: 'alice' });
    await useCryptoStore.getState().bootstrap(h.deps);
    expect(useCryptoStore.getState().ready).toBe(true);
    const providerRef = useCryptoStore.getState().identityProvider;

    await useCryptoStore.getState().reset();
    const s = useCryptoStore.getState();
    expect(s.ready).toBe(false);
    expect(s.identityProvider).toBeNull();
    expect(s.sessionStore).toBeNull();
    expect(s.prekeyStore).toBeNull();
    expect(s.identityPub).toBeNull();
    expect(s.identityRegistered).toBe(false);
    // rotation timer 는 · stopTimer 로 · 호출됐어야 한다.
    expect(h.stopTimer).toHaveBeenCalled();
    // provider · clear 는 · 호출됐다 (MockIdentityKeyProvider · sign 이후 실패).
    await expect(
      (providerRef as MockIdentityKeyProvider).sign(new Uint8Array([1])),
    ).rejects.toThrow(/cleared/);
  });
});

// ─── lifecycle helpers · Direct unit tests (crypto-store 는 · lifecycle 을 · 주입) ─────
import {
  ensureFreshPrekeys,
  initializeInitialPrekeys,
  startPrekeyRotationTimer,
} from '@/features/crypto/prekey-lifecycle';
import * as prekeyApi from '@/features/crypto/prekey-api';

describe('prekey-lifecycle · rotation', () => {
  it('rotates signed prekey when older than 48h', async () => {
    const identity = await MockIdentityKeyProvider.generate();
    const store = new InMemoryPrekeyStore();
    const now = { current: 1_700_000_000_000 };
    const uploadSpy = jest
      .spyOn(prekeyApi, 'uploadPrekeys')
      .mockResolvedValue({ ok: true, oneTimePrekeyCount: 100 });
    const inventorySpy = jest
      .spyOn(prekeyApi, 'getPrekeyInventory')
      .mockResolvedValue({ oneTimeCount: 100, signedPrekeyAgeDays: 2 });

    // 첫 부팅 · signed prekey 생성 · 업로드.
    await initializeInitialPrekeys({ identityProvider: identity, store, now: () => now.current });
    const initialId = (await store.loadCurrentSignedPrekey())?.id;
    uploadSpy.mockClear();

    // 하루 뒤 · 회전 아직.
    now.current += 24 * HOUR_MS;
    const r1 = await ensureFreshPrekeys({
      identityProvider: identity,
      store,
      now: () => now.current,
    });
    expect(r1.rotated).toBe(false);

    // 3일 뒤 · 회전.
    now.current += 3 * DAY_MS;
    const r2 = await ensureFreshPrekeys({
      identityProvider: identity,
      store,
      now: () => now.current,
    });
    expect(r2.rotated).toBe(true);
    const newSigned = await store.loadCurrentSignedPrekey();
    expect(newSigned?.id).not.toBe(initialId);
    expect(uploadSpy).toHaveBeenCalledTimes(1);

    inventorySpy.mockRestore();
    uploadSpy.mockRestore();
  });

  it('replenishes 100 one-time prekeys when server inventory drops below 20', async () => {
    const identity = await MockIdentityKeyProvider.generate();
    const store = new InMemoryPrekeyStore();
    const now = () => 1_700_000_000_000;
    const uploadSpy = jest
      .spyOn(prekeyApi, 'uploadPrekeys')
      .mockResolvedValue({ ok: true, oneTimePrekeyCount: 100 });
    const replenishSpy = jest
      .spyOn(prekeyApi, 'replenishOneTimePrekeys')
      .mockResolvedValue({ ok: true, oneTimePrekeyCount: 100 });
    const inventorySpy = jest
      .spyOn(prekeyApi, 'getPrekeyInventory')
      .mockResolvedValue({ oneTimeCount: 5, signedPrekeyAgeDays: 0 });

    await initializeInitialPrekeys({ identityProvider: identity, store, now });
    const before = await store.countAvailableOneTimePrekeys();
    expect(before).toBe(100);

    const r = await ensureFreshPrekeys({ identityProvider: identity, store, now });
    expect(r.replenished).toBe(100);
    expect(replenishSpy).toHaveBeenCalledTimes(1);
    expect(await store.countAvailableOneTimePrekeys()).toBe(200);

    inventorySpy.mockRestore();
    uploadSpy.mockRestore();
    replenishSpy.mockRestore();
  });

  /**
   * ⚠️ 계약이 바뀌었다. 예전엔 "로컬에 batch 가 있으면 업로드 자체를 skip" 이었는데,
   * 그 조기 skip 이 실제 버그였다 — bootstrap 때 401 로 업로드가 실패하면 로컬엔
   * batch 가 남아 이후 재시도가 전부 skip 되고 **서버는 영원히 프리키가 없어** X3DH 가
   * 깨졌다. 지금은 매번 업로드해 서버를 로컬 CURRENT 상태와 일치시킨다.
   *
   * 대신 지켜야 할 불변식은 "OPK 를 새로 만들지 않는다" 쪽이다 — key_id 가 중복되면
   * 서버가 409 를 던지고, 멀쩡한 재고를 회전시키면 남의 세션이 깨진다.
   */
  it('initializeInitialPrekeys 재호출 · 서버 동기화를 위해 재업로드하되 OPK 는 새로 만들지 않는다', async () => {
    const identity = await MockIdentityKeyProvider.generate();
    const store = new InMemoryPrekeyStore();
    const now = () => 1_700_000_000_000;
    const uploadSpy = jest
      .spyOn(prekeyApi, 'uploadPrekeys')
      .mockResolvedValue({ ok: true, oneTimePrekeyCount: 100 });

    const first = await initializeInitialPrekeys({ identityProvider: identity, store, now });
    expect(first.uploaded).toBe(true);
    expect(first.oneTimeCount).toBeGreaterThan(0);
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    const stockAfterFirst = await store.countAvailableOneTimePrekeys();

    // 두 번째: 서버 정합을 위해 업로드는 하되…
    const second = await initializeInitialPrekeys({ identityProvider: identity, store, now });
    expect(second.uploaded).toBe(true);
    expect(uploadSpy).toHaveBeenCalledTimes(2);

    // …OPK 는 재활용 — 새 배치 0개, 재고 그대로, SPK 도 동일 id.
    expect(second.oneTimeCount).toBe(0);
    expect(await store.countAvailableOneTimePrekeys()).toBe(stockAfterFirst);
    expect(second.signedPrekeyId).toBe(first.signedPrekeyId);

    // 두 번째 업로드 payload 에 OPK 가 실리지 않아야 409 가 안 난다.
    // ⚠️ 필드명은 camelCase `oneTimePrekeys` 다 (`buildPrekeyUploadRequest`).
    // 예전엔 `one_time_prekeys` 로 적혀 있어 undefined ?? [] 로 **항상 통과**했다.
    const secondPayload = uploadSpy.mock.calls[1][0] as { oneTimePrekeys?: unknown[] };
    expect(secondPayload.oneTimePrekeys).toHaveLength(0);

    uploadSpy.mockRestore();
  });
});

/**
 * 서버가 내 prekey 를 잃어버린 상태를 **클라가 스스로 감지해 되돌리는가**.
 *
 * ⚠️ 왜 만들었나 (2026-08-16 운영 실측):
 * `POST /identity/register` 는 identity_pub 이 바뀌면 서버의 SPK/OPK 를 cascade
 * wipe 하고(`normal_e2ee/identity.py:67-76`) 클라가 다시 올려주기를 기다린다.
 * 재로그인 도중 그 재업로드가 한 번 유실되자 test_c 는 서버에 SPK 가 없는 채로
 * 남았고, 방장이 비밀 그룹을 만들 때 `GET /prekeys/{test_c}` 가 404 를 내
 * 마스터키·SKDM 봉투가 **아예 만들어지지 않았다**(방장 로그에는 `delivered=1/2`
 * 로만 남았다). test_c 화면에는 발신 시 `MissingGroupState` 만 떴다.
 *
 * 스스로 낫지 못한 이유는 두 겹이었다:
 *   1. `getPrekeyInventory` 가 서버의 `signed_prekey_age_days: null`("SPK 없음")
 *      을 `?? 0`("오늘 올린 새 키")으로 뒤집어, 유일한 신호를 지웠다.
 *   2. `ensureFreshPrekeys` 가 로컬 SPK 나이만 보고 판정해, 서버 상태를 아예
 *      묻지 않았다.
 */
describe('prekey-lifecycle · 서버 유실 자가복구', () => {
  it('서버가 SPK 없음(null)을 알리면 즉시 재업로드해 복구한다', async () => {
    const identity = await MockIdentityKeyProvider.generate();
    const store = new InMemoryPrekeyStore();
    const now = () => 1_700_000_000_000;
    const uploadSpy = jest
      .spyOn(prekeyApi, 'uploadPrekeys')
      .mockResolvedValue({ ok: true, oneTimePrekeyCount: 100 });
    // 서버: SPK 도 OPK 도 없다 (cascade wipe 직후).
    const inventorySpy = jest
      .spyOn(prekeyApi, 'getPrekeyInventory')
      .mockResolvedValue({ oneTimeCount: 0, signedPrekeyAgeDays: null });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const r = await ensureFreshPrekeys({ identityProvider: identity, store, now });

    expect(r.repaired).toBe(true);
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    // SPK 가 실제로 만들어져 로컬에도 남는다 — 다음 X3DH 응답에 필요하다.
    expect(await store.loadCurrentSignedPrekey()).not.toBeNull();
    // 서버 OPK 도 0 이었으므로 같은 업로드에 새 배치를 실어 왕복을 줄인다.
    const payload = uploadSpy.mock.calls[0][0] as { oneTimePrekeys?: unknown[] };
    expect(payload.oneTimePrekeys).toHaveLength(100);
    expect(r.replenished).toBe(100);

    warnSpy.mockRestore();
    inventorySpy.mockRestore();
    uploadSpy.mockRestore();
  });

  it('SPK 만 유실되고 OPK 재고는 남아 있으면 새 배치를 만들지 않는다 (409 방지)', async () => {
    const identity = await MockIdentityKeyProvider.generate();
    const store = new InMemoryPrekeyStore();
    const now = () => 1_700_000_000_000;
    const uploadSpy = jest
      .spyOn(prekeyApi, 'uploadPrekeys')
      .mockResolvedValue({ ok: true, oneTimePrekeyCount: 100 });

    const first = await initializeInitialPrekeys({ identityProvider: identity, store, now });
    const stockBefore = await store.countAvailableOneTimePrekeys();
    uploadSpy.mockClear();

    const inventorySpy = jest
      .spyOn(prekeyApi, 'getPrekeyInventory')
      .mockResolvedValue({ oneTimeCount: 100, signedPrekeyAgeDays: null });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const r = await ensureFreshPrekeys({ identityProvider: identity, store, now });

    expect(r.repaired).toBe(true);
    expect(r.replenished).toBe(0);
    expect(await store.countAvailableOneTimePrekeys()).toBe(stockBefore);
    const payload = uploadSpy.mock.calls[0][0] as { oneTimePrekeys?: unknown[] };
    expect(payload.oneTimePrekeys).toHaveLength(0);
    // 로컬 SPK 서명이 현재 identity 로 유효하므로 재사용한다 (id 유지).
    expect((await store.loadCurrentSignedPrekey())?.id).toBe(first.signedPrekeyId);

    warnSpy.mockRestore();
    inventorySpy.mockRestore();
    uploadSpy.mockRestore();
  });

  it('서버 SPK 가 멀쩡하면 복구를 돌리지 않는다', async () => {
    const identity = await MockIdentityKeyProvider.generate();
    const store = new InMemoryPrekeyStore();
    const now = () => 1_700_000_000_000;
    const uploadSpy = jest
      .spyOn(prekeyApi, 'uploadPrekeys')
      .mockResolvedValue({ ok: true, oneTimePrekeyCount: 100 });
    await initializeInitialPrekeys({ identityProvider: identity, store, now });
    uploadSpy.mockClear();

    const inventorySpy = jest
      .spyOn(prekeyApi, 'getPrekeyInventory')
      .mockResolvedValue({ oneTimeCount: 100, signedPrekeyAgeDays: 0 });

    const r = await ensureFreshPrekeys({ identityProvider: identity, store, now });

    expect(r.repaired).toBe(false);
    expect(r.rotated).toBe(false);
    expect(uploadSpy).not.toHaveBeenCalled();

    inventorySpy.mockRestore();
    uploadSpy.mockRestore();
  });

  it('getPrekeyInventory 는 서버의 null 을 0 으로 뭉개지 않는다', async () => {
    // ⚠️ 회귀 가드. `?? 0` 이 돌아오면 "SPK 없음" 이 "오늘 올린 새 키" 가 되어
    // 위 복구 분기가 영원히 안 돈다.
    const { apiClient } = jest.requireMock('@/api/client') as {
      apiClient: { request: jest.Mock };
    };
    apiClient.request.mockResolvedValueOnce({
      user_id: 'u1',
      one_time_count: 0,
      signed_prekey_age_days: null,
    });

    const inv = await prekeyApi.getPrekeyInventory();
    expect(inv.signedPrekeyAgeDays).toBeNull();
    expect(inv.oneTimeCount).toBe(0);

    // 실제 숫자는 그대로 통과한다.
    apiClient.request.mockResolvedValueOnce({
      user_id: 'u1',
      one_time_count: 7,
      signed_prekey_age_days: 3,
    });
    expect((await prekeyApi.getPrekeyInventory()).signedPrekeyAgeDays).toBe(3);
  });

  it('타이머는 첫 점검을 한 시간 뒤로 미루지 않는다 — 앱을 켠 시점에 확인한다', async () => {
    const identity = await MockIdentityKeyProvider.generate();
    const store = new InMemoryPrekeyStore();
    const now = () => 1_700_000_000_000;
    const inventorySpy = jest
      .spyOn(prekeyApi, 'getPrekeyInventory')
      .mockResolvedValue({ oneTimeCount: 100, signedPrekeyAgeDays: 0 });

    const stop = startPrekeyRotationTimer({ identityProvider: identity, store, now });
    // 즉시 실행분이 microtask 로 돌기까지 한 틱 양보.
    await new Promise((resolve) => setImmediate(resolve));
    stop();

    expect(inventorySpy).toHaveBeenCalledTimes(1);
    inventorySpy.mockRestore();
  });
});

describe('crypto-store · 계정 전환 · 재시도 클로저 (2026-09-16)', () => {
  beforeEach(async () => {
    await resetStore();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('A 로 예약된 재시도는 B 가 로그인하면 발화 시점에 스스로 멈춘다', async () => {
    // 로그아웃 → 다른 계정 로그인. 예전엔 A 를 붙잡은 클로저가 B 의 토큰으로 A 를
    // 영원히 올리려 들었고(서버 403 반복), 그동안 B 는 등록되지 못했다.
    const live = { current: 'A' as string | null };
    const h = await buildHarness({ registerShouldFail: true });
    h.deps.getUserId = () => live.current; // 호출 시점의 계정을 읽는다 (_layout 과 같은 모양)
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await useCryptoStore.getState().bootstrap(h.deps);
      expect(useCryptoStore.getState().ready).toBe(true);
      expect(h.server.registerCalls).toBe(1); // A 로 한 번 시도 · 실패 · 재시도 예약
      expect(useCryptoStore.getState().identityRegistrationRetrying).toBe(true);

      live.current = 'B'; // 계정이 바뀌었다
      await jest.advanceTimersByTimeAsync(2_000); // 첫 백오프 · 클로저 발화
      await Promise.resolve();
      await Promise.resolve();

      // A 로 다시 올리지 않았고, 재예약도 하지 않았다.
      expect(h.server.registerCalls).toBe(1);
      expect(useCryptoStore.getState().identityRegistrationRetrying).toBe(false);
      await jest.advanceTimersByTimeAsync(120_000);
      expect(h.server.registerCalls).toBe(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('registerServerSide(B) 는 A 의 재시도 타이머를 걷어내고 B 로 등록한다', async () => {
    const live = { current: 'A' as string | null };
    const h = await buildHarness({ registerShouldFail: true });
    h.deps.getUserId = () => live.current;
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const registered: string[] = [];
    const spyRegister = jest
      .spyOn(prekeyApi2, 'registerIdentity')
      .mockImplementation(async (req) => {
        registered.push(req.userId);
      });
    const spyInit = jest
      .spyOn(prekeyLifecycle2, 'initializeInitialPrekeys')
      .mockResolvedValue({ uploaded: true, signedPrekeyId: 1, oneTimeCount: 100 });
    try {
      await useCryptoStore.getState().bootstrap(h.deps);
      expect(useCryptoStore.getState().identityRegistrationRetrying).toBe(true); // A 타이머 존재

      live.current = 'B';
      // 예전엔 "타이머가 이미 있다" 며 여기서 물러났다 → B 는 영영 미등록.
      await useCryptoStore.getState().registerServerSide('B');

      expect(registered).toEqual(['B']);
      expect(useCryptoStore.getState().identityRegistered).toBe(true);
      expect(useCryptoStore.getState().identityRegistrationRetrying).toBe(false);
      // A 클로저가 살아 있었다면 여기서 deps.registerIdentity('A') 가 다시 불렸을 것.
      await jest.advanceTimersByTimeAsync(120_000);
      expect(h.server.registerCalls).toBe(1);
      expect(registered).toEqual(['B']);
    } finally {
      warnSpy.mockRestore();
      spyRegister.mockRestore();
      spyInit.mockRestore();
    }
  });

  it('같은 계정의 타이머가 살아 있으면 registerServerSide 는 물러나 그 재시도에 맡긴다', async () => {
    const h = await buildHarness({ userId: 'A', registerShouldFail: true });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const spyRegister = jest.spyOn(prekeyApi2, 'registerIdentity').mockResolvedValue(undefined);
    try {
      await useCryptoStore.getState().bootstrap(h.deps);
      expect(useCryptoStore.getState().identityRegistrationRetrying).toBe(true);
      await useCryptoStore.getState().registerServerSide('A');
      // 중복 예약 없음 · 모듈 registerIdentity 도 안 불림 (타이머 하나 규율 유지)
      expect(spyRegister).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      spyRegister.mockRestore();
    }
  });
});

describe('crypto-store · 부팅 중 reset() 이 끼어들면 (2026-09-16)', () => {
  beforeEach(async () => {
    await resetStore();
  });

  it('지난 세대 부팅은 결과를 버리고 store 를 덮어쓰지 않는다', async () => {
    const h = await buildHarness({ userId: null });
    // createPrekeyStore 를 붙잡아 두고 그 사이 reset() 을 끼워 넣는다.
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const realCreate = h.deps.createPrekeyStore!;
    h.deps.createPrekeyStore = async () => {
      await gate;
      return realCreate();
    };
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const inFlight = useCryptoStore.getState().bootstrap(h.deps);
      expect(useCryptoStore.getState().bootstrapping).toBe(true);

      const resetting = useCryptoStore.getState().reset(); // 부팅 중 로그아웃
      // reset 은 진행 중인 open/rollback 을 기다려야 옛 키로 DB 가 재생성되지 않는다.
      release!();
      await resetting;
      expect(useCryptoStore.getState().ready).toBe(false);
      expect(useCryptoStore.getState().bootstrapping).toBe(false);

      await inFlight;

      // 옛 부팅이 ready=true 로 store 를 채우지 않았고, error 도 남기지 않았다
      // (error 가 남으면 _layout 이 재부팅을 막는다).
      const s = useCryptoStore.getState();
      expect(s.ready).toBe(false);
      expect(s.identityProvider).toBeNull();
      expect(s.prekeyStore).toBeNull();
      expect(s.error).toBeNull();
      expect(s.bootstrapping).toBe(false);

      // 그 뒤 새 부팅은 정상이다.
      const h2 = await buildHarness({ userId: null });
      await useCryptoStore.getState().bootstrap(h2.deps);
      expect(useCryptoStore.getState().ready).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('등록 직전 다른 설치본 확인', () => {
  const OTHER_PUB = new Uint8Array(32).fill(0x77);

  async function bootstrapWith(lookup: (userId: string) => Promise<Uint8Array | null>): Promise<{
    order: string[];
    registerCalls: () => number;
    deps: Partial<CryptoBootstrapDeps>;
    store: InMemorySessionStore;
  }> {
    const h = await buildHarness({ userId: 'alice' });
    const store = new InMemorySessionStore();
    await store.saveSenderChain('g_room', {
      ownChain: {
        chainKey: new Uint8Array(32).fill(1),
        signingPriv: new Uint8Array(32).fill(2),
        signingPub: new Uint8Array(32).fill(3),
        messageNumber: 4,
      },
      otherChains: new Map(),
    });
    const order: string[] = [];
    let registered = 0;
    const deps: Partial<CryptoBootstrapDeps> = {
      ...h.deps,
      openSessionStore: async () => store,
      lookupServerIdentity: async (userId) => {
        order.push('lookup');
        return lookup(userId);
      },
      registerIdentity: async () => {
        order.push('register');
        registered += 1;
      },
    };
    await useCryptoStore.getState().bootstrap(deps);
    return { order, registerCalls: () => registered, deps, store };
  }

  beforeEach(async () => {
    await resetStore();
    (SecureStore as unknown as { __store: Map<string, string> }).__store.clear();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('서버 키가 다르면 등록 전에 내 체인을 비운다', async () => {
    const { order, store } = await bootstrapWith(async () => new Uint8Array(OTHER_PUB));

    expect(order).toEqual(['lookup', 'register']);
    expect((await store.loadSenderChain('g_room'))?.ownChain.chainKey).toHaveLength(0);
    expect(useCryptoStore.getState().ready).toBe(true);
  });

  it('서버 키가 없으면 그대로 등록한다', async () => {
    const { order, store } = await bootstrapWith(async () => null);

    expect(order).toEqual(['lookup', 'register']);
    expect((await store.loadSenderChain('g_room'))?.ownChain.chainKey).toHaveLength(32);
    expect(useCryptoStore.getState().identityRegistered).toBe(true);
  });

  it('조회가 실패해도 등록과 부팅을 막지 않는다', async () => {
    const { registerCalls, store } = await bootstrapWith(async () => {
      throw new Error('network');
    });

    expect(registerCalls()).toBe(1);
    expect((await store.loadSenderChain('g_room'))?.ownChain.chainKey).toHaveLength(32);
    expect(useCryptoStore.getState().ready).toBe(true);
    expect(useCryptoStore.getState().identityRegistered).toBe(true);
  });

  it('로그인 경로(registerServerSide)도 등록 전에 비운다', async () => {
    const h = await buildHarness({ userId: null });
    const store = new InMemorySessionStore();
    await store.saveSenderChain('g_room', {
      ownChain: {
        chainKey: new Uint8Array(32).fill(1),
        signingPriv: new Uint8Array(32).fill(2),
        signingPub: new Uint8Array(32).fill(3),
        messageNumber: 4,
      },
      otherChains: new Map(),
    });
    await useCryptoStore.getState().bootstrap({ ...h.deps, openSessionStore: async () => store });

    const order: string[] = [];
    jest.spyOn(prekeyApi2, 'fetchRegisteredIdentityPub').mockImplementation(async () => {
      order.push('lookup');
      return new Uint8Array(OTHER_PUB);
    });
    jest.spyOn(prekeyApi2, 'registerIdentity').mockImplementation(async () => {
      order.push('register');
    });
    jest
      .spyOn(prekeyLifecycle2, 'initializeInitialPrekeys')
      .mockResolvedValue({ uploaded: true, signedPrekeyId: 1, oneTimeCount: 100 });

    await useCryptoStore.getState().registerServerSide('alice');

    expect(order).toEqual(['lookup', 'register']);
    expect((await store.loadSenderChain('g_room'))?.ownChain.chainKey).toHaveLength(0);
    expect(useCryptoStore.getState().identityRegistered).toBe(true);
  });
});
