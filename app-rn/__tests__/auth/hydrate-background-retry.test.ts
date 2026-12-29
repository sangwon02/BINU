/**
 * 백그라운드에서 세션 읽기가 실패하면 미인증으로 확정하지 않는다 (2026-10-27).
 *
 * 기기가 잠긴 채 백그라운드로 깨어나면(위젯 갱신 · 푸시) 키체인 읽기가 실패할 수 있다. 예전엔
 * 여기서 fail-open 으로 미인증을 확정했고, 루트는 한 번만 하이드레이트하므로 사용자가 앱을 열면
 * 이유 없이 로그아웃돼 있었다. 앞으로 나올 때 한 번 더 읽는다. 그 밖의 상태는 예전처럼 fail-open.
 */
import { AppState, type AppStateStatus } from 'react-native';

import {
  AUTH_STATUS,
  createAuthStore,
  type PersistedSession,
  type SessionStorage,
} from '@/store/auth';

const SESSION: PersistedSession = { token: 'tok-1', username: 'alice', nickname: 'Alice' };

class FlakyStorage implements SessionStorage {
  failuresLeft = 0;
  loads = 0;
  value: PersistedSession | null = SESSION;
  async load() {
    this.loads += 1;
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      throw new Error('User interaction is not allowed.');
    }
    return this.value;
  }
  async save(session: PersistedSession) {
    this.value = session;
  }
  async clear() {
    this.value = null;
  }
}

let listeners: ((state: AppStateStatus) => void)[] = [];
let removed = 0;
let currentState: AppStateStatus = 'active';
let originalDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  listeners = [];
  removed = 0;
  currentState = 'active';
  // jest-expo 의 AppState 목은 currentState 가 평범한 값이라 getter 로 덮어 둔다.
  originalDescriptor = Object.getOwnPropertyDescriptor(AppState, 'currentState');
  Object.defineProperty(AppState, 'currentState', {
    configurable: true,
    get: () => currentState,
  });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
    listeners.push(handler as (state: AppStateStatus) => void);
    return {
      remove: () => {
        removed += 1;
        listeners = listeners.filter((l) => l !== handler);
      },
    } as ReturnType<typeof AppState.addEventListener>;
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  if (originalDescriptor) Object.defineProperty(AppState, 'currentState', originalDescriptor);
});

function emit(state: AppStateStatus) {
  currentState = state;
  for (const l of [...listeners]) l(state);
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe('hydrate · 세션 읽기 실패', () => {
  it('백그라운드면 하이드레이션을 끝내지 않고, 앞으로 나올 때 다시 읽어 세션을 살린다', async () => {
    currentState = 'background';
    const storage = new FlakyStorage();
    storage.failuresLeft = 1;
    const store = createAuthStore(storage);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await store.getState().hydrate();

    expect(store.getState().hydrated).toBe(false);
    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
    expect(listeners).toHaveLength(1);

    emit('inactive'); // 아직 앞으로 안 나왔다
    await flush();
    expect(storage.loads).toBe(1);

    emit('active');
    await flush();

    expect(storage.loads).toBe(2);
    expect(store.getState().hydrated).toBe(true);
    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
    expect(store.getState().token).toBe('tok-1');
    expect(removed).toBe(1);
    warn.mockRestore();
  });

  it('백그라운드에서 여러 번 실패해도 재시도 구독은 하나다', async () => {
    currentState = 'background';
    const storage = new FlakyStorage();
    storage.failuresLeft = 2;
    const store = createAuthStore(storage);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await store.getState().hydrate();
    await store.getState().hydrate();

    expect(listeners).toHaveLength(1);
    warn.mockRestore();
  });

  it('앞으로 나와서 다시 읽다가도 실패하면 예전처럼 미인증으로 연다 (스플래시에 가두지 않는다)', async () => {
    currentState = 'background';
    const storage = new FlakyStorage();
    storage.failuresLeft = 2;
    const store = createAuthStore(storage);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await store.getState().hydrate();
    emit('active');
    await flush();

    expect(store.getState().hydrated).toBe(true);
    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
    warn.mockRestore();
  });

  it('그 사이 하이드레이션이 끝났으면 앞으로 나와도 다시 읽지 않는다', async () => {
    currentState = 'background';
    const storage = new FlakyStorage();
    storage.failuresLeft = 1;
    const store = createAuthStore(storage);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await store.getState().hydrate();
    await store.getState().hydrate(); // 두 번째는 성공
    expect(store.getState().hydrated).toBe(true);
    await store.getState().signOut();

    emit('active');
    await flush();

    expect(storage.loads).toBe(2);
    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
    warn.mockRestore();
  });

  it.each(['active', 'inactive', 'unknown'] as AppStateStatus[])(
    '%s 상태에서 실패하면 예전처럼 바로 미인증으로 연다',
    async (state) => {
      currentState = state;
      const storage = new FlakyStorage();
      storage.failuresLeft = 1;
      const store = createAuthStore(storage);

      await store.getState().hydrate();

      expect(store.getState().hydrated).toBe(true);
      expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
      expect(listeners).toHaveLength(0);
    },
  );
});
