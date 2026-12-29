/**
 * 단일 세션 정책(2026-09-08) — 다른 기기에서 로그인하면 이 기기가 로그아웃된다.
 *
 * 서버는 `users.session_epoch` 를 올려 이전 토큰을 무효화하고, 그 401 의 detail 에
 * `session superseded` 를 싣는다. 앱은 그걸 **만료와 구분해서** 사용자에게 이유를
 * 보여 줘야 한다 — 아무 설명 없이 로그인 화면으로 튕기면 고장으로 읽힌다.
 *
 * `wireAuthClient` 가 client.ts 싱글턴에 꽂는 **실제 핸들러**를 붙잡아 태운다.
 * 매핑을 테스트에서 다시 쓰면 배선이 끊겨도 초록으로 남는다.
 */
import { SESSION_SUPERSEDED_DETAIL, TOKEN_EXPIRED_DETAIL } from '@/api/client';
import {
  AUTH_STATUS,
  ACCOUNT_GONE_MESSAGE,
  SESSION_SUPERSEDED_MESSAGE,
  forceSignOut,
  wireSignOutCleanup,
  createAuthStore,
  wireAuthClient,
  type PersistedSession,
  type SessionStorage,
} from '@/store/auth';

let captured: ((detail: string, token?: string) => void) | null = null;
let capturedAccountGone: (() => void) | null = null;

const mockShowAccountGoneNotice = jest.fn();
const mockShowSessionExpiredNotice = jest.fn();
const mockShowSessionSupersededNotice = jest.fn();
jest.mock('@/features/auth/forced-logout-notice', () => ({
  showAccountGoneNotice: () => mockShowAccountGoneNotice(),
  showSessionExpiredNotice: () => mockShowSessionExpiredNotice(),
  showSessionSupersededNotice: () => mockShowSessionSupersededNotice(),
}));

jest.mock('@/api/client', () => ({
  SESSION_SUPERSEDED_DETAIL: 'session superseded',
  TOKEN_EXPIRED_DETAIL: 'Token expired',
  setAuthTokenGetter: jest.fn(),
  setUnauthorizedHandler: (handler: (detail: string, token?: string) => void) => {
    captured = handler;
  },
  // `wireAuthClient` 가 부르는 것은 전부 여기 있어야 한다 — 하나라도 빠지면
  // "is not a function" 으로 이 스위트 전체가 죽는다(2026-09-13에 실제로 그랬다).
  setAccountGoneHandler: (handler: () => void) => {
    capturedAccountGone = handler;
  },
}));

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

const SESSION: PersistedSession = { token: 'tok-1', username: 'alice', nickname: 'Alice' };

async function signedInStore() {
  const store = createAuthStore(new MemStorage());
  await store.getState().authenticated(SESSION);
  wireAuthClient(store);
  return store;
}

/** signOut 은 async 라 핸들러가 던진 뒤 마이크로태스크를 비워야 상태가 확정된다. */
async function settle() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe('단일 세션 · 강제 로그아웃', () => {
  beforeEach(() => {
    captured = null;
    capturedAccountGone = null;
  });

  // 이 문자열은 서버와의 **wire 계약**이다 (서버: api/deps.py::SESSION_SUPERSEDED_DETAIL,
  // 그쪽 테스트는 tests/integration/test_single_session.py). 위 jest.mock 이 값을
  // 하드코딩하므로, 진짜 상수가 바뀌면 여기서 잡힌다 — 안 그러면 앱만 조용히 어긋나
  // 강제 로그아웃이 평범한 만료로 보인다.
  it('wire 상수가 서버와 약속한 문자열 그대로다', () => {
    const actual = jest.requireActual<typeof import('@/api/client')>('@/api/client');
    expect(actual.SESSION_SUPERSEDED_DETAIL).toBe('session superseded');
    // 서버: api/deps.py::verify_token — 만료 안내창이 이 문자열로 고른다.
    expect(actual.TOKEN_EXPIRED_DETAIL).toBe('Token expired');
  });

  it('session superseded 401 은 사유를 남기고 로그아웃한다', async () => {
    const store = await signedInStore();
    expect(captured).not.toBeNull();

    captured!(SESSION_SUPERSEDED_DETAIL);
    await settle();

    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
    expect(store.getState().token).toBeNull();
    expect(store.getState().error).toBe(SESSION_SUPERSEDED_MESSAGE);
  });

  it('평범한 만료는 같은 401 이라도 사유를 남기지 않는다', async () => {
    const store = await signedInStore();

    captured!('Token expired');
    await settle();

    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
    // 로그인 화면에 "다른 기기에서…" 가 뜨면 안 된다 — 사건이 다르다.
    expect(store.getState().error).toBeNull();
  });
});

describe('서버에 계정이 없을 때', () => {
  beforeEach(() => {
    captured = null;
    capturedAccountGone = null;
  });

  it('로그아웃하고 사유를 남긴다 — 로컬 정리는 signOut 이 함께 태운다', async () => {
    const store = await signedInStore();
    expect(capturedAccountGone).not.toBeNull();

    capturedAccountGone?.();
    await settle();

    const state = store.getState();
    expect(state.status).toBe('unauthenticated');
    expect(state.token).toBeNull();
    expect(state.username).toBe('');
    // 사유가 없으면 사용자는 자기가 뭘 잘못했나 싶어 다시 로그인해 보는데, 그 계정은
    // 이제 없으므로 실패한다.
    expect(state.error).toBe(ACCOUNT_GONE_MESSAGE);
  });

  it('로그아웃하자마자 안내창을 한 번만 띄운다 — 404 가 여러 번 와도', async () => {
    mockShowAccountGoneNotice.mockClear();
    await signedInStore();

    capturedAccountGone?.();
    capturedAccountGone?.();
    await settle();
    capturedAccountGone?.();
    await settle();

    expect(mockShowAccountGoneNotice).toHaveBeenCalledTimes(1);
  });

  it('세션 만료와 다른 문구를 쓴다 — 같은 로그아웃이지만 원인이 다르다', () => {
    expect(ACCOUNT_GONE_MESSAGE).not.toBe(SESSION_SUPERSEDED_MESSAGE);
  });
});

describe('signOut · signingOut 플래그', () => {
  afterEach(() => {
    // 다른 스위트에 정리 콜백이 새지 않게 되돌린다.
    wireSignOutCleanup(async () => {});
  });

  it('정리가 도는 동안 true 이고 아이디·토큰은 아직 이전 계정 — 세션을 비우는 set 에서 함께 내려간다', async () => {
    const store = createAuthStore(new MemStorage());
    await store.getState().authenticated(SESSION);
    expect(store.getState().signingOut).toBe(false);

    // 정리 콜백 안에서 관찰: 이 시점에 크립토 reset 이 일어나고, 그 렌더에서 부트스트랩이
    // 다시 돌면 아이디·토큰이 아직 alice 의 것이라 alice 를 다시 등록해 버린다.
    // `signingOut` 이 그 창을 막는 신호다.
    let seen: { signingOut: boolean; username: string; token: string | null } | null = null;
    wireSignOutCleanup(async () => {
      const s = store.getState();
      seen = { signingOut: s.signingOut, username: s.username, token: s.token };
    });

    await store.getState().signOut();

    expect(seen).toEqual({ signingOut: true, username: 'alice', token: 'tok-1' });
    const after = store.getState();
    expect(after.signingOut).toBe(false);
    expect(after.username).toBe('');
    expect(after.token).toBeNull();
    expect(after.status).toBe(AUTH_STATUS.unauthenticated);
  });

  it('정리 콜백이 던져도 플래그는 내려간다 — 안 그러면 부트스트랩이 영영 멈춘다', async () => {
    const store = createAuthStore(new MemStorage());
    await store.getState().authenticated(SESSION);
    wireSignOutCleanup(async () => {
      throw new Error('cleanup exploded');
    });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await store.getState().signOut();
    } finally {
      warnSpy.mockRestore();
    }
    expect(store.getState().signingOut).toBe(false);
    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
  });
});

describe('401 처리 · 지금 세션의 401 만 · 한 번만 (2026-10-27)', () => {
  let cleanupRuns = 0;
  beforeEach(() => {
    captured = null;
    capturedAccountGone = null;
    cleanupRuns = 0;
    mockShowSessionExpiredNotice.mockClear();
    mockShowSessionSupersededNotice.mockClear();
    wireSignOutCleanup(async () => {
      cleanupRuns += 1;
    });
  });
  afterEach(() => {
    wireSignOutCleanup(async () => {});
  });

  it('같은 순간 401 이 여러 개 와도 로그아웃 정리는 한 번이다', async () => {
    const store = await signedInStore();

    captured!(TOKEN_EXPIRED_DETAIL, 'tok-1');
    captured!(TOKEN_EXPIRED_DETAIL, 'tok-1');
    captured!(TOKEN_EXPIRED_DETAIL, 'tok-1');
    await settle();
    captured!(TOKEN_EXPIRED_DETAIL, 'tok-1');
    await settle();

    expect(cleanupRuns).toBe(1);
    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
  });

  it('만료 401 은 만료 안내창을 한 번만 띄운다', async () => {
    await signedInStore();

    captured!(TOKEN_EXPIRED_DETAIL, 'tok-1');
    captured!(TOKEN_EXPIRED_DETAIL, 'tok-1');
    await settle();

    expect(mockShowSessionExpiredNotice).toHaveBeenCalledTimes(1);
    expect(mockShowSessionSupersededNotice).not.toHaveBeenCalled();
  });

  it('다른 기기 로그인 401 은 그 안내창을 한 번만 띄운다', async () => {
    await signedInStore();

    captured!(SESSION_SUPERSEDED_DETAIL, 'tok-1');
    captured!(SESSION_SUPERSEDED_DETAIL, 'tok-1');
    await settle();

    expect(mockShowSessionSupersededNotice).toHaveBeenCalledTimes(1);
    expect(mockShowSessionExpiredNotice).not.toHaveBeenCalled();
  });

  it('WS 프레임과 401 이 함께 와도 안내창 · 정리는 한 번이다', async () => {
    const store = await signedInStore();

    forceSignOut(store, 'superseded'); // WS session_superseded
    captured!(SESSION_SUPERSEDED_DETAIL, 'tok-1');
    await settle();

    expect(cleanupRuns).toBe(1);
    expect(mockShowSessionSupersededNotice).toHaveBeenCalledTimes(1);
    expect(store.getState().error).toBe(SESSION_SUPERSEDED_MESSAGE);
  });

  it('그 밖의 401(Invalid token)은 로그아웃하되 안내창은 없다', async () => {
    const store = await signedInStore();

    captured!('Invalid token', 'tok-1');
    await settle();

    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
    expect(mockShowSessionExpiredNotice).not.toHaveBeenCalled();
    expect(mockShowSessionSupersededNotice).not.toHaveBeenCalled();
  });

  it('요청에 붙였던 토큰이 지금 토큰과 다르면(그새 갱신) 무시한다', async () => {
    const store = await signedInStore();
    await store.getState().replaceToken('tok-1', 'tok-2');

    captured!(TOKEN_EXPIRED_DETAIL, 'tok-1');
    await settle();

    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
    expect(store.getState().token).toBe('tok-2');
    expect(cleanupRuns).toBe(0);
    expect(mockShowSessionExpiredNotice).not.toHaveBeenCalled();

    // 지금 토큰의 401 은 평소처럼 로그아웃한다.
    captured!(TOKEN_EXPIRED_DETAIL, 'tok-2');
    await settle();
    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
  });

  it('토큰을 안 넘기는 호출(옛 서명)은 예전처럼 처리한다', async () => {
    const store = await signedInStore();

    captured!(TOKEN_EXPIRED_DETAIL);
    await settle();

    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
  });

  it('로그인 상태가 아니면 무시한다', async () => {
    const store = createAuthStore(new MemStorage());
    wireAuthClient(store);

    captured!(TOKEN_EXPIRED_DETAIL, 'tok-1');
    await settle();

    expect(cleanupRuns).toBe(0);
    expect(mockShowSessionExpiredNotice).not.toHaveBeenCalled();
  });

  it('로그아웃 중이면 무시한다', async () => {
    const store = await signedInStore();
    store.setState({ signingOut: true });

    captured!(TOKEN_EXPIRED_DETAIL, 'tok-1');
    await settle();

    expect(cleanupRuns).toBe(0);
    expect(store.getState().token).toBe('tok-1');
  });
});
