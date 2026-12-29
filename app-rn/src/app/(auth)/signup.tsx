import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';

import { usePhoneSignup } from '@/api/hooks/useAuth';
import { useSuggestHandle } from '@/api/hooks/useProfile';
import { TOAST_PLACEMENT, useToastStore } from '@/components/toast';
import { SignUpView } from '@/features/auth/components/signup-view';
import { classifyPhoneSignupError, signupTicketExpiredMessage } from '@/features/auth/validation';

/** 번호 인증 화면 — 티켓이 죽었거나 계정 전환을 취소하면 돌아가는 자리. */
const PHONE_STEP_ROUTE = '/(auth)/login';

/**
 * 이름 + 선택 @아이디로 가입한다 (2026-10-27 · 휴대폰 번호 + 인증번호 로그인).
 *
 * 비밀번호는 묻지 않는다. 번호 인증은 이미 끝났고, 그 결과인 1회용 가입 티켓을 params 로
 * 이어받아 제출에 싣는다. **아이디(username)는 안 묻는다** — 서버가 만들고 화면에 안 보이는
 * 내부 식별자다. 이름은 사용자가 정하고, @아이디는 비워 두면 서버가 만든다(나중에 설정에서
 * 바꿀 수 있다).
 *
 * 가입하면 바로 로그인된다 — 세션이 열리면 (auth) 레이아웃이 채팅 목록으로 보낸다.
 */
export default function SignUpRoute() {
  const params = useLocalSearchParams<{ ticket?: string; suggested?: string; agreed?: string }>();
  const ticket = (params.ticket ?? '').trim();
  const suggested = (params.suggested ?? '').trim();

  const [displayName, setDisplayName] = useState('');
  const [handle, setHandle] = useState('');
  const [usernameErrorMessage, setUsernameErrorMessage] = useState<string | null>(null);
  const [handleErrorMessage, setHandleErrorMessage] = useState<string | null>(null);
  // 인증 응답이 같이 준 추천 @아이디를 주사위 첫 결과로 한 번 쓴다.
  const [suggestionUsed, setSuggestionUsed] = useState(false);

  const signup = usePhoneSignup();
  const suggestHandle = useSuggestHandle();
  // 버튼은 `isPending` 으로 꺼지지만 그건 다음 렌더라, 안드로이드에서 빠르게 두 번 누르면 두 번째
  // 요청이 나갔다 — 가입은 두 번째가 방금 만든 계정에 다시 로그인해 먼저 받은 세션을 끊는다.
  // 응답이 오기 전 두 번째 탭은 버린다(번호 인증 화면의 `sendingRef` 와 같다).
  const submittingRef = useRef(false);
  const suggestingRef = useRef(false);

  // 회원가입 토스트는 화면 위 가운데(2026-10-16 요청).
  const showToast = (message: string) =>
    useToastStore.getState().show(message, { placement: TOAST_PLACEMENT.top });

  // 번호 인증 화면으로 돌아간다. 그 화면은 스택에 그대로 있고(번호 입력 단계로 되돌아가 있다)
  // `dismissTo` 가 그 위의 약관 · 가입 화면을 걷어낸다 — `replace` 로 새로 띄우면 죽은 티켓을
  // 든 약관 화면이 뒤로 가기 자리에 남는다. 스택에 없으면 `dismissTo` 가 replace 로 동작한다.
  const backToPhoneStep = () => router.dismissTo(PHONE_STEP_ROUTE);

  const handleDisplayNameChange = (value: string) => {
    setDisplayName(value);
    setUsernameErrorMessage(null);
  };

  const handleHandleChange = (value: string) => {
    setHandle(value);
    setHandleErrorMessage(null);
  };

  const handleSuggestHandle = async () => {
    setHandleErrorMessage(null);
    // 값으로 미리 채우지는 않는다 — 비워 두면 서버가 새로 만든다(추천은 예약되지 않는다).
    // 주사위를 누르면 그때 처음 한 번은 인증 응답의 추천을 왕복 없이 쓴다.
    if (suggested && !suggestionUsed) {
      setSuggestionUsed(true);
      setHandle(suggested);
      return;
    }
    if (suggestingRef.current) return;
    suggestingRef.current = true;
    try {
      const suggestion = await suggestHandle.mutateAsync();
      if (suggestion) setHandle(suggestion);
    } finally {
      suggestingRef.current = false;
    }
  };

  const submit = async () => {
    if (submittingRef.current) return;
    setUsernameErrorMessage(null);
    setHandleErrorMessage(null);
    const expired = (message: string) => {
      showToast(message);
      backToPhoneStep();
    };
    // 티켓 없이 왔다(앱 상태 복원 등) — 서버에 물어볼 것도 없이 번호 인증부터 다시.
    if (!ticket) {
      expired(signupTicketExpiredMessage());
      return;
    }
    submittingRef.current = true;
    try {
      const outcome = await signup.mutateAsync({
        ticket,
        nickname: displayName.trim(),
        handle: handle.trim() || undefined,
        termsAgreed: params.agreed === '1',
      });
      // 계정은 만들어졌지만 계정 전환 확인에서 취소했다(또는 응답이 세션 모양이 아니다) —
      // 번호 인증 화면이 그 사유(store.error)를 보여 준다. 다음에 같은 번호로 인증하면 로그인된다.
      if (outcome.kind === 'cancelled') backToPhoneStep();
    } catch (e) {
      const { target, message } = classifyPhoneSignupError(e);
      if (target === 'expired') expired(message);
      else if (target === 'name') setUsernameErrorMessage(message);
      else if (target === 'handle') setHandleErrorMessage(message);
      else showToast(message);
    } finally {
      submittingRef.current = false;
    }
  };

  return (
    <SignUpView
      username={displayName}
      handle={handle}
      isSubmitting={signup.isPending}
      isSuggestingHandle={suggestHandle.isPending}
      usernameErrorMessage={usernameErrorMessage}
      handleErrorMessage={handleErrorMessage}
      onUsernameChange={handleDisplayNameChange}
      onHandleChange={handleHandleChange}
      onSuggestHandle={handleSuggestHandle}
      onSubmit={submit}
      onPrevious={() => router.back()}
    />
  );
}
