import { z } from 'zod';

/**
 * Auth contract. Source of truth = server `auth` router + legacy
 * `AuthRemoteDtos.kt`. NOTE (doc↔code): the legacy password endpoints are
 * `/login` and `/register` (NO `/auth` prefix); the phone-code flow this app
 * uses lives under `/auth/phone/*` (2026-10-27).
 */

/**
 * 세션(토큰) 응답 — `POST /login/verify` 200 body이자 휴대폰 로그인 응답
 * (`phoneAuthVerifyResponseSchema`)의 바탕. `/login` 은 더 이상 토큰을 주지
 * 않는다(1단계는 티켓만). The server always returns all three fields, but the
 * legacy Kotlin DTO made them nullable, so we mirror that with `.nullish()`.
 *
 * `username` 은 서버가 저장한 **canonical** 값이다. 로그인 조회는 대소문자를 무시하고
 * (services/auth.py::verify_credentials) JWT 의 sub 에는 DB 저장값이 들어가므로,
 * 사용자가 "bob" 으로 로그인해도 서버는 "Bob" 으로 라우팅할 수 있다. 앱은 이 값을
 * self-identity(selfUsername · K_author self-check 등)로 쓰기 때문에 어긋나면 자기
 * 메시지를 남의 것으로 판정한다. 구 서버는 이 필드를 주지 않으므로 `.nullish()` —
 * 없으면 호출부가 입력값으로 폴백한다.
 */
export const authSessionResponseSchema = z.object({
  access_token: z.string().nullish(),
  token_type: z.string().nullish(),
  expires_in_minutes: z.number().nullish(),
  username: z.string().nullish(),
  /**
   * 표시명. 아이디가 서버 생성값(u+12자)이 된 뒤로 username 을 표시명으로 재사용할 수
   * 없다 — 그러면 친구 탭 내 카드·설정·내 말풍선에 **난수가 이름으로 뜬다**.
   * 구 서버는 안 주므로 `.nullish()` — 없으면 호출부가 username 으로 폴백한다.
   */
  nickname: z.string().nullish(),
  /** 고유번호. 같은 이유로 함께 받는다(설정·내 프로필이 `@` 뒤에 그린다). */
  handle: z.string().nullish(),
});
export type AuthSessionResponse = z.infer<typeof authSessionResponseSchema>;

/**
 * `POST /auth/refresh` 200 body — 같은 로그인 세대의 새 토큰 (2026-10-27).
 *
 * 토큰이 없으면 갱신할 것이 없으므로 `access_token` 만 필수다. 나머지는 로그인 응답과 같은
 * 이유로 `.nullish()` — 앱은 수명을 응답이 아니라 토큰의 `exp` 로 판단한다.
 */
export const authRefreshResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().nullish(),
  expires_in_minutes: z.number().nullish(),
});
export type AuthRefreshResponse = z.infer<typeof authRefreshResponseSchema>;

/**
 * `POST /auth/phone/request` 200 body (2026-10-27) — `{status:'SENT', expires_in_sec[, dev_code]}`.
 * 가입 여부를 드러내지 않으므로 가입된 번호든 처음 보는 번호든 같은 모양이다. `dev_code` 는
 * mock 모드에서만 실린다(SMS_MODE != live + 노출 플래그) — 운영에서 기대하지 않는다.
 */
export const phoneAuthRequestResponseSchema = z.object({
  status: z.string(),
  expires_in_sec: z.number(),
  dev_code: z.string().nullish(),
});
export type PhoneAuthRequestResponse = z.infer<typeof phoneAuthRequestResponseSchema>;

/**
 * `POST /auth/phone/verify` 200 body (2026-10-27). `status` 하나로 두 결과를 가른다:
 * - `LOGGED_IN` — 가입된 번호. `/login/verify` 와 같은 세션 필드(토큰 · canonical username ·
 *   nickname · handle)가 함께 온다.
 * - `SIGNUP_REQUIRED` — 처음 보는 번호. 가입에 쓸 1회용 `signup_ticket` 과 그 수명,
 *   예약하지 않은 추천 `suggested_handle` 이 온다.
 *
 * `status` 말고는 전부 `.nullish()` 다. 엄격하게 두면 서버 응답이 조금만 달라져도 ZodError 가
 * 나고, 화면은 그걸 "인터넷 연결을 확인해 주세요" 로 보여 준다 — 필드가 비면 액션이 판단한다.
 */
export const phoneAuthVerifyResponseSchema = authSessionResponseSchema.extend({
  status: z.string(),
  signup_ticket: z.string().nullish(),
  expires_in_sec: z.number().nullish(),
  suggested_handle: z.string().nullish(),
});
export type PhoneAuthVerifyResponse = z.infer<typeof phoneAuthVerifyResponseSchema>;

/**
 * `POST /auth/phone/signup` 200 body — `CREATED`(새 계정) 또는 `LOGGED_IN`(같은 번호로 방금
 * 다른 가입이 끝난 경합 · 번호 소유는 이미 증명됐다). 둘 다 세션 필드를 싣는다 — verify 와 같은 스키마.
 */
export const phoneSignupResponseSchema = phoneAuthVerifyResponseSchema;
export type PhoneSignupResponse = PhoneAuthVerifyResponse;
