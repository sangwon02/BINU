import { useMutation } from '@tanstack/react-query';

import { apiClient } from '@/api/client';
import {
  phoneAuthRequestCodeAction,
  phoneAuthVerifyAction,
  phoneSignupAction,
  type PhoneSignupInput,
} from '@/features/auth/auth-actions';
import { confirmAccountSwitch } from '@/features/auth/account-switch-confirm';
import { useAuthStore } from '@/store/auth-store';

/**
 * TanStack Query mutations for the auth flows. The underlying actions update the
 * auth store (status/error/token) themselves, so screens read state from the
 * store; these hooks expose `mutate`/`isPending` for triggering + button state.
 */

export interface PhoneAuthVerifyVars {
  phone: string;
  code: string;
}

/** 휴대폰 로그인/가입 — 인증번호 발송. 실패는 throw(화면이 번호 칸 · 토스트로 나눈다). */
export function usePhoneAuthRequestCode() {
  return useMutation({
    mutationFn: (phone: string) => phoneAuthRequestCodeAction({ client: apiClient }, phone),
  });
}

/**
 * 휴대폰 로그인/가입 — 인증번호 확인. 가입된 번호면 스토어가 authenticated 로 바뀐다. 다른
 * 계정이면 이 기기의 이전 대화가 지워진다고 먼저 묻는다 — 취소하면 `cancelled` 를 돌려준다.
 * 처음 보는 번호면 가입 티켓(`signupRequired`)을 돌려준다.
 */
export function usePhoneAuthVerify() {
  return useMutation({
    mutationFn: (vars: PhoneAuthVerifyVars) =>
      phoneAuthVerifyAction(
        { client: apiClient, store: useAuthStore, confirmAccountSwitch },
        vars.phone,
        vars.code,
      ),
  });
}

/** 휴대폰 가입 — 티켓 + 이름(+ 선택 @아이디)으로 계정을 만들고 바로 로그인한다. */
export function usePhoneSignup() {
  return useMutation({
    mutationFn: (vars: PhoneSignupInput) =>
      phoneSignupAction({ client: apiClient, store: useAuthStore, confirmAccountSwitch }, vars),
  });
}
