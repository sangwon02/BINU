import { ApiRequestError } from '@/api/client';
import { ACCOUNT_SWITCH_CANCELLED, INCOMPLETE_AUTH_RESPONSE } from '@/features/auth/auth-actions';
import {
  classifyPhoneSignupError,
  isValidPhoneNumber,
  loginNoticeMessage,
  normalizePhone,
  resolveAuthRedirect,
  signupTicketExpiredMessage,
} from '@/features/auth/validation';
import { useLanguageStore } from '@/features/i18n/language-store';
import { ACCOUNT_GONE_MESSAGE, AUTH_STATUS, SESSION_SUPERSEDED_MESSAGE } from '@/store/auth';

describe('auth validation', () => {
  it('normalizePhone strips non-digits and maps +82 → 0', () => {
    expect(normalizePhone('010-9603-4732')).toBe('01096034732');
    expect(normalizePhone('+82 10 9603 4732')).toBe('01096034732');
    expect(normalizePhone('821096034732')).toBe('01096034732');
  });

  it('isValidPhoneNumber accepts KR mobile, rejects others', () => {
    expect(isValidPhoneNumber('010-9603-4732')).toBe(true);
    expect(isValidPhoneNumber('+821096034732')).toBe(true);
    expect(isValidPhoneNumber('02-123-4567')).toBe(false);
    expect(isValidPhoneNumber('010123')).toBe(false);
    expect(isValidPhoneNumber('')).toBe(false);
  });

  it('미국을 고르면 +1 로 맞춘다 — 두 번 불러도 같고 0으로 시작하는 한국 번호는 받지 않는다', () => {
    for (const raw of ['4155550123', '(415) 555-0123', '1 415 555 0123', '+1 (415) 555-0123']) {
      expect(normalizePhone(raw, 'US')).toBe('+14155550123');
      expect(isValidPhoneNumber(raw, 'US')).toBe(true);
    }
    // 서버로 보내기 직전(auth-actions)에 나라 없이 한 번 더 부른다.
    expect(normalizePhone('+14155550123')).toBe('+14155550123');
    expect(isValidPhoneNumber('4155550123')).toBe(false);
    // '+45 85 55 01 23'(덴마크)에 +1 을 씌우면 남의 미국 번호가 된다.
    for (const raw of ['01096034732', '+45 85 55 01 23', '1155550123', '415555012', '']) {
      expect(isValidPhoneNumber(raw, 'US')).toBe(false);
    }
    // 나라 번호를 직접 적었으면 고른 나라보다 그 번호를 따른다 — 이 번호는 한국 문자로 간다.
    expect(normalizePhone('+82 10 9603 4732', 'US')).toBe('01096034732');
  });
});

describe('loginNoticeMessage (로그인 화면의 store.error)', () => {
  afterEach(() => useLanguageStore.setState({ language: 'en' }));

  it('강제 로그아웃 사유와 계정 전환 취소를 제 문구로 보여 준다', () => {
    expect(loginNoticeMessage(SESSION_SUPERSEDED_MESSAGE)).toBe(
      'You were signed out because this account signed in on another device.',
    );
    expect(loginNoticeMessage(ACCOUNT_GONE_MESSAGE)).toBe(
      "This account no longer exists on the server, so this device's data was cleared.",
    );
    expect(loginNoticeMessage(ACCOUNT_SWITCH_CANCELLED)).toBe(
      'Sign-in cancelled. The chats on this device were kept.',
    );
  });

  it('그 밖의 실패는 일반 실패 문구 — 비밀번호 오류로 떨어지지 않는다', () => {
    // 예전 매퍼의 기본값은 '아이디 또는 비밀번호가 올바르지 않습니다' 였다. 비밀번호가 없는
    // 화면에서 그 문구는 거짓말이다.
    for (const raw of [
      INCOMPLETE_AUTH_RESPONSE,
      'The server did not return an access token.',
      'something else',
    ]) {
      expect(loginNoticeMessage(raw)).toBe('Sign-in failed. Please try again in a moment.');
    }
  });

  it('한국어 표시', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(loginNoticeMessage(SESSION_SUPERSEDED_MESSAGE)).toBe(SESSION_SUPERSEDED_MESSAGE);
    expect(loginNoticeMessage(ACCOUNT_GONE_MESSAGE)).toBe(ACCOUNT_GONE_MESSAGE);
    expect(loginNoticeMessage(ACCOUNT_SWITCH_CANCELLED)).toBe(
      '로그인을 취소했어요. 이 기기의 대화는 그대로 있어요.',
    );
    expect(loginNoticeMessage('boom')).toBe('로그인하지 못했어요. 잠시 후 다시 시도해 주세요.');
    expect(loginNoticeMessage('boom')).not.toContain('비밀번호');
  });

  it('화면의 t 를 받으면 그걸로 고른다', () => {
    const t = jest.fn((_en: string, ko: string) => ko);
    expect(loginNoticeMessage(ACCOUNT_SWITCH_CANCELLED, t)).toBe(
      '로그인을 취소했어요. 이 기기의 대화는 그대로 있어요.',
    );
    expect(t).toHaveBeenCalledTimes(1);
  });
});

describe('classifyPhoneSignupError (POST /auth/phone/signup)', () => {
  afterEach(() => useLanguageStore.setState({ language: 'en' }));

  it('티켓 만료(404)는 번호 인증부터 다시 — expired', () => {
    const routing = classifyPhoneSignupError(new ApiRequestError(404, 'invalid or expired ticket'));
    expect(routing).toEqual({ target: 'expired', message: signupTicketExpiredMessage() });
    expect(routing.message).toBe('Verification timed out. Please verify your number again.');
  });

  it('아이디 중복(409)은 @아이디 칸으로 간다', () => {
    expect(classifyPhoneSignupError(new ApiRequestError(409, 'handle already taken'))).toEqual({
      target: 'handle',
      message: 'This ID is already taken.',
    });
  });

  it.each([
    'username 은 필수입니다.',
    '대문자는 사용할 수 없습니다. 영문 소문자만 허용됩니다.',
    'username 은 1~30자, 영문 소문자/숫자/마침표/언더스코어만 허용됩니다.',
    'username 은 마침표로 시작하거나 끝날 수 없습니다.',
    'username 은 마침표를 연속으로 사용할 수 없습니다.',
  ])('아이디 형식 400 "%s" 는 @아이디 칸으로 간다 (일반 토스트로 새지 않는다)', (detail) => {
    const routing = classifyPhoneSignupError(new ApiRequestError(400, detail));
    expect(routing.target).toBe('handle');
    expect(routing.message).toBe('1-30 characters: lowercase letters, numbers, ., _.');
  });

  it('이름 400 은 이름 칸으로 간다 — 빈 값 / 길이를 구분한다', () => {
    expect(classifyPhoneSignupError(new ApiRequestError(400, '닉네임은 필수입니다.'))).toEqual({
      target: 'name',
      message: 'Name is required.',
    });
    expect(classifyPhoneSignupError(new ApiRequestError(400, '닉네임은 최대 30자입니다.'))).toEqual(
      { target: 'name', message: 'Names can be up to 30 characters.' },
    );
  });

  it('약관 미동의 · 번호 중복 · 그 외는 토스트로 떨어진다', () => {
    expect(classifyPhoneSignupError(new ApiRequestError(400, 'terms not agreed'))).toEqual({
      target: 'toast',
      message: 'Please agree to the terms first.',
    });
    expect(
      classifyPhoneSignupError(new ApiRequestError(409, 'phone already registered')).target,
    ).toBe('toast');
    expect(classifyPhoneSignupError(new ApiRequestError(500, 'boom'))).toEqual({
      target: 'toast',
      message: 'Something went wrong. Please try again later.',
    });
  });

  it('네트워크 실패(ApiRequestError 아님)는 연결 안내 토스트', () => {
    expect(classifyPhoneSignupError(new TypeError('Network request failed'))).toEqual({
      target: 'toast',
      message: 'Check your internet connection and try again.',
    });
  });

  it('한국어 표시', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(
      classifyPhoneSignupError(new ApiRequestError(404, 'invalid or expired ticket')).message,
    ).toBe('인증 시간이 지났어요. 다시 인증해 주세요.');
    expect(classifyPhoneSignupError(new ApiRequestError(409, 'handle already taken')).message).toBe(
      '이미 사용 중인 아이디예요.',
    );
    expect(
      classifyPhoneSignupError(new ApiRequestError(400, '닉네임은 최대 30자입니다.')).message,
    ).toBe('이름은 30자까지 쓸 수 있어요.');
  });
});

describe('resolveAuthRedirect', () => {
  it('authenticated always goes to the app, regardless of onboarding', () => {
    expect(resolveAuthRedirect(AUTH_STATUS.authenticated, false)).toBe('/chats');
    expect(resolveAuthRedirect(AUTH_STATUS.authenticated, true)).toBe('/chats');
  });

  it('unauthenticated + first launch → onboarding; once seen → welcome', () => {
    expect(resolveAuthRedirect(AUTH_STATUS.unauthenticated, false)).toBe('/onboarding');
    expect(resolveAuthRedirect(AUTH_STATUS.unauthenticated, true)).toBe('/welcome');
    expect(resolveAuthRedirect(AUTH_STATUS.authenticating, false)).toBe('/onboarding');
    expect(resolveAuthRedirect(AUTH_STATUS.authenticating, true)).toBe('/welcome');
  });
});
