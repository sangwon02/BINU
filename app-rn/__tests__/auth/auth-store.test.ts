import {
  AUTH_STATUS,
  SESSION_SUPERSEDED_MESSAGE,
  createAuthStore,
  type PersistedSession,
  type SessionStorage,
} from '@/store/auth';

class MemStorage implements SessionStorage {
  value: PersistedSession | null = null;
  async load(): Promise<PersistedSession | null> {
    return this.value;
  }
  async save(session: PersistedSession): Promise<void> {
    this.value = session;
  }
  async clear(): Promise<void> {
    this.value = null;
  }
}

const SESSION: PersistedSession = { token: 'tok-1', username: 'alice', nickname: 'Alice' };

describe('auth store', () => {
  it('starts unauthenticated, no token, not hydrated', () => {
    const store = createAuthStore(new MemStorage());
    const s = store.getState();
    expect(s.status).toBe(AUTH_STATUS.unauthenticated);
    expect(s.token).toBeNull();
    expect(s.hydrated).toBe(false);
  });

  it('beginAuth → authenticating with username, clears error', () => {
    const store = createAuthStore(new MemStorage());
    store.getState().beginAuth('alice', 'alice');
    expect(store.getState().status).toBe(AUTH_STATUS.authenticating);
    expect(store.getState().username).toBe('alice');
    expect(store.getState().error).toBeNull();
  });

  it('authenticated persists the session and exposes the token', async () => {
    const storage = new MemStorage();
    const store = createAuthStore(storage);
    await store.getState().authenticated(SESSION);
    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
    expect(store.getState().token).toBe('tok-1');
    expect(store.getState().getToken()).toBe('tok-1');
    expect(storage.value).toEqual(SESSION);
  });

  it('failed clears persisted token and records the error', async () => {
    const storage = new MemStorage();
    const store = createAuthStore(storage);
    await store.getState().authenticated(SESSION);
    await store.getState().failed('alice', '', 'Invalid username or password.');
    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
    expect(store.getState().token).toBeNull();
    expect(store.getState().error).toBe('Invalid username or password.');
    expect(storage.value).toBeNull();
  });

  it('hydrate restores an authenticated session from storage', async () => {
    const storage = new MemStorage();
    storage.value = SESSION;
    const store = createAuthStore(storage);
    await store.getState().hydrate();
    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
    expect(store.getState().token).toBe('tok-1');
    expect(store.getState().hydrated).toBe(true);
  });

  it('hydrate with no stored session stays unauthenticated but hydrated', async () => {
    const store = createAuthStore(new MemStorage());
    await store.getState().hydrate();
    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
    expect(store.getState().hydrated).toBe(true);
  });

  it('signOut clears memory and storage', async () => {
    const storage = new MemStorage();
    const store = createAuthStore(storage);
    await store.getState().authenticated(SESSION);
    await store.getState().signOut();
    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
    expect(store.getState().token).toBeNull();
    expect(storage.value).toBeNull();
  });

  it('authenticated persists a handle when the session carries one', async () => {
    const storage = new MemStorage();
    const store = createAuthStore(storage);
    await store.getState().authenticated({ ...SESSION, handle: 'user_x1' });
    expect(store.getState().handle).toBe('user_x1');
    expect(storage.value?.handle).toBe('user_x1');
  });

  it('updateProfile patches nickname/handle and rewrites secure-store', async () => {
    const storage = new MemStorage();
    const store = createAuthStore(storage);
    await store.getState().authenticated({ ...SESSION, handle: 'old_handle' });
    await store.getState().updateProfile({ handle: 'new_handle' });
    expect(store.getState().handle).toBe('new_handle');
    // 세션 파일에도 반영되어 다음 앱 실행 시 최신값을 노출.
    expect(storage.value?.handle).toBe('new_handle');
    await store.getState().updateProfile({ nickname: 'Alicia' });
    expect(store.getState().nickname).toBe('Alicia');
    expect(storage.value?.nickname).toBe('Alicia');
    // handle 은 유지.
    expect(storage.value?.handle).toBe('new_handle');
  });

  it('updateProfile is a no-op before authentication', async () => {
    const storage = new MemStorage();
    const store = createAuthStore(storage);
    await store.getState().updateProfile({ handle: 'x' });
    expect(store.getState().handle).toBe('');
    expect(storage.value).toBeNull();
  });

  it('signOut without a reason leaves no error on the login screen', async () => {
    const store = createAuthStore(new MemStorage());
    await store.getState().authenticated(SESSION);
    await store.getState().signOut();
    expect(store.getState().error).toBeNull();
  });

  // 단일 세션 정책(2026-09-08) — 다른 기기에서 로그인하면 서버가 이 토큰을 무효화하고
  // 401 detail 로 이유를 알린다. 그 사유가 로그인 화면까지 살아 와야 사용자가 왜
  // 튕겼는지 안다. 만료(다른 detail)는 조용히 로그아웃만 한다.
  it('signOut records the reason so the login screen can show it', async () => {
    const store = createAuthStore(new MemStorage());
    await store.getState().authenticated(SESSION);
    await store.getState().signOut(SESSION_SUPERSEDED_MESSAGE);
    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
    expect(store.getState().token).toBeNull();
    expect(store.getState().error).toBe(SESSION_SUPERSEDED_MESSAGE);
  });

  it('signOut clears handle too', async () => {
    const storage = new MemStorage();
    const store = createAuthStore(storage);
    await store.getState().authenticated({ ...SESSION, handle: 'yswooseok' });
    await store.getState().signOut();
    expect(store.getState().handle).toBe('');
  });
});
