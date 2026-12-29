/**
 * 다른 계정으로 로그인하면 이전 계정의 로컬 데이터를 먼저 정리한다.
 *
 * 회귀 배경: 로그아웃 정리를 거치지 않고 로그인 화면에 온 경로(세션 복원 실패 · 정리
 * 도중 종료 · 업데이트 전 버전의 정리 누락)에서 다른 계정으로 로그인하면, 이전 계정의
 * 대화가 새 계정 화면에 그대로 남아 보였다. 로그인 시점에 "이 기기의 로컬 데이터가
 * 누구 것인가" 를 확인해, 다르면 로그아웃과 같은 정리를 먼저 돈다.
 */

import {
  AUTH_STATUS,
  createAuthStore,
  wireAccountSwitchCleanup,
  wireLocalDataWipe,
  wireSignOutCleanup,
  type LocalDataOwnerStorage,
  type PersistedSession,
  type SessionStorage,
} from '@/store/auth';

class MemStorage implements SessionStorage {
  value: PersistedSession | null = null;
  saveError: Error | null = null;
  async load(): Promise<PersistedSession | null> {
    return this.value;
  }
  async save(session: PersistedSession): Promise<void> {
    if (this.saveError) throw this.saveError;
    this.value = session;
  }
  async clear(): Promise<void> {
    this.value = null;
  }
}

class MemOwnerStorage implements LocalDataOwnerStorage {
  constructor(public value: string | null = null) {}
  loadError: Error | null = null;
  async load(): Promise<string | null> {
    if (this.loadError) throw this.loadError;
    return this.value;
  }
  async save(username: string): Promise<void> {
    this.value = username;
  }
}

const ALICE: PersistedSession = { token: 'tok-a', username: 'alice', nickname: 'Alice' };
const BOB: PersistedSession = { token: 'tok-b', username: 'bob', nickname: 'Bob' };

// `cleanup` = 이 기기 데이터 전체 삭제(계정 전환 · 계정 없음) · `signOutCleanup` = 일반
// 로그아웃의 가벼운 정리(대화 · 키는 남긴다 · 2026-10-20).
let cleanup: jest.Mock<Promise<void>, []>;
let signOutCleanup: jest.Mock<Promise<void>, []>;
let switchCleanup: jest.Mock<Promise<void>, []>;

beforeEach(() => {
  cleanup = jest.fn(async () => undefined);
  signOutCleanup = jest.fn(async () => undefined);
  switchCleanup = jest.fn(async () => undefined);
  wireLocalDataWipe(cleanup);
  wireSignOutCleanup(signOutCleanup);
  wireAccountSwitchCleanup(switchCleanup);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  wireLocalDataWipe(async () => undefined);
  wireSignOutCleanup(async () => undefined);
  wireAccountSwitchCleanup(async () => undefined);
  jest.restoreAllMocks();
});

describe('로그인 시 계정 전환 정리', () => {
  it('로그인 직전의 정리는 공유해 둔 사진을 남겨 달라고 한다 — 첫 로그인도 같다', async () => {
    for (const owner of [new MemOwnerStorage('alice'), new MemOwnerStorage(null)]) {
      cleanup.mockClear();
      const store = createAuthStore(new MemStorage(), owner);
      await store.getState().authenticated(BOB);
      expect(cleanup).toHaveBeenCalledWith({ keepPendingShares: true });
    }
  });

  it('다른 계정이 로그인하면 세션을 열기 전에 이전 계정 데이터를 정리한다', async () => {
    const storage = new MemStorage();
    const owner = new MemOwnerStorage('alice');
    const store = createAuthStore(storage, owner);
    const seen: { signingOut: boolean; savedSession: PersistedSession | null }[] = [];
    cleanup.mockImplementation(async () => {
      // 정리 중에는 부트스트랩이 서 있어야 하고, 새 세션은 아직 저장되지 않아야 한다.
      seen.push({ signingOut: store.getState().signingOut, savedSession: storage.value });
    });

    await store.getState().authenticated(BOB);

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([{ signingOut: true, savedSession: null }]);
    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
    expect(store.getState().username).toBe('bob');
    expect(store.getState().signingOut).toBe(false);
    expect(storage.value).toEqual(BOB);
    expect(owner.value).toBe('bob');
  });

  it('같은 계정이 다시 로그인하면 아무것도 지우지 않는다 (대소문자 무시)', async () => {
    const owner = new MemOwnerStorage('Alice');
    const store = createAuthStore(new MemStorage(), owner);

    await store.getState().authenticated(ALICE);

    expect(cleanup).not.toHaveBeenCalled();
    expect(switchCleanup).not.toHaveBeenCalled();
    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
    expect(store.getState().signingOut).toBe(false);
  });

  it('다른 계정이면 로그아웃 정리 다음에 전환 전용 정리(그룹 서명키 등)를 돌린다', async () => {
    const order: string[] = [];
    cleanup.mockImplementation(async () => {
      order.push('sign-out');
    });
    switchCleanup.mockImplementation(async () => {
      order.push('account-switch');
    });
    const store = createAuthStore(new MemStorage(), new MemOwnerStorage('alice'));

    await store.getState().authenticated(BOB);

    expect(order).toEqual(['sign-out', 'account-switch']);
  });

  it('로그아웃 정리가 throw 해도 전환 전용 정리는 돈다', async () => {
    cleanup.mockRejectedValue(new Error('boom'));
    const store = createAuthStore(new MemStorage(), new MemOwnerStorage('alice'));

    await store.getState().authenticated(BOB);

    expect(switchCleanup).toHaveBeenCalledTimes(1);
    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
  });

  it('주인 기록이 없으면(업데이트 전 설치 등) 주인을 모르는 것으로 보고 정리한다', async () => {
    const owner = new MemOwnerStorage(null);
    const store = createAuthStore(new MemStorage(), owner);

    await store.getState().authenticated(ALICE);

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(owner.value).toBe('alice');
  });

  it('주인 기록을 못 읽어도 정리한다 — 남기는 쪽보다 지우는 쪽이 안전하다', async () => {
    const owner = new MemOwnerStorage('alice');
    owner.loadError = new Error('keystore unavailable');
    const store = createAuthStore(new MemStorage(), owner);

    await store.getState().authenticated(ALICE);

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
  });

  it('정리가 throw 해도 로그인은 계속된다', async () => {
    cleanup.mockRejectedValue(new Error('boom'));
    const store = createAuthStore(new MemStorage(), new MemOwnerStorage('alice'));

    await store.getState().authenticated(BOB);

    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
    expect(store.getState().signingOut).toBe(false);
  });

  it('정리 뒤 세션 저장이 실패하면 부트스트랩 대기를 풀고 실패를 그대로 올린다', async () => {
    const storage = new MemStorage();
    storage.saveError = new Error('secure-store write failed');
    const store = createAuthStore(storage, new MemOwnerStorage('alice'));

    await expect(store.getState().authenticated(BOB)).rejects.toThrow('secure-store write failed');

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(store.getState().signingOut).toBe(false);
    expect(store.getState().status).not.toBe(AUTH_STATUS.authenticated);
  });

  it('주인 기록 저장소가 없으면 판정하지 않는다 (기존 동작 유지)', async () => {
    const store = createAuthStore(new MemStorage());

    await store.getState().authenticated(BOB);

    expect(cleanup).not.toHaveBeenCalled();
    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
  });
});

describe('부팅 시 주인 기록 맞추기', () => {
  it('세션이 있는데 주인 기록이 없으면 세션 계정으로 기록한다', async () => {
    const storage = new MemStorage();
    storage.value = ALICE;
    const owner = new MemOwnerStorage(null);
    const store = createAuthStore(storage, owner);

    await store.getState().hydrate();
    // 기록은 부팅을 늦추지 않도록 기다리지 않고 진행된다.
    await new Promise((resolve) => setImmediate(resolve));

    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
    expect(owner.value).toBe('alice');
    expect(cleanup).not.toHaveBeenCalled();
  });

  it('세션이 없으면 주인 기록을 건드리지 않는다', async () => {
    const owner = new MemOwnerStorage('alice');
    const store = createAuthStore(new MemStorage(), owner);

    await store.getState().hydrate();
    await new Promise((resolve) => setImmediate(resolve));

    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
    expect(owner.value).toBe('alice');
  });

  it('로그아웃 → 다른 계정 로그인이면 그때 이전 계정 데이터를 지운다', async () => {
    const storage = new MemStorage();
    const owner = new MemOwnerStorage('alice');
    const store = createAuthStore(storage, owner);
    await store.getState().authenticated(ALICE);
    expect(cleanup).not.toHaveBeenCalled();

    await store.getState().signOut();
    // 로그아웃은 가벼운 정리만 — 대화 · 키는 남는다.
    expect(signOutCleanup).toHaveBeenCalledTimes(1);
    expect(cleanup).not.toHaveBeenCalled();
    // 로그아웃은 주인 기록을 지우지 않는다 — 다음 로그인 비교 기준이다.
    expect(owner.value).toBe('alice');

    await store.getState().authenticated(BOB);
    expect(cleanup).toHaveBeenCalledTimes(1); // 계정 전환 · 전체 삭제
    expect(switchCleanup).toHaveBeenCalledTimes(1);
    expect(owner.value).toBe('bob');
  });
});

describe('로그아웃은 데이터를 남긴다 (2026-10-20)', () => {
  it('로그아웃 → 같은 계정 로그인이면 아무것도 지우지 않는다 — 대화가 그대로 있다', async () => {
    const storage = new MemStorage();
    const owner = new MemOwnerStorage('alice');
    const store = createAuthStore(storage, owner);
    await store.getState().authenticated(ALICE);

    await store.getState().signOut();
    await store.getState().authenticated(ALICE);

    expect(signOutCleanup).toHaveBeenCalledTimes(1);
    expect(cleanup).not.toHaveBeenCalled();
    expect(switchCleanup).not.toHaveBeenCalled();
    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
  });

  it('강제 로그아웃(다른 기기 로그인)도 데이터를 남긴다', async () => {
    const store = createAuthStore(new MemStorage(), new MemOwnerStorage('alice'));
    await store.getState().authenticated(ALICE);

    await store.getState().signOut('다른 기기에서 로그인되어 이 기기는 로그아웃되었습니다.');

    expect(signOutCleanup).toHaveBeenCalledTimes(1);
    expect(cleanup).not.toHaveBeenCalled();
  });

  it('서버에 계정이 없으면 이 기기 데이터를 전부 지운다', async () => {
    const store = createAuthStore(new MemStorage(), new MemOwnerStorage('alice'));
    await store.getState().authenticated(ALICE);

    await store.getState().signOut('gone', { wipeLocalData: true });

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(switchCleanup).toHaveBeenCalledTimes(1);
    expect(signOutCleanup).not.toHaveBeenCalled();
    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
  });
});
