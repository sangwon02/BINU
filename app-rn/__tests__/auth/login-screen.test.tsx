/**
 * 로그인 화면(`(auth)/login.tsx`) — 휴대폰 번호 + 인증번호 (2026-10-27).
 *
 * 지키는 것: 비밀번호 · '로그인 상태 유지' · 비밀번호 재설정 링크가 없다 · 부제가 "로그인하거나
 * 가입할 수 있어요" 다 · store.error(강제 로그아웃 사유 · 계정 전환 취소)를 그린다 · 그 밖의
 * 실패를 '비밀번호 오류' 로 보여 주지 않는다 · 번호를 넣고 발송하면 dev_code 로 칸만 채우고,
 * 인증번호 칸 아래 '확인' 을 눌러야 확인해 처음 보는 번호는 약관으로 간다(2026-10-30 · 6자리가
 * 차도 저절로 넘어가지 않는다) · '확인' 은 받기 전 · 6자리 미만 · 확인 중 · 틀린 오류가 떠 있을 때 ·
 * 다시 받는 중에는 꺼져 있고 확인 중엔
 * '확인 중…' 이다 · '이전' 은 뒤로 간다 · 자판이 올라오면 스크롤 영역을 줄이고
 * 인증번호 칸을 그 아래 오류 · '다시 받기' 까지 끌어올린다(창이 줄지 않는 앱이라 작은 폰에서 가린다) ·
 * 인증번호 칸은 '확인' 버튼까지 끌어올리되 칸 윗변은 넘기지 않는다 ·
 * 번호 칸은 '인증번호 받기' 와 화면 안내까지 끌어올리되 번호 칸 윗변은 넘기지 않는다(안내가 없으면
 * 그 빈 자리까지 올리지 않는다) · 자판이 내려가면 맨 위로 되돌린다 · 인증번호를 보내면 인증번호
 * 칸으로 포커스를 옮긴다(dev_code 로 채워졌으면 옮기지 않는다) · '확인' 을 누르면 확인에 들어가기
 * 전에(칸이 잠기기 전에) 자판을 내린다 — 안드로이드는 잠긴 뒤엔 내릴 길이 없어 자판이 약관을 덮었다 · 틀린 인증번호
 * (칸 오류)면 칸이 다시 열릴 때 포커스를 돌려준다(토스트로 가는 오류는 아니다) · 틀린 뒤 다시
 * 받기가 실패해도 오류가 남아 '확인' 이 꺼져 있다 · 숫자가 아닌 6글자로는 '확인' 이 켜지지 않고,
 * 문자 본문을 붙여 넣으면 6자리만 남는다 · '다시 받기' 는 확인 중 · 인증 뒤에 꺼진다(2026-10-31).
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import React from 'react';
import { Dimensions, Keyboard, ScrollView, StyleSheet, TextInput } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { ApiRequestError } from '@/api/client';
import LoginRoute from '@/app/(auth)/login';
import { useToastStore } from '@/components/toast';
import { ACCOUNT_SWITCH_CANCELLED } from '@/features/auth/auth-actions';
import {
  VerifyPhoneView,
  type VerifyPhoneViewProps,
} from '@/features/auth/components/verify-phone-view';
import { useLanguageStore } from '@/features/i18n/language-store';
import { SESSION_SUPERSEDED_MESSAGE } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));

const mockRequest = jest.fn();
const mockVerify = jest.fn();
jest.mock('@/api/hooks/useAuth', () => ({
  usePhoneAuthRequestCode: () => ({ mutateAsync: mockRequest, isPending: false }),
  usePhoneAuthVerify: () => ({ mutateAsync: mockVerify, isPending: false }),
}));

beforeEach(() => {
  mockRequest.mockReset();
  mockVerify.mockReset();
  (router.push as jest.Mock).mockReset();
  (router.back as jest.Mock).mockReset();
});

afterEach(() => {
  useAuthStore.setState({ error: null });
  jest.restoreAllMocks();
});

type Rendered = Awaited<ReturnType<typeof render>>;

/** '확인' 버튼이 꺼져 있는지(AuthPrimaryButton 의 accessibilityState). */
function verifyDisabled(view: Rendered): boolean {
  return Boolean(view.getByTestId('verify-phone-verify').props.accessibilityState?.disabled);
}

/** TextInput 목의 focus 는 공유 jest.fn 이라 앞 테스트(틀린 뒤 다시 포커스 등)의 호출 기록을 비운다. */
function spyFocus() {
  const focus = jest.spyOn(TextInput.prototype, 'focus');
  focus.mockClear();
  return focus;
}

describe('로그인 화면 · 구성', () => {
  it('번호 · 인증번호 칸만 있다 — 비밀번호 · 로그인 상태 유지 · 재설정 링크가 없다', async () => {
    const view = await render(<LoginRoute />);
    expect(view.getByTestId('verify-phone-phone')).toBeTruthy();
    expect(view.getByTestId('verify-phone-code')).toBeTruthy();
    expect(view.getByTestId('verify-phone-send-code')).toBeTruthy();
    expect(view.queryByTestId('login-password')).toBeNull();
    expect(view.queryByText('Keep me signed in')).toBeNull();
    expect(view.queryByTestId('login-forgot-password')).toBeNull();
    expect(view.queryByText('Reset password')).toBeNull();
    // '확인' 으로 인증이 끝나면 알아서 넘어간다 — 누를 일이 없는 '계속' 버튼은 그리지 않는다.
    expect(view.queryByTestId('verify-phone-continue')).toBeNull();
    // '확인' 은 인증번호 칸 아래에 늘 있고, 인증번호를 받기 전에는 꺼져 있다.
    expect(within(view.getByTestId('verify-phone-verify')).getByText('Confirm')).toBeTruthy();
    expect(verifyDisabled(view)).toBe(true);
    expect(view.queryByTestId('verify-phone-notice')).toBeNull();
    await view.unmount();
  });

  it('부제는 로그인과 가입을 함께 안내한다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await render(<LoginRoute />);
    expect(view.getByText('휴대폰 번호로 로그인하거나\n가입할 수 있어요.')).toBeTruthy();
    await view.unmount();
  });

  it("'이전' 은 뒤로 간다", async () => {
    const view = await render(<LoginRoute />);
    await fireEvent.press(view.getByTestId('verify-phone-previous'));
    expect(router.back).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});

describe('로그인 화면 · 나라 선택', () => {
  it('미국을 고르면 +1 번호로 받고 확인한다 — 받은 뒤에는 나라도 잠긴다', async () => {
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockResolvedValue({ kind: 'signedIn' });
    const view = await render(<LoginRoute />);
    const sendDisabled = () =>
      Boolean(view.getByTestId('verify-phone-send-code').props.accessibilityState?.disabled);

    await fireEvent.changeText(view.getByTestId('verify-phone-phone'), '4155550123');
    expect(sendDisabled()).toBe(true);
    await fireEvent.press(view.getByTestId('verify-phone-country-US'));
    expect(view.getByTestId('verify-phone-phone').props.value).toBe('4155550123');
    expect(sendDisabled()).toBe(false);

    await fireEvent.press(view.getByTestId('verify-phone-send-code'));
    expect(mockRequest).toHaveBeenCalledWith('+14155550123');
    await waitFor(() => expect(verifyDisabled(view)).toBe(false));
    expect(view.getByTestId('verify-phone-country-KR').props.accessibilityState).toEqual({
      selected: false,
      disabled: true,
    });

    await fireEvent.press(view.getByTestId('verify-phone-verify'));
    expect(mockVerify).toHaveBeenCalledWith({ phone: '+14155550123', code: '123456' });
    await view.unmount();
  });
});

describe('로그인 화면 · store.error', () => {
  it('다른 기기 로그인으로 쫓겨난 사유를 보여 준다', async () => {
    useAuthStore.setState({ error: SESSION_SUPERSEDED_MESSAGE });
    const view = await render(<LoginRoute />);
    expect(view.getByTestId('verify-phone-notice').props.children).toBe(
      'You were signed out because this account signed in on another device.',
    );
    await view.unmount();
  });

  it('계정 전환 취소를 안내한다', async () => {
    useAuthStore.setState({ error: ACCOUNT_SWITCH_CANCELLED });
    const view = await render(<LoginRoute />);
    expect(view.getByTestId('verify-phone-notice').props.children).toBe(
      'Sign-in cancelled. The chats on this device were kept.',
    );
    await view.unmount();
  });

  it('그 밖의 실패는 일반 문구 — 비밀번호 오류로 보이지 않는다', async () => {
    useAuthStore.setState({ error: 'The server did not return an access token.' });
    const view = await render(<LoginRoute />);
    const notice = view.getByTestId('verify-phone-notice').props.children as string;
    expect(notice).toBe('Sign-in failed. Please try again in a moment.');
    expect(notice.toLowerCase()).not.toContain('password');
    await view.unmount();
  });
});

describe('로그인 화면 · 흐름', () => {
  it("번호를 넣고 발송하면 dev_code 로 칸만 채우고, '확인' 을 눌러야 확인해 처음 보는 번호는 약관으로 간다", async () => {
    mockRequest.mockResolvedValue({ devCode: '123456', expiresInSec: 180 });
    mockVerify.mockResolvedValue({
      kind: 'signupRequired',
      ticket: 'stk-1',
      suggestedHandle: 'user_k2m9qa',
    });
    const view = await render(<LoginRoute />);

    await fireEvent.changeText(view.getByTestId('verify-phone-phone'), '01096034732');
    await fireEvent.press(view.getByTestId('verify-phone-send-code'));

    expect(mockRequest).toHaveBeenCalledWith('01096034732');
    // 인증번호가 화면에 채워지고 '확인' 이 켜진다 — 아직 확인하지도, 넘어가지도 않는다.
    expect(view.getByTestId('verify-phone-code').props.value).toBe('123456');
    expect(verifyDisabled(view)).toBe(false);
    expect(mockVerify).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();

    await fireEvent.press(view.getByTestId('verify-phone-verify'));

    expect(mockVerify).toHaveBeenCalledTimes(1);
    expect(mockVerify).toHaveBeenCalledWith({ phone: '01096034732', code: '123456' });
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/(auth)/terms',
      params: { ticket: 'stk-1', suggested: 'user_k2m9qa' },
    });
    await view.unmount();
  });

  it("6자리 미만이면 '확인' 이 꺼져 있고, 6자리를 쳐도 누를 때까지 확인하지 않는다", async () => {
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    mockVerify.mockResolvedValue({ kind: 'signedIn' });
    const view = await render(<LoginRoute />);
    try {
      await fireEvent.changeText(view.getByTestId('verify-phone-phone'), '01096034732');
      await fireEvent.press(view.getByTestId('verify-phone-send-code'));
      expect(verifyDisabled(view)).toBe(true);

      await fireEvent.changeText(view.getByTestId('verify-phone-code'), '12345');
      expect(verifyDisabled(view)).toBe(true);
      await fireEvent.press(view.getByTestId('verify-phone-verify'));
      expect(mockVerify).not.toHaveBeenCalled();

      await fireEvent.changeText(view.getByTestId('verify-phone-code'), '123456');
      expect(verifyDisabled(view)).toBe(false);
      expect(mockVerify).not.toHaveBeenCalled();

      await fireEvent.press(view.getByTestId('verify-phone-verify'));
      expect(mockVerify).toHaveBeenCalledWith({ phone: '01096034732', code: '123456' });
      expect(view.getByTestId('verify-phone-verified')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  it('인증번호가 틀리면 인증번호 칸 아래에 알린다', async () => {
    mockRequest.mockResolvedValue({ devCode: '000000', expiresInSec: 180 });
    mockVerify.mockRejectedValue(new ApiRequestError(400, 'code mismatch'));
    const view = await render(<LoginRoute />);

    await fireEvent.changeText(view.getByTestId('verify-phone-phone'), '01096034732');
    await fireEvent.press(view.getByTestId('verify-phone-send-code'));
    await fireEvent.press(view.getByTestId('verify-phone-verify'));

    expect(view.getByTestId('verify-phone-code-error').props.children).toBe(
      'Invalid verification code.',
    );
    expect(router.push).not.toHaveBeenCalled();
    // 같은 코드로 또 누르지 못한다 — 고치면 오류가 지워지고 다시 켜진다.
    expect(verifyDisabled(view)).toBe(true);
    await fireEvent.changeText(view.getByTestId('verify-phone-code'), '111111');
    expect(view.queryByTestId('verify-phone-code-error')).toBeNull();
    expect(verifyDisabled(view)).toBe(false);
    await view.unmount();
  });

  it("틀린 뒤 다시 받기가 실패해도(429 쿨다운) 오류가 남아 '확인' 이 꺼져 있다 (2026-10-31)", async () => {
    mockRequest.mockResolvedValueOnce({ devCode: '000000', expiresInSec: 180 });
    mockVerify.mockRejectedValue(new ApiRequestError(400, 'code mismatch'));
    const view = await render(<LoginRoute />);
    try {
      await fireEvent.changeText(view.getByTestId('verify-phone-phone'), '01096034732');
      await fireEvent.press(view.getByTestId('verify-phone-send-code'));
      await fireEvent.press(view.getByTestId('verify-phone-verify'));
      expect(verifyDisabled(view)).toBe(true);

      mockRequest.mockRejectedValueOnce(new ApiRequestError(429, 'resend available in 20s'));
      await fireEvent.press(view.getByTestId('verify-phone-resend-code'));

      expect(mockRequest).toHaveBeenCalledTimes(2);
      expect(useToastStore.getState().current).toBe(
        'Please wait a moment before requesting another code.',
      );
      // 틀린 코드가 칸에 그대로다 — 오류가 지워지면 같은 코드로 또 눌러 오입력 한도만 깎는다.
      expect(view.getByTestId('verify-phone-code').props.value).toBe('000000');
      expect(view.getByTestId('verify-phone-code-error').props.children).toBe(
        'Invalid verification code.',
      );
      expect(verifyDisabled(view)).toBe(true);
      await fireEvent.press(view.getByTestId('verify-phone-verify'));
      expect(mockVerify).toHaveBeenCalledTimes(1);
    } finally {
      useToastStore.setState({ current: null });
      await view.unmount();
    }
  });

  it("문자 본문을 인증번호 칸에 붙여 넣으면 6자리만 남고 '확인' 이 켜진다 (2026-10-31)", async () => {
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    mockVerify.mockResolvedValue({ kind: 'signedIn' });
    const body = '[Web발신]\n[BINU] 인증번호 [123456] 를 입력해 주세요.';
    const view = await render(<LoginRoute />);
    try {
      await fireEvent.changeText(view.getByTestId('verify-phone-phone'), '01096034732');
      await fireEvent.press(view.getByTestId('verify-phone-send-code'));
      // 칸이 본문을 먼저 잘라 버리지 않게 길이 상한이 본문보다 길다(잘리면 '[Web발' 만 남았다).
      expect(view.getByTestId('verify-phone-code').props.maxLength).toBeGreaterThanOrEqual(
        body.length,
      );

      await fireEvent.changeText(view.getByTestId('verify-phone-code'), body);

      expect(view.getByTestId('verify-phone-code').props.value).toBe('123456');
      expect(verifyDisabled(view)).toBe(false);
      await fireEvent.press(view.getByTestId('verify-phone-verify'));
      expect(mockVerify).toHaveBeenCalledWith({ phone: '01096034732', code: '123456' });
    } finally {
      await view.unmount();
    }
  });
});

describe('로그인 화면 · 자판', () => {
  /** 등록된 키보드 리스너를 잡아 두고 직접 발화시킨다(use-composer-bottom-inset 테스트와 같은 방식). */
  function captureKeyboardListeners() {
    const handlers: Record<string, (event: unknown) => void> = {};
    const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      cb: (event: unknown) => void,
    ) => {
      handlers[event] = cb;
      return { remove: jest.fn() };
    }) as unknown as typeof Keyboard.addListener);
    return { handlers, spy };
  }

  function layout(y: number, height: number) {
    return { nativeEvent: { layout: { x: 0, y, width: 375, height } } };
  }

  it('자판 높이만큼 스크롤 영역을 줄이고 인증번호 칸 묶음(오류 · 다시 받기 포함)을 끌어올린다', async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    mockVerify.mockRejectedValue(new ApiRequestError(400, 'code mismatch'));
    const view = await render(
      <SafeAreaInsetsContext.Provider value={{ top: 20, right: 0, bottom: 34, left: 0 }}>
        <LoginRoute />
      </SafeAreaInsetsContext.Provider>,
    );
    try {
      const scroll = view.getByTestId('verify-phone-scroll');
      // '이전' 까지 스크롤 안에 있다 — 자판이 닫혀 있으면 flexGrow 스페이서가 바닥에 붙인다.
      expect(within(scroll).getByTestId('verify-phone-previous')).toBeTruthy();
      expect(StyleSheet.flatten(scroll.props.style).marginBottom).toBe(0);

      await fireEvent.changeText(view.getByTestId('verify-phone-phone'), '01096034732');
      await fireEvent.press(view.getByTestId('verify-phone-send-code'));
      await fireEvent.changeText(view.getByTestId('verify-phone-code'), '000000');
      await fireEvent.press(view.getByTestId('verify-phone-verify'));
      // 틀렸다는 안내는 인증번호 칸 묶음 안에 있어 칸과 함께 끌어올려진다.
      const codeBlock = view.getByTestId('verify-phone-code-block');
      expect(within(codeBlock).getByTestId('verify-phone-code-error')).toBeTruthy();
      expect(within(codeBlock).getByTestId('verify-phone-resend-code')).toBeTruthy();

      await fireEvent(codeBlock, 'layout', layout(330, 150));
      await fireEvent(view.getByTestId('verify-phone-code'), 'focus');
      const keyboardHeight = 336;
      await act(async () =>
        (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
          endCoordinates: {
            screenY: Dimensions.get('screen').height - keyboardHeight,
            height: keyboardHeight,
          },
        }),
      );
      // 하단 안전영역(34)은 SafeAreaView 가 이미 비웠다 — 자판 336 − 34.
      expect(
        StyleSheet.flatten(view.getByTestId('verify-phone-scroll').props.style).marginBottom,
      ).toBe(keyboardHeight - 34);

      // 줄어든 영역(300)에 묶음 바닥(330 + 150) + 여백 24 가 들어오게 스크롤한다.
      await fireEvent(view.getByTestId('verify-phone-scroll'), 'layout', layout(0, 300));
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 330 + 150 + 24 - 300, animated: true });

      await act(async () => (handlers.keyboardWillHide ?? handlers.keyboardDidHide)?.(undefined));
      expect(
        StyleSheet.flatten(view.getByTestId('verify-phone-scroll').props.style).marginBottom,
      ).toBe(0);
      // 끌어올린 자리를 맨 위로 되돌린다 — iOS 는 영역이 다시 커져도 스크롤 위치를 자르지 않아서,
      // 그냥 두면 아래가 빈 채 제목이 잘려 있다.
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });
    } finally {
      await view.unmount();
      scrollTo.mockRestore();
      spy.mockRestore();
    }
  });

  it("인증번호 칸은 '확인' 버튼까지 끌어올리되, 칸 묶음 윗변은 넘기지 않는다", async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    const view = await render(
      <SafeAreaInsetsContext.Provider value={{ top: 20, right: 0, bottom: 34, left: 0 }}>
        <LoginRoute />
      </SafeAreaInsetsContext.Provider>,
    );
    try {
      await fireEvent.changeText(view.getByTestId('verify-phone-phone'), '01096034732');
      await fireEvent.press(view.getByTestId('verify-phone-send-code'));
      // '확인' 은 인증번호 칸 묶음 밖(바로 아래)에 있다 — 확인 중 · 오류로 묶음이 커져도 버튼은 따로 잰다.
      const verifyBlock = view.getByTestId('verify-phone-verify-block');
      expect(within(verifyBlock).getByTestId('verify-phone-verify')).toBeTruthy();
      expect(
        within(view.getByTestId('verify-phone-code-block')).queryByTestId('verify-phone-verify'),
      ).toBeNull();

      await fireEvent(view.getByTestId('verify-phone-code-block'), 'layout', layout(330, 118)); // ~448
      await fireEvent(verifyBlock, 'layout', layout(464, 56)); // 464 ~ 520
      await fireEvent(view.getByTestId('verify-phone-code'), 'focus');
      const keyboardHeight = 336;
      await act(async () =>
        (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
          endCoordinates: {
            screenY: Dimensions.get('screen').height - keyboardHeight,
            height: keyboardHeight,
          },
        }),
      );

      // 영역 300 — 버튼 바닥(520) + 24 가 들어오게 올린다(칸 묶음만이면 448 + 24 − 300 = 172).
      await fireEvent(view.getByTestId('verify-phone-scroll'), 'layout', layout(0, 300));
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 520 + 24 - 300, animated: true });

      // 영역 180 — 둘 다는 안 들어간다. 칸 묶음 윗변(330)이 영역 맨 위에 오는 데까지만.
      await fireEvent(view.getByTestId('verify-phone-scroll'), 'layout', layout(0, 180));
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 330, animated: true });
    } finally {
      await view.unmount();
      scrollTo.mockRestore();
      spy.mockRestore();
    }
  });

  it("번호 칸은 '인증번호 받기' 와 화면 안내까지 끌어올리되, 번호 칸 윗변은 넘기지 않는다", async () => {
    useAuthStore.setState({ error: SESSION_SUPERSEDED_MESSAGE });
    const { handlers, spy } = captureKeyboardListeners();
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    const view = await render(
      <SafeAreaInsetsContext.Provider value={{ top: 20, right: 0, bottom: 34, left: 0 }}>
        <LoginRoute />
      </SafeAreaInsetsContext.Provider>,
    );
    try {
      // 번호를 넣고 바로 누를 버튼은 번호 칸 묶음 안에 있어 칸과 함께 끌어올려진다.
      const phoneBlock = view.getByTestId('verify-phone-phone-block');
      expect(within(phoneBlock).getByTestId('verify-phone-send-code')).toBeTruthy();
      const noticeBlock = view.getByTestId('verify-phone-notice-block');
      expect(within(noticeBlock).getByTestId('verify-phone-notice')).toBeTruthy();

      await fireEvent(phoneBlock, 'layout', layout(222, 154)); // 222 ~ 376
      await fireEvent(noticeBlock, 'layout', layout(486, 33)); // 486 ~ 519
      await fireEvent(view.getByTestId('verify-phone-phone'), 'focus');
      const keyboardHeight = 336;
      await act(async () =>
        (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
          endCoordinates: {
            screenY: Dimensions.get('screen').height - keyboardHeight,
            height: keyboardHeight,
          },
        }),
      );

      // 영역 400 — 번호 묶음(376 + 24)은 이미 들어오고, 안내 바닥(519) + 24 가 들어오게 올린다.
      await fireEvent(view.getByTestId('verify-phone-scroll'), 'layout', layout(0, 400));
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 519 + 24 - 400, animated: true });

      // 영역 280 — 둘 다는 안 들어간다. 번호 묶음 윗변(222)이 영역 맨 위에 오는 데까지만.
      await fireEvent(view.getByTestId('verify-phone-scroll'), 'layout', layout(0, 280));
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 222, animated: true });
    } finally {
      await view.unmount();
      scrollTo.mockRestore();
      spy.mockRestore();
    }
  });

  it('안내가 없으면 번호 칸은 빈 안내 자리(높이 0)까지 올리지 않는다 — 번호 묶음이 들어오면 스크롤하지 않는다', async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    scrollTo.mockClear();
    const view = await render(
      <SafeAreaInsetsContext.Provider value={{ top: 20, right: 0, bottom: 34, left: 0 }}>
        <LoginRoute />
      </SafeAreaInsetsContext.Provider>,
    );
    try {
      expect(view.queryByTestId('verify-phone-notice')).toBeNull();
      // 리뷰 실측(S22): 번호 묶음 222~376, 발송 전 인증번호 묶음 398~482, 빈 안내 자리 482, 영역 418.
      await fireEvent(view.getByTestId('verify-phone-phone-block'), 'layout', layout(222, 154));
      await fireEvent(view.getByTestId('verify-phone-code-block'), 'layout', layout(398, 84));
      await fireEvent(view.getByTestId('verify-phone-notice-block'), 'layout', layout(482, 0));
      await fireEvent(view.getByTestId('verify-phone-phone'), 'focus');
      const keyboardHeight = 336;
      await act(async () =>
        (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
          endCoordinates: {
            screenY: Dimensions.get('screen').height - keyboardHeight,
            height: keyboardHeight,
          },
        }),
      );
      await fireEvent(view.getByTestId('verify-phone-scroll'), 'layout', layout(0, 418));
      // 376 + 24 − 418 < 0 — 빈 안내를 셈에 넣으면 482 + 24 − 418 = 88 만큼 제목이 밀려났다.
      expect(scrollTo).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
      scrollTo.mockRestore();
      spy.mockRestore();
    }
  });

  it('인증번호를 보내면 인증번호 칸으로 포커스를 옮긴다 — 번호 칸 자판이 남아도 그 칸이 끌어올려진다', async () => {
    const focus = spyFocus();
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    const view = await render(<LoginRoute />);
    try {
      await fireEvent.changeText(view.getByTestId('verify-phone-phone'), '01096034732');
      expect(focus).not.toHaveBeenCalled();

      await fireEvent.press(view.getByTestId('verify-phone-send-code'));
      await waitFor(() => expect(focus).toHaveBeenCalledTimes(1));
      expect((focus.mock.contexts[0] as TextInput).props.testID).toBe('verify-phone-code');
      // dev_code 가 없으면 자판은 그대로 둔다 — 인증번호 칸이 이어받는다.
      expect(dismiss).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
      focus.mockRestore();
    }
  });

  it("dev_code 로 이미 채워졌으면 포커스를 옮기지 않고 자판을 내린다 — 번호 칸이 잠기기 전에. 확인은 '확인' 을 누를 때까지 하지 않는다", async () => {
    const focus = spyFocus();
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    mockRequest.mockResolvedValue({ devCode: '000000', expiresInSec: 180 });
    // 가입된 번호로 끝낸다 — 틀린 결과면 칸에 포커스를 돌려준다(아래 테스트).
    mockVerify.mockResolvedValue({ kind: 'signedIn' });
    const view = await render(<LoginRoute />);
    try {
      await fireEvent.changeText(view.getByTestId('verify-phone-phone'), '01096034732');
      await fireEvent.press(view.getByTestId('verify-phone-send-code'));
      // 번호 칸이 포커스를 쥐고 있을 때(잠기기 전) 내린다 — 주인 없는 자판이 '확인' 을 가리지 않게.
      await waitFor(() => expect(dismiss).toHaveBeenCalledTimes(1));
      expect(view.getByTestId('verify-phone-phone').props.editable).toBe(false);
      // 칸은 채워졌지만 열려 있다(고칠 수 있다) — 저절로 확인해 잠그지 않는다.
      expect(view.getByTestId('verify-phone-code').props.value).toBe('000000');
      expect(view.getByTestId('verify-phone-code').props.editable).toBe(true);
      // 한 프레임(requestAnimationFrame) 뒤까지 기다려도 확인도 포커스도 하지 않는다.
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(mockVerify).not.toHaveBeenCalled();
      expect(focus).not.toHaveBeenCalled();

      await fireEvent.press(view.getByTestId('verify-phone-verify'));
      expect(mockVerify).toHaveBeenCalledTimes(1);
      // 누를 때 한 번 더 내린다(이미 내려가 있으면 아무 일도 없다) — 확인보다 먼저.
      expect(dismiss).toHaveBeenCalledTimes(2);
      expect(dismiss.mock.invocationCallOrder[1]).toBeLessThan(
        mockVerify.mock.invocationCallOrder[0],
      );
      expect(view.getByTestId('verify-phone-verified')).toBeTruthy();
    } finally {
      await view.unmount();
      focus.mockRestore();
    }
  });

  it("인증번호를 치고 '확인' 을 누르면 그 전에 자판을 내리고, 처음 보는 번호는 자판 없이 약관으로 간다", async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    mockVerify.mockResolvedValue({
      kind: 'signupRequired',
      ticket: 'stk-1',
      suggestedHandle: null,
    });
    const view = await render(<LoginRoute />);
    try {
      await fireEvent.changeText(view.getByTestId('verify-phone-phone'), '01096034732');
      await fireEvent.press(view.getByTestId('verify-phone-send-code'));
      await fireEvent.changeText(view.getByTestId('verify-phone-code'), '12345');
      expect(dismiss).not.toHaveBeenCalled();

      // 6자리가 차도 자판 · 화면은 그대로다 — 누를 때까지 확인하지 않는다.
      await fireEvent.changeText(view.getByTestId('verify-phone-code'), '123456');
      expect(dismiss).not.toHaveBeenCalled();
      expect(mockVerify).not.toHaveBeenCalled();

      await fireEvent.press(view.getByTestId('verify-phone-verify'));
      await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1));
      expect(dismiss).toHaveBeenCalledTimes(1);
      expect(dismiss.mock.invocationCallOrder[0]).toBeLessThan(
        mockVerify.mock.invocationCallOrder[0],
      );
    } finally {
      await view.unmount();
    }
  });

  it('틀린 인증번호면 칸에 포커스를 돌려준다 — 확인 전에 내린 자판도 다시 뜬다', async () => {
    const focus = spyFocus();
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    mockVerify.mockRejectedValue(new ApiRequestError(400, 'code mismatch'));
    const view = await render(<LoginRoute />);
    try {
      await fireEvent.changeText(view.getByTestId('verify-phone-phone'), '01096034732');
      await fireEvent.press(view.getByTestId('verify-phone-send-code'));
      await waitFor(() => expect(focus).toHaveBeenCalledTimes(1)); // 빈 인증번호 칸으로

      await fireEvent.changeText(view.getByTestId('verify-phone-code'), '000000');
      await fireEvent.press(view.getByTestId('verify-phone-verify'));
      await waitFor(() => expect(view.getByTestId('verify-phone-code-error')).toBeTruthy());
      await waitFor(() => expect(focus).toHaveBeenCalledTimes(2));
      expect((focus.mock.contexts[1] as TextInput).props.testID).toBe('verify-phone-code');
    } finally {
      await view.unmount();
      focus.mockRestore();
    }
  });

  it('토스트로 가는 실패(연결 오류)는 칸에 포커스를 돌려주지 않는다 — 칸 오류만', async () => {
    const focus = spyFocus();
    mockRequest.mockResolvedValue({ expiresInSec: 180 });
    mockVerify.mockRejectedValue(new TypeError('Network request failed'));
    const view = await render(<LoginRoute />);
    try {
      await fireEvent.changeText(view.getByTestId('verify-phone-phone'), '01096034732');
      await fireEvent.press(view.getByTestId('verify-phone-send-code'));
      await waitFor(() => expect(focus).toHaveBeenCalledTimes(1));

      await fireEvent.changeText(view.getByTestId('verify-phone-code'), '000000');
      await fireEvent.press(view.getByTestId('verify-phone-verify'));
      await waitFor(() => expect(mockVerify).toHaveBeenCalledTimes(1));
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(focus).toHaveBeenCalledTimes(1);
      expect(view.queryByTestId('verify-phone-code-error')).toBeNull();
    } finally {
      await view.unmount();
      focus.mockRestore();
    }
  });
});

describe('VerifyPhoneView · 틀린 뒤 다시 포커스', () => {
  const props: VerifyPhoneViewProps = {
    phone: '01012345678',
    country: 'KR',
    code: '123456',
    codeRequested: true,
    phoneVerified: false,
    isRequestingCode: false,
    isVerifyingCode: true,
    phoneErrorMessage: null,
    codeErrorMessage: null,
    onPhoneChange: jest.fn(),
    onCountryChange: jest.fn(),
    onCodeChange: jest.fn(),
    onSendCode: jest.fn(),
    onResendCode: jest.fn(),
    onVerifyCode: jest.fn(),
    onPrevious: jest.fn(),
  };
  const frame = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

  it('오류가 잠금이 풀리기 전에 먼저 와도 기다렸다가, 칸이 다시 열리면 한 번 포커스를 준다', async () => {
    const focus = spyFocus();
    const view = await render(<VerifyPhoneView {...props} />);
    try {
      // 확인 중(잠김)에 오류가 먼저 온다 — 잠긴 칸에는 포커스를 넣지 않는다.
      await view.rerender(
        <VerifyPhoneView {...props} codeErrorMessage="Invalid verification code." />,
      );
      await frame();
      expect(focus).not.toHaveBeenCalled();

      await view.rerender(
        <VerifyPhoneView
          {...props}
          isVerifyingCode={false}
          codeErrorMessage="Invalid verification code."
        />,
      );
      await frame();
      expect(focus).toHaveBeenCalledTimes(1);
      expect((focus.mock.contexts[0] as TextInput).props.testID).toBe('verify-phone-code');

      // 같은 오류가 떠 있는 동안 다시 그려져도(사용자가 칸 밖을 눌러 놓아도) 또 주지 않는다.
      await view.rerender(
        <VerifyPhoneView
          {...props}
          code="12345"
          isVerifyingCode={false}
          codeErrorMessage="Invalid verification code."
        />,
      );
      await frame();
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
      focus.mockRestore();
    }
  });

  it('인증이 끝났거나(잠김) 인증번호를 받기 전이면 오류가 있어도 포커스를 주지 않는다', async () => {
    const focus = spyFocus();
    const view = await render(
      <VerifyPhoneView {...props} isVerifyingCode={false} phoneVerified codeErrorMessage="x" />,
    );
    try {
      await frame();
      await view.rerender(
        <VerifyPhoneView
          {...props}
          code="123456"
          isVerifyingCode={false}
          codeRequested={false}
          codeErrorMessage="x"
        />,
      );
      await frame();
      expect(focus).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
      focus.mockRestore();
    }
  });
});

describe("VerifyPhoneView · '확인' 버튼", () => {
  const base: VerifyPhoneViewProps = {
    phone: '01012345678',
    country: 'KR',
    code: '123456',
    codeRequested: true,
    phoneVerified: false,
    isRequestingCode: false,
    isVerifyingCode: false,
    phoneErrorMessage: null,
    codeErrorMessage: null,
    onPhoneChange: jest.fn(),
    onCountryChange: jest.fn(),
    onCodeChange: jest.fn(),
    onSendCode: jest.fn(),
    onResendCode: jest.fn(),
    onVerifyCode: jest.fn(),
    onPrevious: jest.fn(),
  };

  it("확인 중에는 꺼진 채 '확인 중…' 이고 인증번호 칸이 잠긴다 — 평소엔 '확인'", async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await render(<VerifyPhoneView {...base} />);
    try {
      expect(within(view.getByTestId('verify-phone-verify')).getByText('확인')).toBeTruthy();
      expect(view.getByTestId('verify-phone-code').props.editable).toBe(true);

      await view.rerender(<VerifyPhoneView {...base} isVerifyingCode />);
      expect(within(view.getByTestId('verify-phone-verify')).getByText('확인 중…')).toBeTruthy();
      expect(verifyDisabled(view)).toBe(true);
      expect(view.getByTestId('verify-phone-code').props.editable).toBe(false);
      // '확인 중…' 은 버튼 글자로만 보인다 — 칸 아래에 따로 한 줄 더 그리지 않는다.
      expect(view.getAllByText('확인 중…')).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it.each<[string, Partial<VerifyPhoneViewProps>, boolean]>([
    ['받았고 6자리가 찼다', {}, true],
    ['6자리 미만', { code: '12345' }, false],
    ['인증번호를 받기 전', { codeRequested: false }, false],
    ['확인 중', { isVerifyingCode: true }, false],
    ['인증 완료', { phoneVerified: true }, false],
    ['틀렸다는 오류가 떠 있다', { codeErrorMessage: 'Invalid verification code.' }, false],
    ['다시 받는 중', { isRequestingCode: true }, false],
    // 2026-10-31 — 6글자여도 숫자가 아니면 켜지 않는다(붙여 넣은 문자 본문이 잘린 '[BINU]' 등).
    ['숫자가 아닌 6글자', { code: '[BINU]' }, false],
    ['숫자가 섞인 6글자', { code: '12 456' }, false],
  ])('%s %j → 켜짐 %s', async (_label, overrides, enabled) => {
    const onVerifyCode = jest.fn();
    const view = await render(
      <VerifyPhoneView {...base} {...overrides} onVerifyCode={onVerifyCode} />,
    );
    try {
      expect(verifyDisabled(view)).toBe(!enabled);
      await fireEvent.press(view.getByTestId('verify-phone-verify'));
      expect(onVerifyCode).toHaveBeenCalledTimes(enabled ? 1 : 0);
    } finally {
      await view.unmount();
    }
  });
});

describe("VerifyPhoneView · '다시 받기' (2026-10-31)", () => {
  const base: VerifyPhoneViewProps = {
    phone: '01012345678',
    country: 'KR',
    code: '123456',
    codeRequested: true,
    phoneVerified: false,
    isRequestingCode: false,
    isVerifyingCode: false,
    phoneErrorMessage: null,
    codeErrorMessage: null,
    onPhoneChange: jest.fn(),
    onCountryChange: jest.fn(),
    onCodeChange: jest.fn(),
    onSendCode: jest.fn(),
    onResendCode: jest.fn(),
    onVerifyCode: jest.fn(),
    onPrevious: jest.fn(),
  };

  it.each<[string, Partial<VerifyPhoneViewProps>, boolean]>([
    ['받은 뒤', {}, true],
    ['다시 받는 중', { isRequestingCode: true }, false],
    // 서버가 이미 받은 코드로 결과(세션 · 가입 티켓)가 오는 중 — 새 코드는 문자 · 발송 한도만 쓴다.
    ['확인 중', { isVerifyingCode: true }, false],
    ['인증 완료', { phoneVerified: true }, false],
  ])('%s %j → 누를 수 있음 %s', async (_label, overrides, enabled) => {
    const onResendCode = jest.fn();
    const view = await render(
      <VerifyPhoneView {...base} {...overrides} onResendCode={onResendCode} />,
    );
    try {
      await fireEvent.press(view.getByTestId('verify-phone-resend-code'));
      expect(onResendCode).toHaveBeenCalledTimes(enabled ? 1 : 0);
    } finally {
      await view.unmount();
    }
  });
});
