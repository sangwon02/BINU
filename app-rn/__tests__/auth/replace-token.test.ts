/**
 * `replaceToken` — 토큰 갱신 결과를 끼우는 자리 (2026-10-27).
 *
 * 로그인 상태이고, 지금 토큰이 요청에 쓴 토큰이고, 로그아웃 중이 아닐 때만 바꾼다. 저장을
 * 먼저 하고 메모리를 나중에 바꾼다(`updateProfile` 과 같은 이유). 저장하는 사이 로그아웃과
 * 엇갈려도 **로그아웃했는데 다음 부팅에 로그인돼 있는** 일이 없어야 한다.
 */
import {
  AUTH_STATUS,
  createAuthStore,
  type PersistedSession,
  type SessionStorage,
} from '@/store/auth';

class MemStorage implements SessionStorage {
  value: PersistedSession | null = null;
  async load() {
    return this.value;
  }
  async save(session: PersistedSession) {
    this.value = session;
  }
  async clear() {
    this.value = null;
  }
}

/** 저장을 손으로 풀어 줄 때까지 붙잡는 저장소 — 엇갈림을 재현한다. */
class GatedStorage extends MemStorage {
  gate: (() => void) | null = null;
  holdNextSave = false;
  override async save(session: PersistedSession) {
    if (this.holdNextSave) {
      this.holdNextSave = false;
      await new Promise<void>((resolve) => {
        this.gate = resolve;
      });
    }
    this.value = session;
  }
}

/**
 * 저장마다 손으로 끝내 줄 때까지 붙잡는 저장소 — 두 저장이 **끝나는 순서**를 정해 재현한다.
 * `hold` 가 false 면 바로 쓴다.
 */
class ManualStorage extends MemStorage {
  hold = false;
  pending: { session: PersistedSession; finish: () => void }[] = [];
  override async save(session: PersistedSession) {
    if (!this.hold) {
      this.value = session;
      return;
    }
    await new Promise<void>((resolve) => {
      this.pending.push({
        session,
        finish: () => {
          this.value = session;
          resolve();
        },
      });
    });
  }
}

const SESSION: PersistedSession = {
  token: 'tok-1',
  username: 'alice',
  nickname: 'Alice',
  handle: 'al',
};

async function signedIn(storage: MemStorage = new MemStorage()) {
  const store = createAuthStore(storage);
  await store.getState().authenticated(SESSION);
  return { store, storage };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe('replaceToken', () => {
  it('지금 토큰이 prev 면 저장 후 바꾼다 — 아이디 · 표시명 · 고유번호는 그대로', async () => {
    const { store, storage } = await signedIn();

    await expect(store.getState().replaceToken('tok-1', 'tok-2')).resolves.toBe(true);

    expect(store.getState().token).toBe('tok-2');
    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
    expect(storage.value).toEqual({ ...SESSION, token: 'tok-2' });
  });

  it('저장이 먼저다 — 저장 시점의 메모리는 아직 옛 토큰', async () => {
    const storage = new MemStorage();
    const { store } = await signedIn(storage);
    let tokenAtSave: string | null = 'unset';
    const realSave = storage.save.bind(storage);
    storage.save = async (session) => {
      tokenAtSave = store.getState().token;
      await realSave(session);
    };

    await store.getState().replaceToken('tok-1', 'tok-2');

    expect(tokenAtSave).toBe('tok-1');
  });

  it('저장이 실패하면 던지고 옛 토큰을 그대로 둔다 (옛 토큰은 아직 유효하다)', async () => {
    const storage = new MemStorage();
    const { store } = await signedIn(storage);
    storage.save = async () => {
      throw new Error('keychain locked');
    };

    await expect(store.getState().replaceToken('tok-1', 'tok-2')).rejects.toThrow(
      'keychain locked',
    );

    expect(store.getState().token).toBe('tok-1');
  });

  it('지금 토큰이 prev 가 아니면 버린다', async () => {
    const { store, storage } = await signedIn();

    await expect(store.getState().replaceToken('tok-old', 'tok-2')).resolves.toBe(false);

    expect(store.getState().token).toBe('tok-1');
    expect(storage.value?.token).toBe('tok-1');
  });

  it('로그인 상태가 아니면 버린다', async () => {
    const storage = new MemStorage();
    const store = createAuthStore(storage);

    await expect(store.getState().replaceToken('tok-1', 'tok-2')).resolves.toBe(false);

    expect(store.getState().token).toBeNull();
    expect(storage.value).toBeNull();
  });

  it('로그아웃 중이면 버린다', async () => {
    const { store, storage } = await signedIn();
    store.setState({ signingOut: true });

    await expect(store.getState().replaceToken('tok-1', 'tok-2')).resolves.toBe(false);

    expect(store.getState().token).toBe('tok-1');
    expect(storage.value?.token).toBe('tok-1');
  });

  it('저장하는 사이 로그아웃이 끝까지 돌았으면 저장소를 다시 비운다', async () => {
    const storage = new GatedStorage();
    const { store } = await signedIn(storage);
    storage.holdNextSave = true;

    const pending = store.getState().replaceToken('tok-1', 'tok-2');
    await flush();
    // 로그아웃이 먼저 저장소를 비우고, 그 뒤에 갱신의 저장이 내려앉는 순서.
    await store.getState().signOut();
    expect(storage.value).toBeNull();
    storage.gate?.();

    await expect(pending).resolves.toBe(false);
    expect(store.getState().token).toBeNull();
    expect(storage.value).toBeNull();
  });

  it('저장하는 사이 로그아웃이 시작됐으면 바꾸지 않고 저장소를 비운다', async () => {
    const storage = new GatedStorage();
    const { store } = await signedIn(storage);
    storage.holdNextSave = true;

    const pending = store.getState().replaceToken('tok-1', 'tok-2');
    await flush();
    store.setState({ signingOut: true });
    storage.gate?.();

    await expect(pending).resolves.toBe(false);
    expect(store.getState().token).toBe('tok-1');
    expect(storage.value).toBeNull();
  });

  // (app)/_layout 이 뜰 때 /me 동기화(updateProfile)와 갱신(replaceToken)이 함께 돈다. 두 저장이
  // 어느 순서로 끝나도 저장소는 메모리(새 토큰 + 새 이름)와 같아야 한다 — 저장소에 옛 토큰이
  // 남으면 옛 토큰이 만료된 뒤 콜드 스타트에서 401 로 강제 로그아웃된다.
  describe('updateProfile 과 엇갈릴 때', () => {
    async function startBoth() {
      const storage = new ManualStorage();
      const { store } = await signedIn(storage);
      storage.hold = true;
      const refresh = store.getState().replaceToken('tok-1', 'tok-2');
      await flush();
      // 갱신 저장이 붙잡힌 사이 — 메모리는 아직 옛 토큰이라 프로필 저장은 tok-1 로 나간다.
      const profile = store.getState().updateProfile({ nickname: 'Alicia' });
      await flush();
      expect(storage.pending.map((p) => p.session.token)).toEqual(['tok-2', 'tok-1']);
      return { store, storage, refresh, profile };
    }

    const SYNCED = { token: 'tok-2', username: 'alice', nickname: 'Alicia', handle: 'al' };

    it('갱신 저장이 먼저 끝나고 옛 토큰의 프로필 저장이 나중에 끝나도 저장소엔 새 토큰', async () => {
      const { store, storage, refresh, profile } = await startBoth();

      storage.pending[0]!.finish();
      await expect(refresh).resolves.toBe(true);
      expect(store.getState().token).toBe('tok-2');

      storage.hold = false;
      storage.pending[1]!.finish();
      await profile;

      expect(store.getState().token).toBe('tok-2');
      expect(store.getState().nickname).toBe('Alicia');
      expect(storage.value).toEqual(SYNCED);
      // 콜드 스타트는 새 토큰으로 연다.
      const next = createAuthStore(storage);
      await next.getState().hydrate();
      expect(next.getState().token).toBe('tok-2');
    });

    it('프로필 저장이 먼저 끝나고 옛 이름의 갱신 저장이 나중에 끝나도 저장소엔 새 이름', async () => {
      const { store, storage, refresh, profile } = await startBoth();

      storage.pending[1]!.finish();
      await profile;
      expect(store.getState().nickname).toBe('Alicia');

      storage.hold = false;
      storage.pending[0]!.finish();
      await expect(refresh).resolves.toBe(true);

      expect(store.getState().token).toBe('tok-2');
      expect(storage.value).toEqual(SYNCED);
    });

    it('엇갈리지 않으면 다시 쓰지 않는다', async () => {
      const storage = new MemStorage();
      const { store } = await signedIn(storage);
      const save = jest.spyOn(storage, 'save');

      await store.getState().replaceToken('tok-1', 'tok-2');
      await store.getState().updateProfile({ nickname: 'Alicia' });

      expect(save).toHaveBeenCalledTimes(2);
      expect(storage.value).toEqual(SYNCED);
    });
  });
});
