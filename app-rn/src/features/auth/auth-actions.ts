import type { RequestOptions } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import {
  phoneAuthRequestResponseSchema,
  phoneAuthVerifyResponseSchema,
  type PhoneAuthVerifyResponse,
  phoneSignupResponseSchema,
} from '@/api/schemas/auth';
import type { AuthStore } from '@/store/auth';
import { getOrCreateDeviceId } from '@/features/module/ble/module-binding';
import { normalizePhone } from './validation';

/**
 * Auth flows ported from `RemoteAuthRepository`. Written as plain async
 * functions (not hooks) so they are unit-testable with a fake client + store;
 * `useAuth` wraps them in TanStack Query mutations.
 */

/** Minimal REST surface these actions need — satisfied by `apiClient`. */
export interface AuthClient {
  request<T>(path: string, options?: RequestOptions<T>): Promise<T>;
}

export interface AuthActionDeps {
  client: AuthClient;
  store: AuthStore;
  /**
   * 다른 계정으로 로그인하면 이 기기의 이전 계정 대화가 지워진다 — 세션을 열기 전에 묻는다
   * (2026-10-23). false 면 로그인하지 않는다. 주지 않으면 묻지 않는다(테스트 · 다른 호출부).
   */
  confirmAccountSwitch?: () => Promise<boolean>;
}

/**
 * 계정 전환 확인에서 '취소' 를 고른 경우 — 이 기기의 대화는 그대로 남는다.
 * 로그인 화면(`loginNoticeMessage`)이 이 문구를 안내로 바꾼다.
 */
export const ACCOUNT_SWITCH_CANCELLED = 'Sign-in cancelled — kept the chats on this device.';

/**
 * 토큰을 스토어에 반영한다. 토큰이 비면 `failed` 로 떨어뜨린다 — 인증번호 로그인과
 * 가입이 공유하는 마지막 한 걸음(`openPhoneSession`). 세션을 열었으면 true.
 *
 * 다른 계정이면 세션을 열기 전에 묻는다(`confirmAccountSwitch`). 세션을 여는 순간
 * 이전 계정의 대화를 지우기 때문이다(`auth.ts` · `wipeLocalDataIfAccountChanged`).
 * 로그인은 전화번호로 해서, 어느 계정인지는 이 단계에서야 안다.
 */
async function completeLogin(
  deps: AuthActionDeps,
  token: string | null | undefined,
  username: string,
  nickname: string,
  handle?: string,
): Promise<boolean> {
  const trimmed = token?.trim();
  if (!trimmed) {
    await deps.store
      .getState()
      .failed(username, nickname, 'The server did not return an access token.');
    return false;
  }
  if (deps.confirmAccountSwitch && (await deps.store.getState().isAccountSwitch(username))) {
    const proceed = await deps.confirmAccountSwitch().catch(() => false);
    if (!proceed) {
      await deps.store.getState().failed(username, nickname, ACCOUNT_SWITCH_CANCELLED);
      return false;
    }
  }
  await deps.store.getState().authenticated({ token: trimmed, username, nickname, handle });
  return true;
}

/**
 * 응답이 세션 모양이 아니다(토큰은 있는데 아이디가 없다 · 가입 필요인데 티켓이 없다).
 * `completeLogin` 의 'access token' 문구와 함께 로그인 화면이 "로그인하지 못했어요" 로 보여 준다.
 */
export const INCOMPLETE_AUTH_RESPONSE = 'The server returned an incomplete sign-in response.';

/** 휴대폰 인증번호 발송 결과 — 화면이 dev_code 자동 채움과 만료 안내에 쓴다. */
export interface PhoneAuthCodeRequest {
  /** mock 모드에서만 온다. 운영에서는 없다. */
  devCode?: string;
  expiresInSec: number;
}

/**
 * 인증번호 확인 결과.
 * - `signedIn` — 가입된 번호. 세션을 열었다((auth) 레이아웃이 채팅 목록으로 보낸다).
 * - `cancelled` — 세션을 열지 않았다. 계정 전환 확인에서 '취소' 했거나 응답에 토큰/아이디가
 *   없었다. 사유는 store.error 에 있다(로그인 화면이 그린다). 인증번호는 이미 소비됐다.
 * - `signupRequired` — 처음 보는 번호. 가입 화면에 티켓을 넘긴다.
 */
export type PhoneAuthVerifyOutcome =
  | { kind: 'signedIn' }
  | { kind: 'cancelled' }
  | { kind: 'signupRequired'; ticket: string; suggestedHandle: string | null };

/** 가입 결과 — 의미는 `PhoneAuthVerifyOutcome` 의 같은 이름과 같다. */
export type PhoneSignupOutcome = { kind: 'signedIn' } | { kind: 'cancelled' };

export interface PhoneSignupInput {
  /** `/auth/phone/verify` 가 준 1회용 가입 티켓. */
  ticket: string;
  /** 표시 이름(필수). */
  nickname: string;
  /** 선택 — 비우면 서버가 만든다. */
  handle?: string;
  /** 약관 화면의 필수 항목에 동의했나. false 면 서버가 400 'terms not agreed' 로 막는다. */
  termsAgreed: boolean;
}

/**
 * 세션 응답으로 로그인을 마친다 — 인증번호 로그인과 가입이 공유하는 마지막 한 걸음.
 *
 * 세션 아이디는 **서버가 준 canonical username 뿐이다.** 비밀번호 로그인은 입력값(예전엔
 * 아이디, 나중엔 전화번호)으로 폴백했는데, 그 폴백 때문에 전화번호가 user_id 로 등록된 적이
 * 있다(`crypto-user-id.ts`). 아이디가 없으면 세션을 열지 않는다.
 */
async function openPhoneSession(
  deps: AuthActionDeps,
  response: PhoneAuthVerifyResponse,
  nicknameFallback?: string,
): Promise<boolean> {
  const canonical = response.username?.trim();
  if (!canonical) {
    await deps.store.getState().failed('', '', INCOMPLETE_AUTH_RESPONSE);
    return false;
  }
  // 표시명은 서버가 준 nickname. 없으면 가입 화면에 입력한 이름, 그것도 없으면(로그인 ·
  // 구 계정) 예전 로그인처럼 아이디로 폴백한다.
  const nickname = response.nickname?.trim() || nicknameFallback?.trim() || canonical;
  const handle = response.handle?.trim() || undefined;
  return completeLogin(deps, response.access_token, canonical, nickname, handle);
}

/**
 * 휴대폰 로그인/가입 1단계 — 인증번호 발송 (2026-10-27).
 *
 * 가입 전 단계라 스토어를 건드리지 않는다. 실패는 ApiRequestError 를 그대로 throw 한다
 * (화면이 번호 칸 · 토스트로 나눠 보여 준다). 구 서버는 이 경로가 없어 404 다.
 */
export async function phoneAuthRequestCodeAction(
  deps: {
    client: AuthClient;
    /** 이 기기의 ID — 서버가 인증문자를 기기당 하루 3건으로 센다(2026-11-03). 테스트 주입용. */
    deviceId?: () => Promise<string>;
  },
  phone: string,
): Promise<PhoneAuthCodeRequest> {
  // 못 읽어도 보낸다 — 그때는 서버가 번호 · IP 한도로만 센다.
  const device = await (deps.deviceId ?? getOrCreateDeviceId)().catch(() => null);
  const response = await deps.client.request(endpoints.phoneAuthRequest, {
    method: 'POST',
    auth: false,
    body: { phone: normalizePhone(phone) },
    schema: phoneAuthRequestResponseSchema,
    ...(device ? { headers: { 'X-Binu-Device': device } } : {}),
  });
  const devCode = response.dev_code?.trim();
  return { ...(devCode ? { devCode } : {}), expiresInSec: response.expires_in_sec };
}

/**
 * 휴대폰 로그인/가입 2단계 — 인증번호 확인 (2026-10-27).
 *
 * 가입된 번호면 서버가 바로 세션을 준다(다른 기기는 로그아웃된다 · `/login/verify` 와 같은
 * 단일 세션 정책). 처음 보는 번호면 가입 티켓을 돌려준다.
 *
 * ⚠️ `store.beginAuth` 를 부르지 않는다. 비밀번호 로그인은 여기서 **전화번호를 username 자리에**
 * 넣었다 — 토큰이 없으면 막히긴 하지만 username 만 보는 effect 들이 그 값으로 돌았다.
 * 코드 오류(404/410/429/400)는 ApiRequestError 로 throw 한다(화면이 인증번호 칸에 붙인다).
 */
export async function phoneAuthVerifyAction(
  deps: AuthActionDeps,
  phone: string,
  code: string,
): Promise<PhoneAuthVerifyOutcome> {
  const response = await deps.client.request(endpoints.phoneAuthVerify, {
    method: 'POST',
    auth: false,
    body: { phone: normalizePhone(phone), code: code.trim() },
    schema: phoneAuthVerifyResponseSchema,
  });
  if (response.status.toUpperCase() === 'SIGNUP_REQUIRED') {
    const ticket = response.signup_ticket?.trim();
    if (!ticket) {
      await deps.store.getState().failed('', '', INCOMPLETE_AUTH_RESPONSE);
      return { kind: 'cancelled' };
    }
    return {
      kind: 'signupRequired',
      ticket,
      suggestedHandle: response.suggested_handle?.trim() || null,
    };
  }
  return (await openPhoneSession(deps, response)) ? { kind: 'signedIn' } : { kind: 'cancelled' };
}

/**
 * 휴대폰 가입 — 가입 티켓 + 이름(+ 선택 @아이디)으로 계정을 만들고 바로 로그인한다 (2026-10-27).
 *
 * 비밀번호는 없다(서버가 쓸 수 없는 값을 넣는다). 아이디(username)도 서버가 만든다.
 * 실패(티켓 만료 404 · 아이디 중복 409 · 이름/아이디 형식 400 · 약관 400)는 ApiRequestError 로
 * throw 한다 — 화면이 칸별로 나눠 보여 준다(`classifyPhoneSignupError`). 아이디 중복/형식 오류는
 * 서버가 티켓을 소비하지 않아 같은 티켓으로 다시 낼 수 있다.
 */
export async function phoneSignupAction(
  deps: AuthActionDeps,
  input: PhoneSignupInput,
): Promise<PhoneSignupOutcome> {
  const nickname = input.nickname.trim();
  // 빈 문자열이면 서버가 자동 생성하도록 페이로드에서 handle 을 아예 뺀다.
  const handle = input.handle?.trim();
  const response = await deps.client.request(endpoints.phoneAuthSignup, {
    method: 'POST',
    auth: false,
    body: {
      signup_ticket: input.ticket,
      nickname,
      ...(handle ? { handle } : {}),
      terms_agreed: input.termsAgreed,
    },
    schema: phoneSignupResponseSchema,
  });
  return (await openPhoneSession(deps, response, nickname))
    ? { kind: 'signedIn' }
    : { kind: 'cancelled' };
}
