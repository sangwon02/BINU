/**
 * JWT payload 를 서명 검증 없이 읽기 (2026-10-27 · 토큰 갱신).
 *
 * 갱신 시점(`iat` · `exp`)과 "같은 로그인의 토큰인가"(`sub` · `ses`) 판단에만 쓴다. 형식이
 * 어긋나면 던지지 않고 null/false — 호출부가 예전 동작으로 돌아간다.
 */
import { decodeJwtPayload, isSameLoginSession, readJwtTimes } from '@/api/jwt-claims';

function b64url(text: string): string {
  return Buffer.from(text, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function jwt(payload: Record<string, unknown>): string {
  return `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(JSON.stringify(payload))}.sig`;
}

describe('decodeJwtPayload', () => {
  it('패딩이 빠진 base64url payload 를 읽는다', () => {
    // 길이를 바꿔 가며 패딩 0/1/2 글자 경우를 모두 지난다.
    for (const sub of ['a', 'ab', 'abc', 'abcd']) {
      expect(decodeJwtPayload(jwt({ sub, ses: 3 }))).toEqual({ sub, ses: 3 });
    }
  });

  it('- 와 _ 가 들어간 payload 도 읽는다', () => {
    // '?>' 같은 글자는 표준 base64 에서 + / 를 만든다 → base64url 에서는 - _ 다.
    const token = jwt({ sub: '??>>~~', iat: 1 });
    expect(token.split('.')[1]).toMatch(/[-_]/);
    expect(decodeJwtPayload(token)).toEqual({ sub: '??>>~~', iat: 1 });
  });

  it('비ASCII 문자열도 읽는다', () => {
    expect(decodeJwtPayload(jwt({ sub: '비누' }))).toEqual({ sub: '비누' });
  });

  it.each([
    ['null', null],
    ['빈 문자열', ''],
    ['조각이 둘', 'a.b'],
    ['조각이 넷', 'a.b.c.d'],
    ['가운데가 비었다', 'a..c'],
    ['base64 가 아니다', 'a.!!!.c'],
    ['JSON 이 아니다', `a.${b64url('not json')}.c`],
    ['배열이다', `a.${b64url('[1,2]')}.c`],
    ['테스트용 가짜 토큰', 'tok-1'],
  ])('%s → null', (_label, token) => {
    expect(decodeJwtPayload(token)).toBeNull();
  });
});

describe('readJwtTimes', () => {
  it('초 단위 iat/exp 를 ms 로 돌려준다', () => {
    expect(readJwtTimes(jwt({ iat: 100, exp: 200 }))).toEqual({
      issuedAtMs: 100_000,
      expiresAtMs: 200_000,
    });
  });

  it('하나라도 없거나 숫자가 아니면 null', () => {
    expect(readJwtTimes(jwt({ exp: 200 }))).toBeNull();
    expect(readJwtTimes(jwt({ iat: 100 }))).toBeNull();
    expect(readJwtTimes(jwt({ iat: '100', exp: 200 }))).toBeNull();
    expect(readJwtTimes('garbage')).toBeNull();
  });
});

describe('isSameLoginSession', () => {
  const a1 = jwt({ sub: 'alice', ses: 2, iat: 1, exp: 10 });
  const a1Refreshed = jwt({ sub: 'alice', ses: 2, iat: 5, exp: 20 });

  it('같은 계정 · 같은 세대면 문자열이 달라도 같은 로그인이다 (갱신)', () => {
    expect(a1).not.toBe(a1Refreshed);
    expect(isSameLoginSession(a1, a1Refreshed)).toBe(true);
  });

  it('다시 로그인해 세대가 바뀌면 다른 로그인이다', () => {
    expect(isSameLoginSession(a1, jwt({ sub: 'alice', ses: 3, iat: 5, exp: 20 }))).toBe(false);
  });

  it('계정이 다르면 다른 로그인이다', () => {
    expect(isSameLoginSession(a1, jwt({ sub: 'bob', ses: 2, iat: 5, exp: 20 }))).toBe(false);
  });

  it('ses 가 없는 옛 토큰은 세대 0 으로 본다 (서버 규칙과 같다)', () => {
    expect(isSameLoginSession(jwt({ sub: 'alice' }), jwt({ sub: 'alice', ses: 0 }))).toBe(true);
    expect(isSameLoginSession(jwt({ sub: 'alice' }), jwt({ sub: 'alice', ses: 1 }))).toBe(false);
  });

  it('읽을 수 없거나 비어 있으면 다른 로그인으로 본다 — 예전 동작', () => {
    expect(isSameLoginSession('tok-1', 'tok-2')).toBe(false);
    expect(isSameLoginSession(a1, 'tok-2')).toBe(false);
    expect(isSameLoginSession(a1, null)).toBe(false);
    expect(isSameLoginSession(null, a1)).toBe(false);
    // sub 가 없으면 계정을 모른다.
    expect(isSameLoginSession(jwt({ ses: 1, iat: 1 }), jwt({ ses: 1, iat: 2 }))).toBe(false);
  });

  it('완전히 같은 값은 형식과 무관하게 같다', () => {
    expect(isSameLoginSession('tok-1', 'tok-1')).toBe(true);
    expect(isSameLoginSession(null, null)).toBe(true);
  });
});
