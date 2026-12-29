/**
 * 휴대폰 번호 + 인증번호 로그인/가입 상태 기계 (`usePhoneAuth` · 2026-10-27).
 *
 * 지키는 것: 발송하면 dev_code 로 칸만 채운다 · 확인은 '확인'(onVerifyCode)을 눌러야 한다 —
 * 6자리가 차거나 dev_code 로 채워져도 저절로 하지 않는다(2026-10-30) · 받기 전 · 6자리 미만이면
 * 눌러도 확인하지 않는다 · 연달아 눌러도 한 번만 · 가입된 번호는 할 일이
 * 없다((auth) 레이아웃이 보낸다) · 처음 보는 번호는 티켓을 들고 약관으로 가고 이 화면은 번호
 * 단계로 돌아간다 · 계정 전환을 취소하면 인증번호 단계를 비운다 · 구 서버(발송 404/405)는
 * 업데이트 안내 · 확인 단계의 404 는 정상 문구(인증번호를 먼저 받아라)다 · 확인 결과는 입력이
 * 바뀌어도 버리지 않는다(서버가 코드를 이미 소비했다) · 번호 잠금('retry in {n}s')은 다시 받으라고
 * 하지 않고 분 단위로 기다리라고 한다 · 1분을 넘는 발송 대기는 '잠시 후' 가 아니라 분으로 알린다 ·
 * 확인에 들어가기 전에(칸이 잠기기 전에 · 누른 순간) 자판을 내린다 — dev_code 면 번호 칸이
 * 잠기기 전에 ·
 * 발송 중에 번호를 고쳤으면 그 발송 응답(실패 포함)은 버린다 · 다시 받기가 실패하면 틀렸다는
 * 오류를 지우지 않는다(성공해야 지운다) · 확인 중 · 인증 뒤에는 다시 받지 않는다 · 인증번호 칸은
 * 숫자 6자리만 남기고(문자 본문을 붙여 넣어도) 숫자 6자리일 때만 확인한다(2026-10-31).
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */
import { act, renderHook } from '@testing-library/react-native';
import { router } from 'expo-router';
import { Keyboard } from 'react-native';

import { ApiRequestError } from '@/api/client';
import { TOAST_PLACEMENT, useToastStore } from '@/components/toast';
import type { PhoneAuthVerifyOutcome } from '@/features/auth/auth-actions';
import {
  classifyPhoneAuthRequestError,
  classifySmsError,
  usePhoneAuth,
} from '@/features/auth/use-phone-auth';
import { useLanguageStore } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

const mockRequest = jest.fn();
const mockVerify = jest.fn();
jest.mock('@/api/hooks/useAuth', () => ({
  usePhoneAuthRequestCode: () => ({ mutateAsync: mockRequest, isPending: false }),
  usePhoneAuthVerify: () => ({ mutateAsync: mockVerify, isPending: false }),
}));

const mockPush = router.push as jest.Mock;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function renderPhoneAuth() {
  const hook = await renderHook(() => usePhoneAuth());
  await act(async () => {});
  return hook;
}

type Hook = Awaited<ReturnType<typeof renderPhoneAuth>>;

/** 번호를 넣고 발송한다 — dev_code 가 오면 칸만 채워진다(확인은 `tapVerify`). */
async function sendCodeFor(hook: Hook, phone = '010-9603-4732') {
  await act(async () => {
    hook.result.current.onPhoneChange(phone);
  });
  await act(async () => {
    await hook.result.current.onSendCode();
  });
}

/** '확인' 을 누르고 결과까지 기다린다. */
async function tapVerify(hook: Hook) {
  await act(async () => {
    await hook.result.current.onVerifyCode();
  });
}

/** '확인' 을 누르되 결과를 기다리지 않는다 — 확인 중(결과 대기)으로 둘 때. */
async function tapVerifyNoWait(hook: Hook) {
  await act(async () => {
    void hook.result.current.onVerifyCode();
  });
}

/** 발송하고(dev_code 로 채워진 칸) '확인' 을 누른다. */
async function sendAndVerify(hook: Hook) {
  await sendCodeFor(hook);
  await tapVerify(hook);
}

beforeEach(() => {
  mockRequest.mockReset();
  mockVerify.mockReset();
  mockPush.mockReset();
});

afterEach(() => {
  useToastStore.setState({ current: null });
  useAuthStore.setState({ error: null });
  jest.restoreAllMocks();
});

describe('usePhoneAuth · 발송', () => {
  it('정규화한 번호로 보내고 dev_code 로 칸만 채운다 — 확인은 누를 때까지 하지 않는다', async () => {
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockResolvedValue({ kind: 'signedIn' } satisfies PhoneAuthVerifyOutcome);
    const hook = await renderPhoneAuth();

    await sendCodeFor(hook);

    expect(mockRequest).toHaveBeenCalledWith('01096034732');
    expect(hook.result.current.codeRequested).toBe(true);
    expect(hook.result.current.code).toBe('123456');
    // 칸이 채워져도 저절로 확인하지 않는다 — 다음 화면으로 넘어가지 않는다.
    expect(mockVerify).not.toHaveBeenCalled();
    expect(hook.result.current.phoneVerified).toBe(false);

    await tapVerify(hook);

    expect(mockVerify).toHaveBeenCalledTimes(1);
    expect(mockVerify).toHaveBeenCalledWith({ phone: '01096034732', code: '123456' });
    expect(hook.result.current.phoneVerified).toBe(true);
  });

  it('운영(dev_code 없음)이면 칸을 비워 두고, 6자리를 쳐도 누를 때까지 확인하지 않는다', async () => {
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    mockVerify.mockResolvedValue({ kind: 'signedIn' });
    const hook = await renderPhoneAuth();

    await sendCodeFor(hook);
    expect(hook.result.current.code).toBe('');
    await act(async () => {
      hook.result.current.onCodeChange('12345');
    });
    // 6자리 미만은 눌러도 확인하지 않는다(화면도 버튼을 꺼 둔다).
    await tapVerify(hook);
    expect(mockVerify).not.toHaveBeenCalled();

    await act(async () => {
      hook.result.current.onCodeChange('123456');
    });
    expect(mockVerify).not.toHaveBeenCalled();

    await tapVerify(hook);
    expect(mockVerify).toHaveBeenCalledTimes(1);
    expect(mockVerify).toHaveBeenCalledWith({ phone: '01096034732', code: '123456' });
  });

  it('인증번호를 받기 전에는 눌러도 확인하지 않는다', async () => {
    const hook = await renderPhoneAuth();
    await act(async () => {
      hook.result.current.onPhoneChange('01096034732');
    });

    await tapVerify(hook);

    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('연달아 눌러도 한 번만 확인한다 — 결과가 오기 전 두 번째 탭은 버린다', async () => {
    const pending = deferred<PhoneAuthVerifyOutcome>();
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockReturnValue(pending.promise);
    const hook = await renderPhoneAuth();
    await sendCodeFor(hook);

    // 같은 프레임의 두 탭 — isPending 이 아직 바뀌기 전이다.
    await act(async () => {
      void hook.result.current.onVerifyCode();
      void hook.result.current.onVerifyCode();
    });
    await act(async () => {
      pending.resolve({ kind: 'signupRequired', ticket: 'stk-1', suggestedHandle: null });
    });

    expect(mockVerify).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('인증번호 받기를 빠르게 두 번 눌러도 한 번만 보낸다 — 응답이 오기 전 두 번째 탭은 버린다', async () => {
    const pending = deferred<{ devCode?: string; expiresInSec: number }>();
    mockRequest.mockReturnValue(pending.promise);
    const show = jest.spyOn(useToastStore.getState(), 'show');
    const hook = await renderPhoneAuth();
    await act(async () => {
      hook.result.current.onPhoneChange('01012345678');
    });

    // 같은 프레임의 두 탭 — isPending 이 아직 바뀌기 전이다.
    let first!: Promise<void>;
    await act(async () => {
      first = hook.result.current.onSendCode();
      void hook.result.current.onSendCode();
    });
    await act(async () => {
      pending.resolve({ devCode: '123456', expiresInSec: 180 });
      await first;
    });

    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(show).not.toHaveBeenCalled();
    expect(hook.result.current.codeRequested).toBe(true);
    expect(hook.result.current.code).toBe('123456');
  });

  it('발송이 끝나면(실패해도) 다시 받기를 보낼 수 있다', async () => {
    mockRequest.mockRejectedValueOnce(new ApiRequestError(502, 'sms send failed: down'));
    mockRequest.mockResolvedValueOnce({ devCode: '654321', expiresInSec: 180 });
    const hook = await renderPhoneAuth();
    await sendCodeFor(hook, '01012345678');
    expect(hook.result.current.codeRequested).toBe(false);

    await act(async () => {
      await hook.result.current.onSendCode();
    });

    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(hook.result.current.codeRequested).toBe(true);
    expect(hook.result.current.code).toBe('654321');
  });

  it('다시 받기를 빠르게 두 번 눌러도 한 번만 보낸다', async () => {
    mockRequest.mockResolvedValueOnce({ devCode: '123456', expiresInSec: 180 });
    const hook = await renderPhoneAuth();
    await sendCodeFor(hook, '01012345678');
    const pending = deferred<{ devCode?: string; expiresInSec: number }>();
    mockRequest.mockReturnValueOnce(pending.promise);

    let first!: Promise<void>;
    await act(async () => {
      first = hook.result.current.onResendCode();
      void hook.result.current.onResendCode();
    });
    await act(async () => {
      pending.resolve({ devCode: '654321', expiresInSec: 180 });
      await first;
    });

    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(hook.result.current.code).toBe('654321');
  });

  it('새로 발송하면 지난 안내(강제 로그아웃 사유 등)를 내린다', async () => {
    useAuthStore.setState({ error: 'Sign-in cancelled — kept the chats on this device.' });
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    const hook = await renderPhoneAuth();

    await sendCodeFor(hook);

    expect(useAuthStore.getState().error).toBeNull();
  });

  it('번호를 바꾸면 발송 · 인증을 처음부터 다시 받게 한다', async () => {
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    const hook = await renderPhoneAuth();
    await sendCodeFor(hook);
    await act(async () => {
      hook.result.current.onCodeChange('12');
    });

    await act(async () => {
      hook.result.current.onPhoneChange('01011112222');
    });

    expect(hook.result.current.codeRequested).toBe(false);
    expect(hook.result.current.code).toBe('');
    expect(hook.result.current.phone).toBe('01011112222');
  });

  it.each([404, 405])(
    '구 서버(발송 %i)는 "서버 업데이트가 필요해요" 토스트를 위에 띄운다',
    async (status) => {
      mockRequest.mockRejectedValue(new ApiRequestError(status, 'Not Found'));
      const hook = await renderPhoneAuth();

      await sendCodeFor(hook);

      const toast = useToastStore.getState();
      expect(toast.current).toBe('The server needs an update. Please try again later.');
      expect(toast.placement).toBe(TOAST_PLACEMENT.top);
      expect(hook.result.current.codeRequested).toBe(false);
    },
  );

  it('잘못된 번호는 번호 칸에 붙인다', async () => {
    mockRequest.mockRejectedValue(new ApiRequestError(400, 'invalid phone number'));
    const hook = await renderPhoneAuth();

    await sendCodeFor(hook);

    expect(hook.result.current.phoneErrorMessage).toBe('Enter a valid phone number.');
    expect(useToastStore.getState().current).toBeNull();
  });

  it('쿨다운 · 시간당 한도(429 resend available)는 토스트로 기다리라고 한다', async () => {
    mockRequest.mockRejectedValue(new ApiRequestError(429, 'resend available in 42s'));
    const hook = await renderPhoneAuth();

    await sendCodeFor(hook);

    expect(useToastStore.getState().current).toBe(
      'Please wait a moment before requesting another code.',
    );
  });

  it('하루 한도(429 daily sms limit)는 내일 다시 하라고 한다 — 뒤에 붙은 옛 앱용 문구보다 먼저 (2026-11-03)', async () => {
    mockRequest.mockRejectedValue(
      new ApiRequestError(429, 'daily sms limit reached (device), resend available in 36000s'),
    );
    const hook = await renderPhoneAuth();

    await sendCodeFor(hook);

    expect(useToastStore.getState().current).toBe(
      "You've used today's verification codes. Please try again tomorrow.",
    );
    expect(hook.result.current.codeRequested).toBe(false);
  });

  it('시간당 한도 · 번호 잠금으로 오래 기다려야 하면(429 resend available in 3500s) 분으로 알린다', async () => {
    mockRequest.mockRejectedValue(new ApiRequestError(429, 'resend available in 3500s'));
    const hook = await renderPhoneAuth();

    await sendCodeFor(hook);

    expect(useToastStore.getState().current).toBe('Please request a new code in 59 min.');
    expect(hook.result.current.codeRequested).toBe(false);
  });
});

describe('usePhoneAuth · 발송 중 번호 변경', () => {
  it('응답이 오기 전에 번호를 고쳤으면 그 응답은 버린다 — 인증번호가 가지 않은 새 번호로 잠그지 않는다', async () => {
    const pending = deferred<{ devCode?: string; expiresInSec: number }>();
    mockRequest.mockReturnValue(pending.promise);
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    const hook = await renderPhoneAuth();
    await act(async () => {
      hook.result.current.onPhoneChange('01012345678');
    });
    let sending!: Promise<void>;
    await act(async () => {
      sending = hook.result.current.onSendCode();
    });

    await act(async () => {
      hook.result.current.onPhoneChange('01012345679');
    });
    await act(async () => {
      pending.resolve({ devCode: '123456', expiresInSec: 180 });
      await sending;
    });

    expect(mockRequest).toHaveBeenCalledWith('01012345678');
    expect(hook.result.current.phone).toBe('01012345679');
    expect(hook.result.current.codeRequested).toBe(false);
    expect(hook.result.current.code).toBe('');
    expect(mockVerify).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('나라만 바꿔도 다른 번호다 — 앞 번호의 응답은 버린다', async () => {
    const pending = deferred<{ devCode?: string; expiresInSec: number }>();
    mockRequest.mockReturnValue(pending.promise);
    const hook = await renderPhoneAuth();
    await act(async () => {
      hook.result.current.onCountryChange('US');
    });
    await act(async () => {
      hook.result.current.onPhoneChange('4155550123');
    });
    let sending!: Promise<void>;
    await act(async () => {
      sending = hook.result.current.onSendCode();
    });
    await act(async () => {
      hook.result.current.onCountryChange('KR');
    });
    await act(async () => {
      pending.resolve({ devCode: '123456', expiresInSec: 180 });
      await sending;
    });

    expect(mockRequest).toHaveBeenCalledWith('+14155550123');
    expect(hook.result.current.codeRequested).toBe(false);
  });

  it('고친 번호에는 발송 실패도 붙이지 않는다', async () => {
    let reject!: (e: unknown) => void;
    mockRequest.mockReturnValue(
      new Promise((_, r) => {
        reject = r;
      }),
    );
    const hook = await renderPhoneAuth();
    await act(async () => {
      hook.result.current.onPhoneChange('01012345678');
    });
    let sending!: Promise<void>;
    await act(async () => {
      sending = hook.result.current.onSendCode();
    });
    await act(async () => {
      hook.result.current.onPhoneChange('01099998888');
    });
    await act(async () => {
      reject(new ApiRequestError(400, 'invalid phone number'));
      await sending;
    });

    expect(hook.result.current.phoneErrorMessage).toBeNull();
    expect(useToastStore.getState().current).toBeNull();
  });

  it('모양만 바꾼 같은 번호(하이픈)면 응답을 받아들인다', async () => {
    const pending = deferred<{ devCode?: string; expiresInSec: number }>();
    mockRequest.mockReturnValue(pending.promise);
    const hook = await renderPhoneAuth();
    await act(async () => {
      hook.result.current.onPhoneChange('01012345678');
    });
    let sending!: Promise<void>;
    await act(async () => {
      sending = hook.result.current.onSendCode();
    });
    await act(async () => {
      hook.result.current.onPhoneChange('010-1234-5678');
    });
    await act(async () => {
      pending.resolve({ expiresInSec: 180 });
      await sending;
    });

    expect(hook.result.current.codeRequested).toBe(true);
  });
});

describe('usePhoneAuth · 자판(확인 전에 내린다)', () => {
  it("'확인' 을 누르면 확인보다 먼저 자판을 내린다 — 칸이 아직 포커스를 쥐고 있을 때", async () => {
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    mockVerify.mockResolvedValue({ kind: 'signedIn' });
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    const hook = await renderPhoneAuth();
    await sendCodeFor(hook);
    // dev_code 가 없으면 발송 때는 내리지 않는다 — 화면이 인증번호 칸으로 포커스를 옮긴다.
    expect(dismiss).not.toHaveBeenCalled();

    await act(async () => {
      hook.result.current.onCodeChange('12345');
    });
    expect(dismiss).not.toHaveBeenCalled();
    await act(async () => {
      hook.result.current.onCodeChange('123456');
    });
    // 6자리가 차도 자판은 그대로다 — 저절로 확인하지 않으니 칸은 잠기지 않는다.
    expect(dismiss).not.toHaveBeenCalled();

    await tapVerify(hook);

    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss.mock.invocationCallOrder[0]).toBeLessThan(
      mockVerify.mock.invocationCallOrder[0],
    );
  });

  it('dev_code 면 번호 칸이 잠기기 전(codeRequested 가 아직 false)에 내린다 — 확인은 누를 때까지 하지 않는다', async () => {
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockResolvedValue({
      kind: 'signupRequired',
      ticket: 'stk-1',
      suggestedHandle: null,
    });
    const hook = await renderPhoneAuth();
    const codeRequestedAtDismiss: boolean[] = [];
    jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {
      codeRequestedAtDismiss.push(hook.result.current.codeRequested);
    });

    await sendCodeFor(hook);

    expect(codeRequestedAtDismiss).toEqual([false]);
    expect(mockVerify).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();

    await tapVerify(hook);

    expect(mockPush).toHaveBeenCalledTimes(1);
  });
});

describe('usePhoneAuth · 확인 결과', () => {
  it('가입된 번호(signedIn) — 인증 완료만 보이고 어디로도 보내지 않는다', async () => {
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockResolvedValue({ kind: 'signedIn' });
    const hook = await renderPhoneAuth();

    await sendAndVerify(hook);

    expect(hook.result.current.phoneVerified).toBe(true);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('처음 보는 번호 — 티켓 · 추천을 들고 약관으로 가고, 이 화면은 번호 단계로 돌아간다', async () => {
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockResolvedValue({
      kind: 'signupRequired',
      ticket: 'stk-1',
      suggestedHandle: 'user_k2m9qa',
    });
    const hook = await renderPhoneAuth();

    await sendAndVerify(hook);

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/(auth)/terms',
      params: { ticket: 'stk-1', suggested: 'user_k2m9qa' },
    });
    expect(hook.result.current.codeRequested).toBe(false);
    expect(hook.result.current.phoneVerified).toBe(false);
    expect(hook.result.current.code).toBe('');
    // 번호는 남긴다 — 뒤로 오면 바로 다시 받을 수 있다.
    expect(hook.result.current.phone).toBe('010-9603-4732');
  });

  it('추천이 없으면 suggested 는 빈 문자열', async () => {
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockResolvedValue({
      kind: 'signupRequired',
      ticket: 'stk-1',
      suggestedHandle: null,
    });
    const hook = await renderPhoneAuth();

    await sendAndVerify(hook);

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/(auth)/terms',
      params: { ticket: 'stk-1', suggested: '' },
    });
  });

  it('계정 전환 취소(cancelled) — 인증번호 단계를 비우고 머문다', async () => {
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockResolvedValue({ kind: 'cancelled' });
    const hook = await renderPhoneAuth();

    await sendAndVerify(hook);

    expect(mockPush).not.toHaveBeenCalled();
    expect(hook.result.current.codeRequested).toBe(false);
    expect(hook.result.current.code).toBe('');
    expect(hook.result.current.phoneVerified).toBe(false);
  });

  it('인증번호가 틀리면 인증번호 칸에 붙이고 다시 칠 수 있게 둔다', async () => {
    mockRequest.mockResolvedValue({ devCode: '000000', expiresInSec: 180 });
    mockVerify.mockRejectedValueOnce(new ApiRequestError(400, 'code mismatch'));
    const hook = await renderPhoneAuth();

    await sendAndVerify(hook);

    expect(hook.result.current.codeErrorMessage).toBe('Invalid verification code.');
    expect(hook.result.current.codeRequested).toBe(true);

    mockVerify.mockResolvedValueOnce({ kind: 'signedIn' });
    await act(async () => {
      hook.result.current.onCodeChange('12345');
    });
    expect(hook.result.current.codeErrorMessage).toBeNull();
    await act(async () => {
      hook.result.current.onCodeChange('123456');
    });
    expect(mockVerify).toHaveBeenCalledTimes(1);
    await tapVerify(hook);
    expect(mockVerify).toHaveBeenCalledTimes(2);
    expect(hook.result.current.phoneVerified).toBe(true);
  });

  it('확인 단계의 404 는 구 서버가 아니라 "인증번호를 먼저 받아 주세요" 다', async () => {
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockRejectedValue(new ApiRequestError(404, 'no verification in progress'));
    const hook = await renderPhoneAuth();

    await sendAndVerify(hook);

    expect(hook.result.current.codeErrorMessage).toBe('Request a verification code first.');
    expect(useToastStore.getState().current).toBeNull();
  });

  it('실패 누적 잠금(429 too many attempts)은 인증번호 칸에 붙인다', async () => {
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockRejectedValue(new ApiRequestError(429, 'too many attempts'));
    const hook = await renderPhoneAuth();

    await sendAndVerify(hook);

    expect(hook.result.current.codeErrorMessage).toBe(
      'Too many failed attempts. Please request a new code.',
    );
  });

  it('번호 잠금(429 too many attempts, retry in {n}s)은 다시 받으라고 하지 않고 기다리라고 한다', async () => {
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockRejectedValue(new ApiRequestError(429, 'too many attempts, retry in 3500s'));
    const hook = await renderPhoneAuth();

    await sendAndVerify(hook);

    expect(hook.result.current.codeErrorMessage).toBe(
      'Too many attempts. Please try again in 59 min.',
    );
    expect(hook.result.current.codeErrorMessage?.toLowerCase()).not.toContain('new code');
  });

  it('확인 중에 입력이 바뀌어도 가입 티켓을 버리지 않는다 — 서버가 코드를 이미 소비했다', async () => {
    const pending = deferred<PhoneAuthVerifyOutcome>();
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockReturnValue(pending.promise);
    const hook = await renderPhoneAuth();
    await sendCodeFor(hook);
    await tapVerifyNoWait(hook);

    await act(async () => {
      hook.result.current.onCodeChange('12345');
    });
    await act(async () => {
      pending.resolve({ kind: 'signupRequired', ticket: 'stk-1', suggestedHandle: null });
    });

    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('화면이 내려간 뒤 도착한 결과는 무시한다', async () => {
    const pending = deferred<PhoneAuthVerifyOutcome>();
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockReturnValue(pending.promise);
    const hook = await renderPhoneAuth();
    await sendCodeFor(hook);
    await tapVerifyNoWait(hook);

    await hook.unmount();
    await act(async () => {
      pending.resolve({ kind: 'signupRequired', ticket: 'stk-1', suggestedHandle: null });
    });

    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe('usePhoneAuth · 다시 받기 (2026-10-31)', () => {
  it('다시 받기가 실패하면(429 쿨다운 · 토스트) 틀렸다는 오류를 지우지 않는다 — 같은 코드로 또 확인하지 못하게', async () => {
    mockRequest.mockResolvedValueOnce({ devCode: '000000', expiresInSec: 180 });
    mockVerify.mockRejectedValueOnce(new ApiRequestError(400, 'code mismatch'));
    const hook = await renderPhoneAuth();
    await sendAndVerify(hook);
    expect(hook.result.current.codeErrorMessage).toBe('Invalid verification code.');

    mockRequest.mockRejectedValueOnce(new ApiRequestError(429, 'resend available in 20s'));
    await act(async () => {
      await hook.result.current.onResendCode();
    });

    expect(useToastStore.getState().current).toBe(
      'Please wait a moment before requesting another code.',
    );
    // 오류가 남아 있어야 화면이 '확인' 을 꺼 둔다(틀린 코드가 칸에 그대로다).
    expect(hook.result.current.codeErrorMessage).toBe('Invalid verification code.');
    expect(hook.result.current.code).toBe('000000');
  });

  it('다시 받기가 성공하면 그때 오류를 지우고 칸을 새 코드로 바꾼다', async () => {
    mockRequest.mockResolvedValueOnce({ devCode: '000000', expiresInSec: 180 });
    mockVerify.mockRejectedValueOnce(new ApiRequestError(400, 'code mismatch'));
    const hook = await renderPhoneAuth();
    await sendAndVerify(hook);
    expect(hook.result.current.codeErrorMessage).toBe('Invalid verification code.');

    mockRequest.mockResolvedValueOnce({ expiresInSec: 180 });
    await act(async () => {
      await hook.result.current.onResendCode();
    });

    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(hook.result.current.codeErrorMessage).toBeNull();
    expect(hook.result.current.code).toBe('');
    expect(hook.result.current.codeRequested).toBe(true);
  });

  it('확인 중에는 다시 받기를 보내지 않는다 — 서버가 이미 받은 코드로 결과가 오는 중이다', async () => {
    const pending = deferred<PhoneAuthVerifyOutcome>();
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockReturnValue(pending.promise);
    const hook = await renderPhoneAuth();
    await sendCodeFor(hook);
    await tapVerifyNoWait(hook);

    await act(async () => {
      await hook.result.current.onResendCode();
    });
    expect(mockRequest).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ kind: 'signupRequired', ticket: 'stk-1', suggestedHandle: null });
    });
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('인증이 끝난 뒤(signedIn)에도 다시 받기를 보내지 않는다', async () => {
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockResolvedValue({ kind: 'signedIn' });
    const hook = await renderPhoneAuth();
    await sendAndVerify(hook);
    expect(hook.result.current.phoneVerified).toBe(true);

    await act(async () => {
      await hook.result.current.onResendCode();
    });

    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(hook.result.current.phoneVerified).toBe(true);
  });
});

describe('usePhoneAuth · 인증번호 칸 입력 (2026-10-31)', () => {
  async function typeCode(hook: Hook, value: string) {
    await act(async () => {
      hook.result.current.onCodeChange(value);
    });
    return hook.result.current.code;
  }

  it('문자 본문을 통째로 붙여 넣으면 인증번호 6자리만 남기고, 그 코드로 확인한다', async () => {
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    mockVerify.mockResolvedValue({ kind: 'signedIn' });
    const hook = await renderPhoneAuth();
    await sendCodeFor(hook);

    expect(await typeCode(hook, '[BINU] 인증번호 [123456] 를 입력해 주세요.')).toBe('123456');
    await tapVerify(hook);

    expect(mockVerify).toHaveBeenCalledWith({ phone: '01096034732', code: '123456' });
  });

  it.each<[string, string]>([
    ['[Web발신]\n[BINU] 인증번호 [654321] 를 입력해 주세요.', '654321'],
    // 본문 앞에 다른 숫자가 있어도 따로 떨어진 6자리를 집는다.
    ['[BINU] 3분 안에 인증번호 [012345] 를 입력해 주세요.', '012345'],
    // 숫자를 치는 평소 입력 — 예전(칸 길이 6)과 같다.
    ['12345', '12345'],
    ['123456', '123456'],
    ['1234567', '123456'],
    ['12 34-56', '123456'],
    ['[BINU]', ''],
    ['', ''],
  ])('%j → %j', async (input, expected) => {
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    const hook = await renderPhoneAuth();
    await sendCodeFor(hook);

    expect(await typeCode(hook, input)).toBe(expected);
  });

  it('틀린 뒤 코드가 그대로인 입력(꽉 찬 칸의 7번째 숫자 · 같은 코드)은 오류를 지우지 않는다', async () => {
    mockRequest.mockResolvedValue({ devCode: '000000', expiresInSec: 180 });
    mockVerify.mockRejectedValueOnce(new ApiRequestError(400, 'code mismatch'));
    const hook = await renderPhoneAuth();
    await sendAndVerify(hook);
    expect(hook.result.current.codeErrorMessage).toBe('Invalid verification code.');

    expect(await typeCode(hook, '0000001')).toBe('000000');
    expect(await typeCode(hook, '000000')).toBe('000000');
    // 오류가 남아 있어야 화면이 '확인' 을 꺼 둔다 — 같은 코드로 오입력 한도를 깎지 않게.
    expect(hook.result.current.codeErrorMessage).toBe('Invalid verification code.');
  });

  it('틀린 코드가 든 칸 끝에 문자 본문을 붙여 넣으면 새 코드를 집고 오류를 지운다', async () => {
    mockRequest.mockResolvedValue({ devCode: '000000', expiresInSec: 180 });
    mockVerify.mockRejectedValueOnce(new ApiRequestError(400, 'code mismatch'));
    const hook = await renderPhoneAuth();
    await sendAndVerify(hook);

    expect(await typeCode(hook, '000000[BINU] 인증번호 [123456] 를 입력해 주세요.')).toBe('123456');
    expect(hook.result.current.codeErrorMessage).toBeNull();
  });

  it('숫자 6자리가 아니면 눌러도 확인하지 않는다(dev_code 가 숫자가 아니어도)', async () => {
    mockRequest.mockResolvedValue({ devCode: 'ab12cd', expiresInSec: 180 });
    const hook = await renderPhoneAuth();
    await sendCodeFor(hook);
    expect(hook.result.current.code).toBe('ab12cd');

    await tapVerify(hook);

    expect(mockVerify).not.toHaveBeenCalled();
  });
});

describe('classifyPhoneAuthRequestError / classifySmsError', () => {
  it('구 서버(404/405)는 발송 단계에서만 업데이트 안내다', () => {
    expect(classifyPhoneAuthRequestError(new ApiRequestError(404, 'Not Found'))).toEqual({
      target: 'toast',
      message: 'The server needs an update. Please try again later.',
    });
    expect(classifyPhoneAuthRequestError(new ApiRequestError(405, 'Method Not Allowed'))).toEqual(
      classifyPhoneAuthRequestError(new ApiRequestError(404, 'Not Found')),
    );
    // 그 밖은 공통 분류를 그대로 쓴다.
    expect(classifyPhoneAuthRequestError(new ApiRequestError(400, 'invalid phone number'))).toEqual(
      classifySmsError(new ApiRequestError(400, 'invalid phone number')),
    );
  });

  it('서버 문구별 자리 · 문구', () => {
    const cases: readonly (readonly [string, 'phone' | 'code' | 'toast', string])[] = [
      ['invalid phone number', 'phone', 'Enter a valid phone number.'],
      ['resend available in 42s', 'toast', 'Please wait a moment before requesting another code.'],
      ['code mismatch', 'code', 'Invalid verification code.'],
      ['code expired', 'code', 'Verification code has expired. Please request a new one.'],
      ['too many attempts', 'code', 'Too many failed attempts. Please request a new code.'],
      ['no verification in progress', 'code', 'Request a verification code first.'],
      ['sms send failed: boom', 'toast', 'Could not send the code. Please try again in a moment.'],
      ['???', 'toast', 'Something went wrong. Please try again later.'],
    ];
    for (const [detail, target, message] of cases) {
      expect(classifySmsError(new ApiRequestError(400, detail))).toEqual({ target, message });
    }
    // 번호 잠금 — 'too many' 보다 먼저 잡혀 기다릴 분을 말한다(올림 · 최소 1분).
    const lockCases: readonly (readonly [string, string])[] = [
      ['too many attempts, retry in 3600s', 'Too many attempts. Please try again in 60 min.'],
      ['too many attempts, retry in 61s', 'Too many attempts. Please try again in 2 min.'],
      ['too many attempts, retry in 60s', 'Too many attempts. Please try again in 1 min.'],
      ['too many attempts, retry in 1s', 'Too many attempts. Please try again in 1 min.'],
    ];
    for (const [detail, message] of lockCases) {
      expect(classifySmsError(new ApiRequestError(429, detail))).toEqual({
        target: 'code',
        message,
      });
    }
    // 발송 대기 — 1분까지는 예전 '잠시 후' 문구, 넘으면 분으로.
    const resendCases: readonly (readonly [string, string])[] = [
      ['resend available in 1s', 'Please wait a moment before requesting another code.'],
      ['resend available in 60s', 'Please wait a moment before requesting another code.'],
      ['resend available in 61s', 'Please request a new code in 2 min.'],
      ['resend available in 3599s', 'Please request a new code in 60 min.'],
    ];
    for (const [detail, message] of resendCases) {
      expect(classifySmsError(new ApiRequestError(429, detail))).toEqual({
        target: 'toast',
        message,
      });
    }
    expect(classifySmsError(new TypeError('Network request failed'))).toEqual({
      target: 'toast',
      message: 'Check your internet connection and try again.',
    });
  });

  it('한국어 표시', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(classifyPhoneAuthRequestError(new ApiRequestError(404, 'Not Found')).message).toBe(
      '서버 업데이트가 필요해요. 잠시 후 다시 시도해 주세요.',
    );
    expect(classifySmsError(new ApiRequestError(400, 'code mismatch')).message).toBe(
      '인증번호가 일치하지 않아요.',
    );
    expect(
      classifySmsError(new ApiRequestError(429, 'too many attempts, retry in 3500s')).message,
    ).toBe('인증 시도가 너무 많아요. 59분 뒤에 다시 시도해 주세요.');
    expect(classifySmsError(new ApiRequestError(429, 'too many attempts')).message).toBe(
      '시도 횟수를 초과했어요. 인증번호를 다시 받아 주세요.',
    );
    expect(classifySmsError(new ApiRequestError(429, 'resend available in 3500s')).message).toBe(
      '59분 뒤에 다시 요청해 주세요.',
    );
    expect(classifySmsError(new ApiRequestError(429, 'resend available in 42s')).message).toBe(
      '잠시 후 인증번호를 다시 요청해 주세요.',
    );
  });
});
