/**
 * 토큰 갱신 (2026-10-27) — 로그인 7일째 강제 로그아웃("위젯을 누르면 로그아웃된다") 방지.
 *
 * 하루 이상 묵었거나 자기 수명(`exp − iat`)의 절반도 안 남은 토큰을 `POST /auth/refresh` 로
 * 같은 로그인의 새 토큰으로 바꾼다. 서버 기본 수명은 30일이다(같은 날 7일에서 늘림). 구 서버 ·
 * 망 오류는 조용히 넘어가고, 401 은 평소처럼 전역 핸들러로 간다.
 */
import { ApiRequestError, createApiClient, type ApiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import {
  MIN_ATTEMPT_INTERVAL_MS,
  createSessionRefresher,
  shouldRefreshToken,
} from '@/features/auth/session-refresh';
import { createAuthStore, type PersistedSession, type SessionStorage } from '@/store/auth';

// 기본 갱신기가 쓰는 앱 싱글턴은 여기서 필요 없다 — secure-store 배선을 끌어오지 않게 막는다.
jest.mock('@/store/auth-store', () => ({ useAuthStore: {} }));

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

function b64url(text: string): string {
  return Buffer.from(text, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** 발급된 지 `ageMs`, 남은 수명 `remainingMs` 인 토큰. */
function token(ageMs: number, remainingMs: number, sub = 'alice', ses = 1): string {
  const payload = {
    sub,
    ses,
    iat: Math.floor((NOW - ageMs) / 1000),
    exp: Math.floor((NOW + remainingMs) / 1000),
  };
  return `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify(payload))}.sig`;
}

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

async function signedIn(tok: string) {
  const storage = new MemStorage();
  const store = createAuthStore(storage);
  await store.getState().authenticated({ token: tok, username: 'alice', nickname: 'Alice' });
  return { store, storage };
}

function fakeClient(impl: () => Promise<unknown>) {
  const request = jest.fn((_path: string, _options?: unknown) => impl());
  return { client: { request } as unknown as ApiClient, request };
}

describe('shouldRefreshToken', () => {
  it('30일짜리 토큰은 하루 이상 묵었으면 갱신한다 — 하루에 한 번 만료를 30일 뒤로 민다', () => {
    expect(shouldRefreshToken(token(DAY, 29 * DAY), NOW)).toBe(true);
    expect(shouldRefreshToken(token(DAY - 1000, 29 * DAY + 1000), NOW)).toBe(false);
  });

  it('갓 받은 30일짜리 토큰은 갱신하지 않는다', () => {
    expect(shouldRefreshToken(token(HOUR, 30 * DAY - HOUR), NOW)).toBe(false);
  });

  it('배포 전에 받은 7일짜리 토큰도 하루가 지나면 갱신한다 (새 토큰은 30일)', () => {
    expect(shouldRefreshToken(token(DAY, 6 * DAY), NOW)).toBe(true);
    expect(shouldRefreshToken(token(HOUR, 7 * DAY - HOUR), NOW)).toBe(false);
  });

  it('하루가 안 됐어도 자기 수명의 절반을 넘겼으면 갱신한다 (서버 수명을 줄여 시험할 때)', () => {
    // 수명 3시간 — 2시간 묵어 1시간 남음.
    expect(shouldRefreshToken(token(2 * HOUR, HOUR), NOW)).toBe(true);
    // 수명 3시간 — 1시간 묵어 2시간 남음. 아직 절반 전이다.
    expect(shouldRefreshToken(token(HOUR, 2 * HOUR), NOW)).toBe(false);
  });

  it('수명이 며칠 남짓으로 짧아도 하루 전에는 갱신하지 않는다 — 앞으로 나올 때마다 요청하지 않게', () => {
    // 예전 "남은 수명 6일 미만" 고정값은 수명 6일 이하 토큰을 볼 때마다 갱신하려 했다.
    expect(shouldRefreshToken(token(HOUR, 3 * DAY - HOUR), NOW)).toBe(false);
  });

  it('읽을 수 없는 토큰은 갱신하지 않는다 — 나이를 모른다', () => {
    expect(shouldRefreshToken('tok-1', NOW)).toBe(false);
  });
});

describe('createSessionRefresher', () => {
  it('묵은 토큰을 새 토큰으로 바꾸고 저장소에도 쓴다', async () => {
    const old = token(2 * DAY, 28 * DAY);
    const fresh = token(0, 30 * DAY);
    const { store, storage } = await signedIn(old);
    const { client, request } = fakeClient(async () => ({
      access_token: fresh,
      token_type: 'bearer',
      expires_in_minutes: 43200,
    }));

    await createSessionRefresher({ store, client, now: () => NOW }).maybeRefresh();

    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe(endpoints.authRefresh);
    expect(request.mock.calls[0][1]).toMatchObject({ method: 'POST' });
    expect(store.getState().token).toBe(fresh);
    expect(storage.value?.token).toBe(fresh);
    expect(store.getState().username).toBe('alice');
  });

  it('expires_in_minutes 가 없는 응답도 받는다', async () => {
    const fresh = token(0, 30 * DAY);
    const { store } = await signedIn(token(2 * DAY, 28 * DAY));
    const { client } = fakeClient(async () => ({ access_token: fresh }));

    await createSessionRefresher({ store, client, now: () => NOW }).maybeRefresh();

    expect(store.getState().token).toBe(fresh);
  });

  it('갓 받은 토큰이면 요청하지 않는다', async () => {
    const { store } = await signedIn(token(HOUR, 30 * DAY - HOUR));
    const { client, request } = fakeClient(async () => ({ access_token: 'x' }));

    await createSessionRefresher({ store, client, now: () => NOW }).maybeRefresh();

    expect(request).not.toHaveBeenCalled();
  });

  it('로그인 상태가 아니거나 로그아웃 중이면 요청하지 않는다', async () => {
    const out = createAuthStore(new MemStorage());
    const { client, request } = fakeClient(async () => ({ access_token: 'x' }));
    await createSessionRefresher({ store: out, client, now: () => NOW }).maybeRefresh();

    const { store } = await signedIn(token(2 * DAY, 28 * DAY));
    store.setState({ signingOut: true });
    await createSessionRefresher({ store, client, now: () => NOW }).maybeRefresh();

    expect(request).not.toHaveBeenCalled();
  });

  it('동시에 여러 번 불러도 요청은 하나다', async () => {
    const fresh = token(0, 30 * DAY);
    const { store } = await signedIn(token(2 * DAY, 28 * DAY));
    let release: (v: unknown) => void = () => {};
    const { client, request } = fakeClient(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const refresher = createSessionRefresher({ store, client, now: () => NOW });

    const a = refresher.maybeRefresh();
    const b = refresher.maybeRefresh();
    release({ access_token: fresh });
    await Promise.all([a, b]);

    expect(request).toHaveBeenCalledTimes(1);
    expect(store.getState().token).toBe(fresh);
  });

  it('실패해도 한 시간 안에는 다시 시도하지 않는다', async () => {
    const { store } = await signedIn(token(2 * DAY, 28 * DAY));
    const { client, request } = fakeClient(async () => {
      throw new ApiRequestError(404, 'Not Found');
    });
    let now = NOW;
    const refresher = createSessionRefresher({ store, client, now: () => now });

    await refresher.maybeRefresh();
    now += MIN_ATTEMPT_INTERVAL_MS - 1;
    await refresher.maybeRefresh();
    expect(request).toHaveBeenCalledTimes(1);

    now += 1;
    await refresher.maybeRefresh();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['구 서버 404', new ApiRequestError(404, 'Not Found')],
    ['구 서버 405', new ApiRequestError(405, 'Method Not Allowed')],
    ['시간 초과', new ApiRequestError(0, 'request timed out')],
    ['망 끊김', new TypeError('Network request failed')],
  ])('%s 는 조용히 넘어가고 옛 토큰을 그대로 쓴다', async (_label, error) => {
    const old = token(2 * DAY, 28 * DAY);
    const { store } = await signedIn(old);
    const { client } = fakeClient(async () => {
      throw error;
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(
        createSessionRefresher({ store, client, now: () => NOW }).maybeRefresh(),
      ).resolves.toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
    expect(store.getState().token).toBe(old);
    expect(store.getState().status).toBe('authenticated');
  });

  it('401 은 전역 핸들러로 간다 — 요청에 붙였던 토큰과 함께', async () => {
    const old = token(30 * DAY + HOUR, -HOUR);
    const { store } = await signedIn(old);
    const onUnauthorized = jest.fn();
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      json: async () => ({ detail: 'Token expired' }),
    }) as unknown as typeof fetch;
    const client = createApiClient({
      baseUrl: 'https://example.test',
      getToken: () => store.getState().token,
      onUnauthorized,
    });

    await expect(
      createSessionRefresher({ store, client, now: () => NOW }).maybeRefresh(),
    ).resolves.toBeUndefined();

    expect(onUnauthorized).toHaveBeenCalledWith('Token expired', old);
  });

  it('요청이 도는 사이 로그아웃했으면 새 토큰을 끼우지 않는다', async () => {
    const { store, storage } = await signedIn(token(2 * DAY, 28 * DAY));
    let release: (v: unknown) => void = () => {};
    const { client } = fakeClient(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );

    const pending = createSessionRefresher({ store, client, now: () => NOW }).maybeRefresh();
    await store.getState().signOut();
    release({ access_token: token(0, 30 * DAY) });
    await pending;

    expect(store.getState().token).toBeNull();
    expect(storage.value).toBeNull();
  });

  it('읽을 수 없는 토큰이면 요청하지 않는다', async () => {
    const { store } = await signedIn('tok-1');
    const { client, request } = fakeClient(async () => ({ access_token: 'x' }));

    await createSessionRefresher({ store, client, now: () => NOW }).maybeRefresh();

    expect(request).not.toHaveBeenCalled();
  });
});
