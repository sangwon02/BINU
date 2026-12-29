import { ApiRequestError, type RequestOptions } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import {
  ACCOUNT_SWITCH_CANCELLED,
  INCOMPLETE_AUTH_RESPONSE,
  phoneAuthRequestCodeAction,
  phoneAuthVerifyAction,
  phoneSignupAction,
  type AuthClient,
} from '@/features/auth/auth-actions';
import {
  AUTH_STATUS,
  createAuthStore,
  type AuthStore,
  type LocalDataOwnerStorage,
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

class MemOwner implements LocalDataOwnerStorage {
  constructor(public value: string | null) {}
  async load(): Promise<string | null> {
    return this.value;
  }
  async save(username: string): Promise<void> {
    this.value = username;
  }
}

type Handler = () => Promise<unknown>;

interface RecordedCall {
  path: string;
  method: string | undefined;
  body: unknown;
  auth: boolean | undefined;
  headers?: Record<string, string>;
}

/**
 * 액션이 넘긴 zod 스키마로 응답을 **실제로 파싱한다** — 서버 계약과 어긋난 스키마를
 * 붙였거나 스키마 배선을 빠뜨리면 여기서 터진다(현장에서는 런타임에야 드러난다).
 */
function fakeClient(handlers: Record<string, Handler>, calls: RecordedCall[]): AuthClient {
  return {
    async request<T>(path: string, options?: RequestOptions<T>): Promise<T> {
      calls.push({
        path,
        method: options?.method,
        body: options?.body,
        auth: options?.auth,
        ...(options?.headers && { headers: options.headers }),
      });
      const handler = handlers[path];
      if (!handler) throw new Error(`no handler for ${path}`);
      const payload = await handler();
      return (options?.schema ? options.schema.parse(payload) : payload) as T;
    },
  };
}

function setup(handlers: Record<string, Handler>, owner?: string | null) {
  const storage = new MemStorage();
  const ownerStorage = owner === undefined ? undefined : new MemOwner(owner);
  const store = createAuthStore(storage, ownerStorage);
  const calls: RecordedCall[] = [];
  const client = fakeClient(handlers, calls);
  return { storage, ownerStorage, store, client, calls };
}

/** 가입된 번호의 `/auth/phone/verify` 응답 — `/login/verify` 와 같은 세션 필드. */
function loggedIn(overrides: Record<string, unknown> = {}) {
  return {
    status: 'LOGGED_IN',
    access_token: 'tok-1',
    token_type: 'bearer',
    expires_in_minutes: 43200,
    username: 'uxe99po2s1p6x',
    nickname: 'Alice',
    handle: 'user_vrp47j',
    ...overrides,
  };
}

/** 처음 보는 번호의 `/auth/phone/verify` 응답. */
function signupRequired(overrides: Record<string, unknown> = {}) {
  return {
    status: 'SIGNUP_REQUIRED',
    signup_ticket: 'stk-1',
    expires_in_sec: 600,
    suggested_handle: 'user_k2m9qa',
    ...overrides,
  };
}

/** 세션 없음 · 번호가 username 자리에 들어간 적 없음 — 가입 전 단계의 스토어 모양. */
function expectNoSession(store: AuthStore) {
  expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
  expect(store.getState().token).toBeNull();
}

describe('phoneAuthRequestCodeAction', () => {
  it('정규화한 번호를 public 으로 보내고 dev_code · 수명을 돌려준다', async () => {
    const { client, calls, store } = setup({
      [endpoints.phoneAuthRequest]: async () => ({
        status: 'SENT',
        expires_in_sec: 180,
        dev_code: '123456',
      }),
    });
    const res = await phoneAuthRequestCodeAction({ client }, ' 010-9603-4732 ');
    expect(res).toEqual({ devCode: '123456', expiresInSec: 180 });
    expect(calls[0]).toEqual({
      path: '/auth/phone/request',
      method: 'POST',
      auth: false,
      body: { phone: '01096034732' },
    });
    // 발송은 세션과 무관하다 — 스토어를 건드리면 안 된다.
    expect(store.getState().status).toBe(AUTH_STATUS.unauthenticated);
    expect(store.getState().username).toBe('');
  });

  it('이 기기 ID 를 X-Binu-Device 로 싣는다 — 서버가 기기당 하루 3건으로 센다 (2026-11-03)', async () => {
    const { client, calls } = setup({
      [endpoints.phoneAuthRequest]: async () => ({ status: 'SENT', expires_in_sec: 180 }),
    });
    await phoneAuthRequestCodeAction({ client, deviceId: async () => 'dev-123' }, '01096034732');
    expect(calls[0]?.headers).toEqual({ 'X-Binu-Device': 'dev-123' });
  });

  it('기기 ID 를 못 읽어도 보낸다 — 헤더 없이', async () => {
    const { client, calls } = setup({
      [endpoints.phoneAuthRequest]: async () => ({ status: 'SENT', expires_in_sec: 180 }),
    });
    await phoneAuthRequestCodeAction(
      {
        client,
        deviceId: async () => {
          throw new Error('keychain');
        },
      },
      '01096034732',
    );
    expect(calls[0]?.headers).toBeUndefined();
  });

  it('운영(dev_code 없음)이면 devCode 를 싣지 않는다', async () => {
    const { client } = setup({
      [endpoints.phoneAuthRequest]: async () => ({ status: 'SENT', expires_in_sec: 180 }),
    });
    const res = await phoneAuthRequestCodeAction({ client }, '01096034732');
    expect(res).toEqual({ expiresInSec: 180 });
    expect(res).not.toHaveProperty('devCode');
  });

  it('구 서버(404 Not Found)와 쿨다운(429)은 화면이 가르도록 그대로 throw 한다', async () => {
    const old = setup({
      [endpoints.phoneAuthRequest]: async () => {
        throw new ApiRequestError(404, 'Not Found');
      },
    });
    await expect(
      phoneAuthRequestCodeAction({ client: old.client }, '01096034732'),
    ).rejects.toMatchObject({ status: 404, detail: 'Not Found' });

    const cooldown = setup({
      [endpoints.phoneAuthRequest]: async () => {
        throw new ApiRequestError(429, 'resend available in 42s');
      },
    });
    await expect(
      phoneAuthRequestCodeAction({ client: cooldown.client }, '01096034732'),
    ).rejects.toMatchObject({ status: 429 });
  });
});

describe('phoneAuthVerifyAction · 가입된 번호', () => {
  it('서버가 준 canonical username · nickname · handle 로 세션을 연다', async () => {
    const { store, storage, client, calls } = setup({
      [endpoints.phoneAuthVerify]: async () => loggedIn(),
    });
    const outcome = await phoneAuthVerifyAction({ client, store }, '010-9603-4732', ' 123456 ');
    expect(outcome).toEqual({ kind: 'signedIn' });
    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
    expect(store.getState().token).toBe('tok-1');
    expect(store.getState().username).toBe('uxe99po2s1p6x');
    expect(store.getState().nickname).toBe('Alice');
    expect(store.getState().handle).toBe('user_vrp47j');
    expect(storage.value).toEqual({
      token: 'tok-1',
      username: 'uxe99po2s1p6x',
      nickname: 'Alice',
      handle: 'user_vrp47j',
    });
    expect(calls).toEqual([
      {
        path: '/auth/phone/verify',
        method: 'POST',
        auth: false,
        body: { phone: '01096034732', code: '123456' },
      },
    ]);
  });

  it('요청 중에도 전화번호를 username 자리에 넣지 않는다 (beginAuth 를 부르지 않는다)', async () => {
    // 비밀번호 로그인은 1단계에서 번호를 username 에 넣었다 — username 만 보는 effect 들이
    // 그 값으로 돌았고, 번호가 user_id 로 등록된 사고가 있었다(crypto-user-id.ts).
    let seen: { username: string; status: string } | null = null;
    const { store, client } = setup({
      [endpoints.phoneAuthVerify]: async () => {
        seen = { username: store.getState().username, status: store.getState().status };
        return loggedIn();
      },
    });
    await phoneAuthVerifyAction({ client, store }, '01096034732', '123456');
    expect(seen).toEqual({ username: '', status: AUTH_STATUS.unauthenticated });
  });

  it('구 계정(nickname 없음)은 예전 로그인처럼 아이디로 폴백한다', async () => {
    const { store, client } = setup({
      [endpoints.phoneAuthVerify]: async () => loggedIn({ nickname: null, handle: null }),
    });
    await phoneAuthVerifyAction({ client, store }, '01096034732', '123456');
    expect(store.getState().nickname).toBe('uxe99po2s1p6x');
    expect(store.getState().handle).toBe('');
  });

  it('username 이 없으면 실패다 — 번호로 폴백하지 않는다', async () => {
    const { store, storage, client } = setup({
      [endpoints.phoneAuthVerify]: async () => loggedIn({ username: null }),
    });
    const outcome = await phoneAuthVerifyAction({ client, store }, '01096034732', '123456');
    expect(outcome).toEqual({ kind: 'cancelled' });
    expectNoSession(store);
    expect(storage.value).toBeNull();
    expect(store.getState().username).toBe('');
    expect(store.getState().error).toBe(INCOMPLETE_AUTH_RESPONSE);
  });

  it('토큰이 없으면 세션을 열지 않고 사유를 남긴다', async () => {
    const { store, client } = setup({
      [endpoints.phoneAuthVerify]: async () => loggedIn({ access_token: '  ' }),
    });
    const outcome = await phoneAuthVerifyAction({ client, store }, '01096034732', '123456');
    expect(outcome).toEqual({ kind: 'cancelled' });
    expectNoSession(store);
    expect(store.getState().error?.toLowerCase()).toContain('access token');
  });

  it('코드 오류는 throw 한다 — 화면이 인증번호 칸에 붙인다 · 스토어는 그대로', async () => {
    const { store, client } = setup({
      [endpoints.phoneAuthVerify]: async () => {
        throw new ApiRequestError(400, 'code mismatch');
      },
    });
    await expect(
      phoneAuthVerifyAction({ client, store }, '01096034732', '000000'),
    ).rejects.toMatchObject({ status: 400, detail: 'code mismatch' });
    expectNoSession(store);
    expect(store.getState().error).toBeNull();
  });
});

describe('phoneAuthVerifyAction · 처음 보는 번호', () => {
  it('가입 티켓과 추천 @아이디를 돌려주고 스토어는 건드리지 않는다', async () => {
    const { store, storage, client } = setup({
      [endpoints.phoneAuthVerify]: async () => signupRequired(),
    });
    const outcome = await phoneAuthVerifyAction({ client, store }, '01096034732', '123456');
    expect(outcome).toEqual({
      kind: 'signupRequired',
      ticket: 'stk-1',
      suggestedHandle: 'user_k2m9qa',
    });
    expectNoSession(store);
    expect(storage.value).toBeNull();
    expect(store.getState().username).toBe('');
    expect(store.getState().error).toBeNull();
  });

  it('추천이 없으면 null · status 대소문자는 가리지 않는다', async () => {
    const { store, client } = setup({
      [endpoints.phoneAuthVerify]: async () =>
        signupRequired({ status: 'signup_required', suggested_handle: undefined }),
    });
    expect(await phoneAuthVerifyAction({ client, store }, '01096034732', '123456')).toEqual({
      kind: 'signupRequired',
      ticket: 'stk-1',
      suggestedHandle: null,
    });
  });

  it('티켓이 비어 있으면 가입 화면으로 보내지 않는다 (실패로 남긴다)', async () => {
    const { store, client } = setup({
      [endpoints.phoneAuthVerify]: async () => signupRequired({ signup_ticket: '' }),
    });
    const outcome = await phoneAuthVerifyAction({ client, store }, '01096034732', '123456');
    expect(outcome).toEqual({ kind: 'cancelled' });
    expect(store.getState().error).toBe(INCOMPLETE_AUTH_RESPONSE);
  });
});

describe('phoneAuthVerifyAction · 다른 계정이면 세션을 열기 전에 묻는다 (2026-10-23)', () => {
  const handlers = { [endpoints.phoneAuthVerify]: async () => loggedIn({ username: 'bob' }) };

  it('취소하면 로그인하지 않고 이 기기의 주인도 그대로다', async () => {
    const { store, storage, ownerStorage, client } = setup(handlers, 'alice');
    const confirm = jest.fn(async () => false);
    const outcome = await phoneAuthVerifyAction(
      { client, store, confirmAccountSwitch: confirm },
      '01096034732',
      '123456',
    );
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ kind: 'cancelled' });
    expectNoSession(store);
    expect(store.getState().error).toBe(ACCOUNT_SWITCH_CANCELLED);
    expect(storage.value).toBeNull();
    expect(ownerStorage?.value).toBe('alice');
  });

  it('계속하면 로그인한다', async () => {
    const { store, client } = setup(handlers, 'alice');
    const confirm = jest.fn(async () => true);
    const outcome = await phoneAuthVerifyAction(
      { client, store, confirmAccountSwitch: confirm },
      '01096034732',
      '123456',
    );
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ kind: 'signedIn' });
    expect(store.getState().username).toBe('bob');
  });

  it('같은 계정(대소문자만 다름)이면 묻지 않는다', async () => {
    const { store, client } = setup(handlers, 'Bob');
    const confirm = jest.fn(async () => false);
    expect(
      await phoneAuthVerifyAction(
        { client, store, confirmAccountSwitch: confirm },
        '01096034732',
        '123456',
      ),
    ).toEqual({ kind: 'signedIn' });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('처음 설치(주인 기록 없음)면 지울 대화가 없어 묻지 않는다', async () => {
    const { store, client } = setup(handlers, null);
    const confirm = jest.fn(async () => false);
    expect(
      await phoneAuthVerifyAction(
        { client, store, confirmAccountSwitch: confirm },
        '01096034732',
        '123456',
      ),
    ).toEqual({ kind: 'signedIn' });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('확인창이 실패하면 지우지 않는 쪽(로그인 안 함)으로 간다', async () => {
    const { store, client } = setup(handlers, 'alice');
    const confirm = jest.fn(async () => {
      throw new Error('alert unavailable');
    });
    expect(
      await phoneAuthVerifyAction(
        { client, store, confirmAccountSwitch: confirm },
        '01096034732',
        '123456',
      ),
    ).toEqual({ kind: 'cancelled' });
    expectNoSession(store);
  });

  it('가입 티켓을 받는 경우엔 묻지 않는다 — 아직 계정이 없다', async () => {
    const { store, client } = setup(
      { [endpoints.phoneAuthVerify]: async () => signupRequired() },
      'alice',
    );
    const confirm = jest.fn(async () => false);
    await phoneAuthVerifyAction(
      { client, store, confirmAccountSwitch: confirm },
      '01096034732',
      '123456',
    );
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('phoneSignupAction', () => {
  function created(overrides: Record<string, unknown> = {}) {
    return {
      status: 'CREATED',
      access_token: 'tok-2',
      token_type: 'bearer',
      expires_in_minutes: 43200,
      username: 'u1a2b3c4d5e6f',
      nickname: '이상원',
      handle: 'user_a7b3k9',
      ...overrides,
    };
  }

  it('CREATED → 서버가 만든 아이디로 바로 로그인한다 · 비밀번호를 보내지 않는다', async () => {
    const { store, storage, client, calls } = setup({
      [endpoints.phoneAuthSignup]: async () => created(),
    });
    const outcome = await phoneSignupAction(
      { client, store },
      { ticket: 'stk-1', nickname: '  이상원 ', termsAgreed: true },
    );
    expect(outcome).toEqual({ kind: 'signedIn' });
    expect(store.getState().status).toBe(AUTH_STATUS.authenticated);
    expect(store.getState().username).toBe('u1a2b3c4d5e6f');
    expect(store.getState().nickname).toBe('이상원');
    expect(store.getState().handle).toBe('user_a7b3k9');
    expect(storage.value?.token).toBe('tok-2');
    // 비우면 서버가 만든다 — handle 키 자체를 빼야 한다. 비밀번호 · 번호는 싣지 않는다.
    expect(calls).toEqual([
      {
        path: '/auth/phone/signup',
        method: 'POST',
        auth: false,
        body: { signup_ticket: 'stk-1', nickname: '이상원', terms_agreed: true },
      },
    ]);
  });

  it('입력한 @아이디는 다듬어 보낸다', async () => {
    const { store, client, calls } = setup({
      [endpoints.phoneAuthSignup]: async () => created({ handle: 'yswooseok' }),
    });
    await phoneSignupAction(
      { client, store },
      { ticket: 'stk-1', nickname: 'Alice', handle: ' yswooseok ', termsAgreed: true },
    );
    expect(calls[0].body).toEqual({
      signup_ticket: 'stk-1',
      nickname: 'Alice',
      handle: 'yswooseok',
      terms_agreed: true,
    });
  });

  it('공백뿐인 @아이디는 비운 것으로 본다', async () => {
    const { store, client, calls } = setup({
      [endpoints.phoneAuthSignup]: async () => created(),
    });
    await phoneSignupAction(
      { client, store },
      { ticket: 'stk-1', nickname: 'Alice', handle: '   ', termsAgreed: true },
    );
    expect(calls[0].body).not.toHaveProperty('handle');
  });

  it('약관 동의 여부를 그대로 전한다', async () => {
    const { store, client, calls } = setup({
      [endpoints.phoneAuthSignup]: async () => created(),
    });
    await phoneSignupAction(
      { client, store },
      { ticket: 'stk-1', nickname: 'Alice', termsAgreed: false },
    );
    expect(calls[0].body).toMatchObject({ terms_agreed: false });
  });

  it('서버가 nickname 을 안 주면 입력한 이름을 쓴다 — 아이디(난수)가 아니다', async () => {
    const { store, client } = setup({
      [endpoints.phoneAuthSignup]: async () => created({ nickname: null }),
    });
    await phoneSignupAction(
      { client, store },
      { ticket: 'stk-1', nickname: 'Alice', termsAgreed: true },
    );
    expect(store.getState().nickname).toBe('Alice');
  });

  it('LOGGED_IN(같은 번호 경합) 도 세션을 연다', async () => {
    const { store, client } = setup({
      [endpoints.phoneAuthSignup]: async () => loggedIn(),
    });
    const outcome = await phoneSignupAction(
      { client, store },
      { ticket: 'stk-1', nickname: 'Alice', termsAgreed: true },
    );
    expect(outcome).toEqual({ kind: 'signedIn' });
    expect(store.getState().username).toBe('uxe99po2s1p6x');
  });

  it.each([
    [409, 'handle already taken'],
    [404, 'invalid or expired ticket'],
    [400, '닉네임은 최대 30자입니다.'],
    [400, 'terms not agreed'],
  ])('%i %s 는 화면이 칸별로 나누도록 그대로 throw 한다', async (status, detail) => {
    const { store, client } = setup({
      [endpoints.phoneAuthSignup]: async () => {
        throw new ApiRequestError(status, detail);
      },
    });
    await expect(
      phoneSignupAction({ client, store }, { ticket: 'stk-1', nickname: 'A', termsAgreed: true }),
    ).rejects.toMatchObject({ status, detail });
    expectNoSession(store);
    expect(store.getState().error).toBeNull();
  });

  it('username 이 없으면 세션을 열지 않는다', async () => {
    const { store, client } = setup({
      [endpoints.phoneAuthSignup]: async () => created({ username: '' }),
    });
    const outcome = await phoneSignupAction(
      { client, store },
      { ticket: 'stk-1', nickname: 'Alice', termsAgreed: true },
    );
    expect(outcome).toEqual({ kind: 'cancelled' });
    expectNoSession(store);
    expect(store.getState().error).toBe(INCOMPLETE_AUTH_RESPONSE);
  });

  it('계정 전환 확인에서 취소하면 cancelled — 이 기기의 주인은 그대로다', async () => {
    const { store, ownerStorage, client } = setup(
      { [endpoints.phoneAuthSignup]: async () => created() },
      'alice',
    );
    const confirm = jest.fn(async () => false);
    const outcome = await phoneSignupAction(
      { client, store, confirmAccountSwitch: confirm },
      { ticket: 'stk-1', nickname: 'Alice', termsAgreed: true },
    );
    expect(outcome).toEqual({ kind: 'cancelled' });
    expect(store.getState().error).toBe(ACCOUNT_SWITCH_CANCELLED);
    expect(ownerStorage?.value).toBe('alice');
  });
});
