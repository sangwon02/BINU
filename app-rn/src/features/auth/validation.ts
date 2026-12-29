import { ApiRequestError } from '@/api/client';
import { translate, type Translate } from '@/features/i18n/language-store';
import { AUTH_STATUS, type AuthStatus } from '@/store/auth';

/**
 * Pure auth form/validation helpers. Kept free of React so they are
 * unit-testable without rendering.
 *
 * 비밀번호 로그인 · 아이디 찾기 · 비밀번호 재설정 화면의 판정/매퍼는 그 화면과 함께
 * 걷어냈다(2026-10-27 · 휴대폰 번호 + 인증번호 로그인으로 전환).
 */

/** 가입할 수 있는 나라 — 한국 번호는 '010…', 미국 번호는 '+1…' 꼴로 서버에 보낸다(2026-12-17). */
export const PHONE_COUNTRY = { kr: 'KR', us: 'US' } as const;
export type PhoneCountry = (typeof PHONE_COUNTRY)[keyof typeof PHONE_COUNTRY];

/**
 * 숫자만 남기고 +82 국가코드를 0 으로 정규화(서버 normalize_phone 과 동일 규칙). 미국을 골랐거나
 * 이미 '+1' 이 붙은 번호는 '+1…' 로 맞춘다 — 두 번 불러도 같다.
 */
export function normalizePhone(raw: string, country: PhoneCountry = PHONE_COUNTRY.kr): string {
  let digits = (raw ?? '').replace(/\D/g, '');
  const prefix = /^\+1?/.exec((raw ?? '').trim())?.[0];
  // 미국을 골라도 다른 나라 번호('+45 …')를 붙여 넣으면 +1 을 씌우지 않는다 — 남의 미국 번호가 된다.
  if (prefix === '+1' || (country === PHONE_COUNTRY.us && prefix === undefined)) {
    return `+1${digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits}`;
  }
  if (digits.startsWith('82')) digits = '0' + digits.slice(2);
  return digits;
}

/** 한국 휴대폰(010/011/016/017/018/019) 또는 미국 번호 형식. 입력은 정규화 후 검사. */
export function isValidPhoneNumber(raw: string, country: PhoneCountry = PHONE_COUNTRY.kr): boolean {
  return /^(01[016789]\d{7,8}|\+1[2-9]\d{2}[2-9]\d{6})$/.test(normalizePhone(raw, country));
}

/**
 * 로그인 화면이 그리는 `store.error` → 표시 문구 (2026-10-27).
 *
 * 휴대폰 로그인에서 store.error 로 오는 것은 이제 셋뿐이다: 강제 로그아웃 사유(스토어가 한국어
 * 원문을 넣는다 · `auth.ts` SESSION_SUPERSEDED_MESSAGE · ACCOUNT_GONE_MESSAGE), 계정 전환
 * 취소(`ACCOUNT_SWITCH_CANCELLED`), 서버 응답에 토큰/아이디가 없던 실패. 인증번호 오류는
 * 인증번호 칸에 붙으므로 여기로 오지 않는다.
 *
 * 예전 `loginErrorToKorean` 의 앞 분기를 그대로 옮기되, 맨 끝 기본값은 '아이디 또는 비밀번호가
 * 올바르지 않습니다' 가 아니다 — 비밀번호가 없는 화면에서 그 문구는 거짓말이다.
 * 렌더 중에 부르므로 화면의 `useT()` 를 받아 표시 언어가 바뀌면 같이 바뀐다.
 */
export function loginNoticeMessage(raw: string, t: Translate = translate): string {
  if (raw.includes('다른 기기에서 로그인')) {
    return t(
      'You were signed out because this account signed in on another device.',
      '다른 기기에서 로그인되어 이 기기는 로그아웃되었습니다.',
    );
  }
  if (raw.includes('계정을 찾을 수 없어')) {
    return t(
      "This account no longer exists on the server, so this device's data was cleared.",
      '서버에서 계정을 찾을 수 없어 이 기기의 데이터를 지웠습니다.',
    );
  }
  // 계정 전환 확인에서 취소 — 실패가 아니라 안내다(`ACCOUNT_SWITCH_CANCELLED`).
  if (raw.toLowerCase().includes('sign-in cancelled')) {
    return t(
      'Sign-in cancelled. The chats on this device were kept.',
      '로그인을 취소했어요. 이 기기의 대화는 그대로 있어요.',
    );
  }
  return t(
    'Sign-in failed. Please try again in a moment.',
    '로그인하지 못했어요. 잠시 후 다시 시도해 주세요.',
  );
}

/** 가입 티켓이 죽었다 — 번호 인증부터 다시 하라는 안내(가입 화면의 토스트). */
export function signupTicketExpiredMessage(): string {
  return translate(
    'Verification timed out. Please verify your number again.',
    '인증 시간이 지났어요. 다시 인증해 주세요.',
  );
}

export interface PhoneSignupErrorRouting {
  /**
   * 어느 자리에 보여 줄지 — 이름 칸(`name`) · @아이디 칸(`handle`) 아래 인라인, 토스트, 또는
   * 가입 티켓이 죽어 번호 인증부터 다시 해야 하는 경우(`expired` · 토스트 + 번호 화면으로).
   */
  target: 'name' | 'handle' | 'toast' | 'expired';
  message: string;
}

/**
 * 휴대폰 가입(`POST /auth/phone/signup`) 실패 → 표시 위치 + 문구 (2026-10-27).
 *
 * 서버 문구 기준이다. 이름 · 아이디 형식 사유는 서버가 **한국어로** 준다(`validate_nickname` 의
 * '닉네임은…', `validate_handle` 의 'username 은…' / '대문자는…'). 예전 가입 매퍼는 400 을
 * 'The server rejected the request fields.' 로 뭉개서 아이디 형식 오류가 일반 토스트로 샜다.
 * 분기 순서: 티켓 → 아이디 중복 → 이름 → 아이디 형식 → 약관 → 번호 중복 → 기타. 이름 문구에는
 * 'username' 이 없고 아이디 문구에는 '닉네임' 이 없어 서로 겹치지 않는다.
 */
export function classifyPhoneSignupError(error: unknown): PhoneSignupErrorRouting {
  if (!(error instanceof ApiRequestError)) {
    return {
      target: 'toast',
      message: translate(
        'Check your internet connection and try again.',
        '인터넷 연결을 확인하고 다시 시도해 주세요.',
      ),
    };
  }
  const detail = error.detail.toLowerCase();
  // 404 'invalid or expired ticket' — 티켓 수명(10분)이 지났거나 서버가 재시작됐다.
  if (detail.includes('expired ticket') || error.status === 404) {
    return { target: 'expired', message: signupTicketExpiredMessage() };
  }
  if (detail.includes('handle already taken')) {
    return {
      target: 'handle',
      message: translate('This ID is already taken.', '이미 사용 중인 아이디예요.'),
    };
  }
  if (error.detail.includes('닉네임')) {
    return {
      target: 'name',
      message: error.detail.includes('최대')
        ? translate('Names can be up to 30 characters.', '이름은 30자까지 쓸 수 있어요.')
        : translate('Name is required.', '이름을 입력해 주세요.'),
    };
  }
  if (
    error.status === 400 &&
    (detail.includes('username') ||
      detail.includes('handle') ||
      error.detail.includes('대문자') ||
      error.detail.includes('마침표'))
  ) {
    return {
      target: 'handle',
      message: translate(
        '1-30 characters: lowercase letters, numbers, ., _.',
        '1~30자: 영문 소문자, 숫자, ., _ 만 쓸 수 있어요.',
      ),
    };
  }
  if (detail.includes('terms')) {
    return {
      target: 'toast',
      message: translate('Please agree to the terms first.', '약관에 먼저 동의해 주세요.'),
    };
  }
  // 서버는 번호 중복(경합)을 로그인으로 처리하지만, 그렇지 않은 서버를 만나도 아이디 칸으로 새지 않게.
  if (detail.includes('phone already')) {
    return {
      target: 'toast',
      message: translate(
        'This phone number is already registered.',
        '이미 가입된 휴대폰 번호예요.',
      ),
    };
  }
  return {
    target: 'toast',
    message: translate(
      'Something went wrong. Please try again later.',
      '문제가 생겼어요. 잠시 후 다시 시도해 주세요.',
    ),
  };
}

/**
 * App-entry redirect target by auth status (consumed by src/app/index.tsx).
 * Clean URLs — the chats tab lives under (app)/(tabs), welcome/onboarding under
 * (auth). Unauthenticated users see the first-launch onboarding flow exactly
 * once (`hasSeenOnboarding`), then land on welcome on every visit after.
 */
export function resolveAuthRedirect(
  status: AuthStatus,
  hasSeenOnboarding: boolean,
): '/chats' | '/welcome' | '/onboarding' {
  if (status === AUTH_STATUS.authenticated) return '/chats';
  return hasSeenOnboarding ? '/welcome' : '/onboarding';
}
