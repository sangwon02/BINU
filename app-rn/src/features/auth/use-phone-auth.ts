import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Keyboard } from 'react-native';

import { ApiRequestError } from '@/api/client';
import { usePhoneAuthRequestCode, usePhoneAuthVerify } from '@/api/hooks/useAuth';
import { TOAST_PLACEMENT, useToastStore } from '@/components/toast';
import { translate } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';

import { normalizePhone, PHONE_COUNTRY, type PhoneCountry } from './validation';

/** 인증번호 자리수 — 화면(`VerifyPhoneView`)의 '확인' 버튼과 같다. */
const CODE_LENGTH = 6;
/** 확인할 수 있는 인증번호 — 숫자로만 6자리(화면의 '확인' 버튼도 같은 규칙으로 켠다 · 2026-10-31). */
const COMPLETE_CODE = new RegExp(`^\\d{${CODE_LENGTH}}$`);
/** 앞뒤가 숫자가 아닌 6자리 숫자 덩어리 — 문자 본문에서 인증번호를 찾는다(전부 훑는다). */
const CODE_IN_TEXT = new RegExp(`(?:^|\\D)(\\d{${CODE_LENGTH}})(?!\\d)`, 'g');

/**
 * 인증번호 칸 입력 → 숫자 6자리까지만 남긴다 (2026-10-31).
 *
 * 문자 본문('[BINU] 인증번호 [123456] 를 입력해 주세요.')을 통째로 붙여 넣으면 예전엔 칸 길이
 * (6)에 잘려 '[BINU]' 가 남았고, 6글자라 '확인' 이 켜져 시간당 오입력 한도만 깎았다. 본문에 따로
 * 떨어진 6자리 숫자가 있으면 그걸 쓰고(본문 앞에 다른 숫자가 섞여도 코드만 집는다), 없으면 숫자만
 * 남겨 앞 6자리를 쓴다 — 숫자를 치는 평소 입력은 이쪽이고, 결과는 예전(칸 길이 6)과 같다.
 */
function normalizeCodeInput(value: string, current: string): string {
  // 틀린 코드가 든 칸 끝에 새 문자 본문을 붙여 넣으면 덩어리가 둘이다('000000[BINU] … [123456]') —
  // 칸에 있던 코드가 아닌 덩어리를 먼저 쓴다.
  const runs = Array.from(value.matchAll(CODE_IN_TEXT), (m) => m[1]);
  if (runs.length > 0) return runs.find((run) => run !== current) ?? runs[0];
  return value.replace(/\D/g, '').slice(0, CODE_LENGTH);
}

export type SmsErrorTarget = 'phone' | 'code' | 'toast';

export interface SmsErrorRouting {
  target: SmsErrorTarget;
  message: string;
}

/**
 * Server detail → copy + where it renders. code mismatch/expired/too-many
 * attach to the code field; anything else (incl. non-ApiRequestError network
 * failures) surfaces as a 3s global toast instead of a permanent field error.
 *
 * 회원가입 휴대폰 인증 훅(`use-phone-verification.ts`)에서 옮겨 왔다(2026-10-27). 서버의
 * `/auth/phone/*` 는 기존 인증번호 경로와 **같은 detail 문구**를 쓴다('invalid phone number' ·
 * 'resend available in {n}s' · 'code mismatch' · 'code expired' · 'too many attempts' ·
 * 'no verification in progress' · 'sms send failed: …'). 시간당 발송 한도 · 잠금 중 발송도 같은
 * 'resend available in {n}s' 문구로 온다(n 이 한 시간 가까이 될 수 있다). 실패 누적 잠금만
 * 'too many attempts, retry in {n}s' 로 따로 온다 — 새 코드로 풀리지 않으므로 "다시 받아
 * 주세요" 가 아니라 기다리라고 안내한다. 코드별 시도 초과는 그대로 'too many attempts' 다.
 * 비밀번호 재설정 전용이던 'no account for this phone' 분기는 화면과 함께 뺐다.
 */
export function classifySmsError(error: unknown): SmsErrorRouting {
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
  if (detail.includes('invalid phone')) {
    return {
      target: 'phone',
      message: translate('Enter a valid phone number.', '올바른 휴대폰 번호를 입력해 주세요.'),
    };
  }
  // 인증문자 하루 한도(기기 3 · 번호 3 · IP 20 · 한국 시간 자정 초기화 · 2026-11-03) — 'resend available' 보다
  // 먼저 본다(옛 앱용으로 같은 문구도 붙어 온다).
  if (detail.includes('daily sms limit')) {
    return {
      target: 'toast',
      message: translate(
        "You've used today's verification codes. Please try again tomorrow.",
        '오늘은 인증번호를 더 받을 수 없어요. 내일 다시 시도해 주세요.',
      ),
    };
  }
  if (detail.includes('resend available')) {
    // 1분을 넘는 기다림(시간당 한도 · 잠금)은 '잠시 후' 로 뭉개지 않고 분으로 알린다.
    const wait = waitSeconds(detail, /resend available in (\d+)s/);
    if (wait !== null && wait > 60) {
      const minutes = waitMinutes(wait);
      return {
        target: 'toast',
        message: translate(
          `Please request a new code in ${minutes} min.`,
          `${minutes}분 뒤에 다시 요청해 주세요.`,
        ),
      };
    }
    return {
      target: 'toast',
      message: translate(
        'Please wait a moment before requesting another code.',
        '잠시 후 인증번호를 다시 요청해 주세요.',
      ),
    };
  }
  if (detail.includes('code mismatch')) {
    return {
      target: 'code',
      message: translate('Invalid verification code.', '인증번호가 일치하지 않아요.'),
    };
  }
  if (detail.includes('expired')) {
    return {
      target: 'code',
      message: translate(
        'Verification code has expired. Please request a new one.',
        '인증번호가 만료됐어요. 다시 받아 주세요.',
      ),
    };
  }
  // 번호 잠금(시간당 오입력 상한) — 'too many' 보다 먼저 본다. 새 코드로도 풀리지 않으니
  // 다시 받으라고 하지 않는다(받아 봐야 문자만 나간다).
  const lockedFor = waitSeconds(detail, /retry in (\d+)s/);
  if (lockedFor !== null) {
    const minutes = waitMinutes(lockedFor);
    return {
      target: 'code',
      message: translate(
        `Too many attempts. Please try again in ${minutes} min.`,
        `인증 시도가 너무 많아요. ${minutes}분 뒤에 다시 시도해 주세요.`,
      ),
    };
  }
  if (detail.includes('too many')) {
    return {
      target: 'code',
      message: translate(
        'Too many failed attempts. Please request a new code.',
        '시도 횟수를 초과했어요. 인증번호를 다시 받아 주세요.',
      ),
    };
  }
  // 404 `no verification in progress` — 인증번호를 받기 전에 검증이 돌았다는 뜻이라
  // 토스트가 아니라 인증번호 칸에 붙여야 다음 행동('Send Code')이 보인다.
  if (detail.includes('no verification')) {
    return {
      target: 'code',
      message: translate('Request a verification code first.', '인증번호를 먼저 받아 주세요.'),
    };
  }
  // 502 `sms send failed: ...` — 문자 발송 자체가 실패했다. 번호 문제가 아니므로 토스트.
  if (detail.includes('sms send failed')) {
    return {
      target: 'toast',
      message: translate(
        'Could not send the code. Please try again in a moment.',
        '인증번호를 보내지 못했어요. 잠시 후 다시 시도해 주세요.',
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

/** detail 에서 기다릴 초를 꺼낸다. 없으면 null. */
function waitSeconds(detail: string, pattern: RegExp): number | null {
  const match = pattern.exec(detail);
  return match ? Number(match[1]) : null;
}

/** 초 → 안내할 분(올림, 최소 1분). */
function waitMinutes(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 60));
}

/**
 * 인증번호 **발송** 실패 분류. 구 서버는 `/auth/phone/request` 가 없어 404(또는 405)를 준다 —
 * 그대로 두면 '문제가 생겼어요' 로 보여 사용자가 계속 다시 누른다. 이 앱은 비밀번호 로그인
 * 화면을 걷어냈으므로 되돌아갈 길도 없다 → 서버 업데이트 안내로 바꾼다.
 *
 * 발송 단계에만 적용한다. 확인 단계의 404 는 'no verification in progress' 라는 정상 응답이다.
 */
export function classifyPhoneAuthRequestError(error: unknown): SmsErrorRouting {
  if (error instanceof ApiRequestError && (error.status === 404 || error.status === 405)) {
    return {
      target: 'toast',
      message: translate(
        'The server needs an update. Please try again later.',
        '서버 업데이트가 필요해요. 잠시 후 다시 시도해 주세요.',
      ),
    };
  }
  return classifySmsError(error);
}

/**
 * 휴대폰 번호 + 인증번호 로그인/가입 상태 (2026-10-27 · 텔레그램식).
 *
 * 예전 회원가입 인증 훅(`usePhoneVerification`)과 **같은 모양**이라 `VerifyPhoneView` 에 그대로
 * 꽂힌다. 다른 점은 인증이 끝난 뒤다:
 * - 가입된 번호 → 세션이 열린다. 화면은 할 일이 없다 — (auth) 레이아웃이 채팅 목록으로 보낸다.
 * - 처음 보는 번호 → 가입 티켓을 들고 약관 → 가입 화면으로 간다. 이 화면은 번호 입력 단계로
 *   되돌려 둔다(번호는 남긴다). 티켓은 약관 · 가입 화면의 params 에만 산다 — 거기서 뒤로 오거나
 *   티켓이 만료돼 돌아오면 다시 인증한다. 텔레그램도 이름 입력 화면에서 뒤로 가면 번호 단계다.
 * - 계정 전환 확인에서 취소 → 인증번호 단계를 비운다(번호는 이미 소비됐다). 사유는 store.error.
 *
 * 확인은 사용자가 '확인' 버튼을 눌렀을 때만 한다(`onVerifyCode` · 2026-10-30 요청). 예전엔
 * 6자리가 차거나 dev_code 로 칸이 채워지면 곧바로 확인해 다음 화면으로 넘어갔다 — 이제는 칸이
 * 채워진 걸 보고 눌러야 넘어간다. mock 서버가 dev_code 를 주면 입력칸만 채운다(개발 편의).
 *
 * 확인에 들어가기 전에 자판을 내린다 — 확인 중엔 칸이 잠기는데, 안드로이드는 포커스된 칸이 잠기면
 * 포커스만 빼고 자판을 남긴다. 그 뒤엔 `Keyboard.dismiss()` 도 안 먹어서(JS 가 아는 포커스가 이미
 * 없다) 자판이 약관 · 채팅 목록을 덮은 채 넘어간다. 그래서 칸이 아직 포커스를 쥐고 있을 때(잠기기
 * 전) 내린다 — '확인' 을 눌러도 인증번호 칸은 포커스를 쥐고 있다(스크롤 영역이
 * keyboardShouldPersistTaps="handled"). iOS 는 잠기면 어차피 내려가니 같다. 틀리면 화면이 인증번호
 * 칸에 포커스를 돌려준다.
 */
export function usePhoneAuth() {
  const [phone, setPhone] = useState('');
  const [country, setCountry] = useState<PhoneCountry>(PHONE_COUNTRY.kr);
  const [code, setCode] = useState('');
  const [codeRequested, setCodeRequested] = useState(false);
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [phoneErrorMessage, setPhoneErrorMessage] = useState<string | null>(null);
  const [codeErrorMessage, setCodeErrorMessage] = useState<string | null>(null);

  const requestCode = usePhoneAuthRequestCode();
  const verifyCode = usePhoneAuthVerify();

  // 발송 응답이 왔을 때 번호(나라 포함 · 정규화한 값)가 그대로인지 본다(sendCode). 핸들러에서만
  // 읽고 쓴다.
  const phoneRef = useRef('');
  // '확인' 을 연달아 눌러도 한 번만 보낸다 — `verifyCode.isPending` 은 다음 렌더에야 바뀌어서
  // 같은 프레임의 두 번째 탭을 못 막는다. 핸들러에서만 읽고 쓴다.
  const verifyingRef = useRef(false);
  // '인증번호 받기' · '다시 받기' 도 같다 — 버튼은 `requestCode.isPending` 으로 꺼지지만 그건 다음
  // 렌더라, 안드로이드에서 빠르게 두 번 누르면 두 번째 요청이 나갔다(쿨다운 429 토스트가 뜨거나,
  // 서버가 받으면 문자가 두 통). 핸들러에서만 읽고 쓴다.
  const sendingRef = useRef(false);

  // 확인 결과는 입력이 바뀌어도 버리지 않는다 — 서버가 이미 인증번호를 소비해서, 버리면 가입
  // 티켓이 사라진다. 화면이 내려간 뒤에만 무시한다.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const reportError = ({ target, message }: SmsErrorRouting) => {
    if (target === 'toast') {
      // 로그인 · 가입 흐름의 토스트는 화면 위 가운데(2026-10-16 요청 · signup.tsx 와 같다).
      useToastStore.getState().show(message, { placement: TOAST_PLACEMENT.top });
    } else if (target === 'phone') {
      setPhoneErrorMessage(message);
    } else {
      setCodeErrorMessage(message);
    }
  };

  const resetCodeStep = () => {
    setCode('');
    setCodeRequested(false);
    setPhoneVerified(false);
  };

  // 번호나 나라를 바꾸면 직전 발송 · 인증은 무효 — 처음부터 다시 받게 한다.
  const changeNumber = (value: string, nextCountry: PhoneCountry) => {
    phoneRef.current = normalizePhone(value, nextCountry);
    setPhone(value);
    setCountry(nextCountry);
    resetCodeStep();
    setPhoneErrorMessage(null);
    setCodeErrorMessage(null);
  };

  const handleCodeChange = (value: string) => {
    const next = normalizeCodeInput(value, code);
    // 칸 길이가 넉넉해(화면 64) 꽉 찬 칸에 친 7번째 숫자 · 같은 코드 붙여 넣기도 여기로 온다 —
    // 코드가 그대로면 틀렸다는 오류를 지우지 않는다(지우면 같은 코드로 '확인' 이 다시 켜진다).
    if (next === code) return;
    setCode(next);
    setCodeErrorMessage(null);
  };

  const sendCode = async () => {
    // 확인 중 · 인증 뒤에는 다시 보내지 않는다(2026-10-31) — 서버가 이미 받은 코드로 결과(세션 ·
    // 가입 티켓)가 오는 중이라, 새 코드를 보내 봐야 문자와 발송 한도만 쓴다. 화면도 '다시 받기' 를
    // 끄지만, 같은 프레임의 탭은 isPending 이 바뀌기 전이라 ref 로도 막는다.
    if (verifyingRef.current || verifyCode.isPending || phoneVerified) return;
    if (sendingRef.current) return;
    sendingRef.current = true;
    setPhoneErrorMessage(null);
    // 인증번호 칸 오류('일치하지 않아요' 등)는 발송이 **성공한 뒤에** 지운다(아래 · 2026-10-31).
    // 먼저 지우면 다시 받기가 실패했을 때(쿨다운 · 한도 429 는 토스트로 간다) 오류만 사라지고
    // 틀린 코드가 칸에 남아 '확인' 이 다시 켜진다 — 같은 코드를 또 보내 시간당 오입력 한도만 깎는다.
    // 새 시도를 시작하면 지난 안내(강제 로그아웃 사유 · 전환 취소)는 내린다. 비밀번호 로그인
    // 에서는 `beginAuth` 가 하던 일인데, 이 흐름은 번호를 username 자리에 넣지 않으려고
    // beginAuth 를 부르지 않는다.
    if (useAuthStore.getState().error !== null) useAuthStore.setState({ error: null });
    // 발송 중에도 번호 칸은 열려 있다. 응답이 오기 전에 번호를 고쳤으면 그 응답(실패 포함)은 버린다
    // — 받아들이면 인증번호가 가지 않은 새 번호로 칸이 잠기고, 문자로 온 코드는 확인에서
    // 'no verification' 으로 튕긴다. 번호를 고친 순간 인증번호 단계는 이미 비웠다(changeNumber)
    // — 새 번호로 다시 받으면 된다.
    const sentPhone = normalizePhone(phone, country);
    const isStale = () => !mountedRef.current || phoneRef.current !== sentPhone;
    try {
      const res = await requestCode.mutateAsync(sentPhone);
      if (isStale()) return;
      // 발송되면 번호 칸이 잠긴다. dev_code 로 칸이 채워지면 화면이 인증번호 칸으로 포커스를 옮기지
      // 않아(채워진 번호를 보고 '확인' 만 누르면 된다) 자판이 주인 없이 남는다 — 번호 칸이 아직
      // 포커스를 쥐고 있을 때 내린다(위 훅 주석). 내려가면 '확인' 버튼도 가리지 않는다. dev_code 가
      // 없으면 내리지 않는다 — 화면이 인증번호 칸으로 포커스를 옮긴다.
      if (res.devCode) Keyboard.dismiss();
      setCodeRequested(true);
      setCode(res.devCode ?? '');
      setCodeErrorMessage(null);
      setPhoneVerified(false);
    } catch (e) {
      if (isStale()) return;
      reportError(classifyPhoneAuthRequestError(e));
    } finally {
      sendingRef.current = false;
    }
  };

  // '확인' 버튼 — 인증번호를 받았고 숫자 6자리가 찼을 때만 확인한다(화면도 그때만 버튼을 켠다).
  // 6자리가 차거나 dev_code 로 채워져도 저절로 확인하지 않는다(위 훅 주석).
  const verifyCurrentCode = async () => {
    const trimmed = code.trim();
    if (!codeRequested || phoneVerified || verifyCode.isPending || verifyingRef.current) return;
    if (!COMPLETE_CODE.test(trimmed)) return;
    verifyingRef.current = true;
    // 칸이 잠기기 전에 자판을 내린다(위 훅 주석) — 잠긴 뒤엔 안드로이드에서 내릴 길이 없다.
    Keyboard.dismiss();
    try {
      const outcome = await verifyCode.mutateAsync({
        phone: normalizePhone(phone, country),
        code: trimmed,
      });
      if (!mountedRef.current) return;
      if (outcome.kind === 'signupRequired') {
        resetCodeStep();
        router.push({
          pathname: '/(auth)/terms',
          params: { ticket: outcome.ticket, suggested: outcome.suggestedHandle ?? '' },
        });
        return;
      }
      if (outcome.kind === 'cancelled') {
        resetCodeStep();
        return;
      }
      // signedIn — (auth) 레이아웃이 채팅 목록으로 보낸다. 그 사이 '인증 완료' 만 보인다.
      setPhoneVerified(true);
    } catch (e) {
      if (mountedRef.current) reportError(classifySmsError(e));
    } finally {
      verifyingRef.current = false;
    }
  };

  return {
    phone,
    country,
    code,
    codeRequested,
    phoneVerified,
    isRequestingCode: requestCode.isPending,
    isVerifyingCode: verifyCode.isPending,
    phoneErrorMessage,
    codeErrorMessage,
    onPhoneChange: (value: string) => changeNumber(value, country),
    onCountryChange: (next: PhoneCountry) => changeNumber(phone, next),
    onCodeChange: handleCodeChange,
    onSendCode: sendCode,
    onResendCode: sendCode,
    onVerifyCode: verifyCurrentCode,
  };
}
