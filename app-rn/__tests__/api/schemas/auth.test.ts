import {
  authSessionResponseSchema,
  phoneAuthRequestResponseSchema,
  phoneAuthVerifyResponseSchema,
  phoneSignupResponseSchema,
} from '@/api/schemas/auth';

import authSessionFixture from '../fixtures/rest/auth_session.json';
import phoneLoggedInFixture from '../fixtures/rest/auth_phone_logged_in.json';
import phoneSignupRequiredFixture from '../fixtures/rest/auth_phone_signup_required.json';

describe('authSessionResponseSchema', () => {
  it('1. parses the real /login payload preserving types', () => {
    const parsed = authSessionResponseSchema.parse(authSessionFixture);
    expect(parsed.token_type).toBe('bearer');
    expect(parsed.expires_in_minutes).toBe(43200);
    expect(typeof parsed.expires_in_minutes).toBe('number');
  });

  it('2. accepts a minimal payload (all fields nullish / absent)', () => {
    const parsed = authSessionResponseSchema.parse({});
    expect(parsed.access_token).toBeUndefined();
  });

  it('3. tolerates and strips unknown keys', () => {
    const parsed = authSessionResponseSchema.parse({ ...authSessionFixture, scope: 'all' });
    expect(parsed).not.toHaveProperty('scope');
  });

  it('4. rejects a mistyped field (expires_in_minutes as string)', () => {
    expect(() => authSessionResponseSchema.parse({ expires_in_minutes: 'soon' })).toThrow();
  });
});

describe('phoneAuthRequestResponseSchema (POST /auth/phone/request)', () => {
  it('dev_code 가 있으면 읽고, 없어도(운영) 통과한다', () => {
    const withCode = phoneAuthRequestResponseSchema.parse({
      status: 'SENT',
      expires_in_sec: 180,
      dev_code: '123456',
    });
    expect(withCode.dev_code).toBe('123456');
    const liveLike = phoneAuthRequestResponseSchema.parse({ status: 'SENT', expires_in_sec: 180 });
    expect(liveLike.dev_code).toBeUndefined();
    expect(
      phoneAuthRequestResponseSchema.parse({ status: 'SENT', expires_in_sec: 180, dev_code: null })
        .dev_code,
    ).toBeNull();
  });

  it('status · expires_in_sec 는 필수다', () => {
    expect(() => phoneAuthRequestResponseSchema.parse({ status: 'SENT' })).toThrow();
    expect(() => phoneAuthRequestResponseSchema.parse({ expires_in_sec: 180 })).toThrow();
  });
});

describe('phoneAuthVerifyResponseSchema (POST /auth/phone/verify)', () => {
  it('LOGGED_IN — 세션 필드(canonical username · nickname · handle)를 읽는다', () => {
    const parsed = phoneAuthVerifyResponseSchema.parse(phoneLoggedInFixture);
    expect(parsed.status).toBe('LOGGED_IN');
    expect(parsed.access_token).toMatch(/^eyJ/);
    expect(parsed.username).toBe('uxe99po2s1p6x');
    expect(parsed.nickname).toBe('Alice');
    expect(parsed.handle).toBe('user_vrp47j');
    expect(parsed.signup_ticket).toBeUndefined();
  });

  it('SIGNUP_REQUIRED — 가입 티켓 · 수명 · 추천 @아이디를 읽는다', () => {
    const parsed = phoneAuthVerifyResponseSchema.parse(phoneSignupRequiredFixture);
    expect(parsed.status).toBe('SIGNUP_REQUIRED');
    expect(parsed.signup_ticket).toBe('stk-3f9a2c');
    expect(parsed.expires_in_sec).toBe(600);
    expect(parsed.suggested_handle).toBe('user_k2m9qa');
    expect(parsed.access_token).toBeUndefined();
  });

  it('status 말고는 전부 비어도 된다 — 모양이 조금 달라도 ZodError(= 네트워크 오류 안내)가 아니다', () => {
    const parsed = phoneAuthVerifyResponseSchema.parse({
      status: 'LOGGED_IN',
      username: null,
      nickname: null,
      handle: null,
      suggested_handle: null,
    });
    expect(parsed.username).toBeNull();
    expect(phoneAuthVerifyResponseSchema.parse({ status: 'X' }).status).toBe('X');
  });

  it('status 가 없으면 거부한다 — 두 결과를 가를 근거가 없다', () => {
    expect(() => phoneAuthVerifyResponseSchema.parse({ access_token: 'tok' })).toThrow();
  });

  it('알 수 없는 키는 버린다', () => {
    const parsed = phoneAuthVerifyResponseSchema.parse({ ...phoneLoggedInFixture, scope: 'all' });
    expect(parsed).not.toHaveProperty('scope');
  });
});

describe('phoneSignupResponseSchema (POST /auth/phone/signup)', () => {
  it('CREATED 응답의 세션 필드를 읽는다 (verify 와 같은 스키마)', () => {
    const parsed = phoneSignupResponseSchema.parse({
      status: 'CREATED',
      access_token: 'tok',
      token_type: 'bearer',
      expires_in_minutes: 43200,
      username: 'u1a2b3c4d5e6f',
      nickname: '이상원',
      handle: 'user_a7b3k9',
    });
    expect(parsed.status).toBe('CREATED');
    expect(parsed.username).toBe('u1a2b3c4d5e6f');
    expect(parsed.handle).toBe('user_a7b3k9');
    expect(phoneSignupResponseSchema).toBe(phoneAuthVerifyResponseSchema);
  });
});
