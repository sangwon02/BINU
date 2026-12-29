/**
 * 가입 화면(`(auth)/signup.tsx`) — 이름 + 선택 @아이디, 비밀번호 없음 (2026-10-27).
 *
 * 지키는 것: 비밀번호 칸이 없다 · 가입 티켓 · 이름 · @아이디 · 약관 동의를 그대로 낸다 ·
 * 추천 @아이디는 값으로 미리 채우지 않고 주사위 첫 결과로만 쓴다 · 오류를 자리별로 나눈다
 * (티켓 만료 → 위 토스트 + 번호 인증 화면 · 아이디 중복/형식 → @아이디 칸 · 이름 → 이름 칸 ·
 * 그 외 → 위 토스트) · 계정 전환을 취소하면 번호 인증 화면으로 돌아간다 · 자판이 올라오면 '가입하기'
 * 줄을 자판 바로 위로 올리고(닫히면 바닥) 포커스된 칸 묶음을 줄어든 영역 안으로 끌어올린다 ·
 * 자판이 떠 있는 동안 직접 끌었으면 닫힐 때 그 자리를 내용 범위로만 자른다(짧은 화면은 맨 위).
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import React from 'react';
import { Dimensions, Keyboard, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { ApiRequestError } from '@/api/client';
import SignUpRoute from '@/app/(auth)/signup';
import { TOAST_PLACEMENT, useToastStore } from '@/components/toast';

const mockParams: { ticket?: string; suggested?: string; agreed?: string } = {};
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));

const mockSignup = jest.fn();
jest.mock('@/api/hooks/useAuth', () => ({
  usePhoneSignup: () => ({ mutateAsync: mockSignup, isPending: false }),
}));

const mockSuggest = jest.fn();
jest.mock('@/api/hooks/useProfile', () => ({
  useSuggestHandle: () => ({ mutateAsync: mockSuggest, isPending: false }),
}));

const mockDismissTo = router.dismissTo as jest.Mock;

beforeEach(() => {
  mockSignup.mockReset();
  mockSuggest.mockReset();
  mockDismissTo.mockReset();
  (router.back as jest.Mock).mockReset();
  for (const key of Object.keys(mockParams) as (keyof typeof mockParams)[]) {
    delete mockParams[key];
  }
  Object.assign(mockParams, { ticket: 'stk-1', suggested: 'user_k2m9qa', agreed: '1' });
});

afterEach(() => useToastStore.setState({ current: null }));

async function renderAndFill(name = 'Alice', handle?: string) {
  const view = await render(<SignUpRoute />);
  await fireEvent.changeText(view.getByTestId('signup-username'), name);
  if (handle !== undefined) await fireEvent.changeText(view.getByTestId('signup-handle'), handle);
  return view;
}

describe('가입 화면 · 구성', () => {
  it('비밀번호 칸이 없다 — 이름과 선택 @아이디만', async () => {
    const view = await render(<SignUpRoute />);
    expect(view.getByTestId('signup-username')).toBeTruthy();
    expect(view.getByTestId('signup-handle')).toBeTruthy();
    expect(view.queryByTestId('signup-password')).toBeNull();
    expect(view.queryByTestId('signup-confirm-password')).toBeNull();
    expect(view.queryByText('Password')).toBeNull();
    await view.unmount();
  });

  it('추천 @아이디는 값으로 채우지 않는다 — 비워 두면 서버가 만든다', async () => {
    const view = await render(<SignUpRoute />);
    expect(view.getByTestId('signup-handle').props.value).toBe('');
    expect(view.getByTestId('signup-handle').props.placeholder).toContain('auto-generate');
    await view.unmount();
  });

  it('이름은 30자까지만 받는다', async () => {
    const view = await render(<SignUpRoute />);
    expect(view.getByTestId('signup-username').props.maxLength).toBe(30);
    await view.unmount();
  });
});

describe('가입 화면 · 주사위', () => {
  it('처음 한 번은 인증 응답의 추천을 왕복 없이 쓰고, 그다음부터 서버에 묻는다', async () => {
    mockSuggest.mockResolvedValue('user_zz11aa');
    const view = await render(<SignUpRoute />);

    await fireEvent.press(view.getByTestId('signup-suggest-handle'));
    expect(view.getByTestId('signup-handle').props.value).toBe('user_k2m9qa');
    expect(mockSuggest).not.toHaveBeenCalled();

    await fireEvent.press(view.getByTestId('signup-suggest-handle'));
    expect(mockSuggest).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('signup-handle').props.value).toBe('user_zz11aa');
    await view.unmount();
  });

  it('추천이 없으면 바로 서버에 묻는다', async () => {
    delete mockParams.suggested;
    mockSuggest.mockResolvedValue('user_zz11aa');
    const view = await render(<SignUpRoute />);

    await fireEvent.press(view.getByTestId('signup-suggest-handle'));
    expect(mockSuggest).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('signup-handle').props.value).toBe('user_zz11aa');
    await view.unmount();
  });
});

describe('가입 화면 · 제출', () => {
  it('티켓 · 이름 · 약관 동의를 내고, @아이디를 비우면 싣지 않는다', async () => {
    mockSignup.mockResolvedValue({ kind: 'signedIn' });
    const view = await renderAndFill('  이상원 ');

    await fireEvent.press(view.getByTestId('signup-submit'));

    expect(mockSignup).toHaveBeenCalledWith({
      ticket: 'stk-1',
      nickname: '이상원',
      handle: undefined,
      termsAgreed: true,
    });
    // 가입하면 바로 로그인된다 — 이동은 (auth) 레이아웃이 한다.
    expect(mockDismissTo).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('입력한 @아이디를 싣는다', async () => {
    mockSignup.mockResolvedValue({ kind: 'signedIn' });
    const view = await renderAndFill('Alice', 'yswooseok');

    await fireEvent.press(view.getByTestId('signup-submit'));

    expect(mockSignup).toHaveBeenCalledWith(expect.objectContaining({ handle: 'yswooseok' }));
    await view.unmount();
  });

  it('약관 화면을 거치지 않았으면(agreed 없음) 동의로 보내지 않는다', async () => {
    delete mockParams.agreed;
    mockSignup.mockResolvedValue({ kind: 'signedIn' });
    const view = await renderAndFill();

    await fireEvent.press(view.getByTestId('signup-submit'));

    expect(mockSignup).toHaveBeenCalledWith(expect.objectContaining({ termsAgreed: false }));
    await view.unmount();
  });

  it('계정 전환을 취소하면 번호 인증 화면으로 돌아간다 (사유는 그 화면이 보여 준다)', async () => {
    mockSignup.mockResolvedValue({ kind: 'cancelled' });
    const view = await renderAndFill();

    await fireEvent.press(view.getByTestId('signup-submit'));

    expect(mockDismissTo).toHaveBeenCalledWith('/(auth)/login');
    await view.unmount();
  });
});

describe('가입 화면 · 빠르게 두 번 누르기', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  it('가입을 빠르게 두 번 눌러도 한 번만 보낸다 — 응답이 오기 전 두 번째 탭은 버린다', async () => {
    const pending = deferred<{ kind: 'signedIn' }>();
    mockSignup.mockReturnValue(pending.promise);
    const view = await renderAndFill();

    await act(async () => {
      fireEvent.press(view.getByTestId('signup-submit'));
      fireEvent.press(view.getByTestId('signup-submit'));
    });
    await act(async () => {
      pending.resolve({ kind: 'signedIn' });
    });

    expect(mockSignup).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('가입이 실패하면 다시 누를 수 있다', async () => {
    mockSignup.mockRejectedValueOnce(new ApiRequestError(409, 'handle already taken'));
    mockSignup.mockResolvedValueOnce({ kind: 'signedIn' });
    const view = await renderAndFill('Alice', 'taken_id');

    await fireEvent.press(view.getByTestId('signup-submit'));
    await fireEvent.changeText(view.getByTestId('signup-handle'), 'free_id');
    await fireEvent.press(view.getByTestId('signup-submit'));

    expect(mockSignup).toHaveBeenCalledTimes(2);
    expect(mockSignup).toHaveBeenLastCalledWith(expect.objectContaining({ handle: 'free_id' }));
    await view.unmount();
  });

  it('주사위를 빠르게 두 번 눌러도 서버에 한 번만 묻는다', async () => {
    delete mockParams.suggested;
    const pending = deferred<string>();
    mockSuggest.mockReturnValue(pending.promise);
    const view = await render(<SignUpRoute />);

    await act(async () => {
      fireEvent.press(view.getByTestId('signup-suggest-handle'));
      fireEvent.press(view.getByTestId('signup-suggest-handle'));
    });
    await act(async () => {
      pending.resolve('user_zz11aa');
    });

    expect(mockSuggest).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('signup-handle').props.value).toBe('user_zz11aa');
    await view.unmount();
  });
});

describe('가입 화면 · 오류 자리', () => {
  it('티켓 만료(404) — 위 토스트 + 번호 인증 화면으로', async () => {
    mockSignup.mockRejectedValue(new ApiRequestError(404, 'invalid or expired ticket'));
    const view = await renderAndFill();

    await fireEvent.press(view.getByTestId('signup-submit'));

    const toast = useToastStore.getState();
    expect(toast.current).toBe('Verification timed out. Please verify your number again.');
    expect(toast.placement).toBe(TOAST_PLACEMENT.top);
    expect(mockDismissTo).toHaveBeenCalledWith('/(auth)/login');
    await view.unmount();
  });

  it('티켓 없이 왔으면 서버에 묻지 않고 번호 인증부터 다시', async () => {
    delete mockParams.ticket;
    const view = await renderAndFill();

    await fireEvent.press(view.getByTestId('signup-submit'));

    expect(mockSignup).not.toHaveBeenCalled();
    expect(useToastStore.getState().current).toBe(
      'Verification timed out. Please verify your number again.',
    );
    expect(mockDismissTo).toHaveBeenCalledWith('/(auth)/login');
    await view.unmount();
  });

  it("아이디 중복(409 'handle already taken') — @아이디 칸, 화면에 머문다", async () => {
    mockSignup.mockRejectedValue(new ApiRequestError(409, 'handle already taken'));
    const view = await renderAndFill('Alice', 'taken');

    await fireEvent.press(view.getByTestId('signup-submit'));

    expect(view.getByText('This ID is already taken.')).toBeTruthy();
    expect(mockDismissTo).not.toHaveBeenCalled();
    expect(useToastStore.getState().current).toBeNull();
    await view.unmount();
  });

  it('아이디 형식(400 · 서버 한국어 사유) — @아이디 칸', async () => {
    mockSignup.mockRejectedValue(
      new ApiRequestError(400, 'username 은 마침표를 연속으로 사용할 수 없습니다.'),
    );
    const view = await renderAndFill('Alice', 'ab');

    await fireEvent.press(view.getByTestId('signup-submit'));

    // 칸 아래 안내 줄이 빨간 오류로 바뀐다(문구는 형식 안내와 같다).
    expect(useToastStore.getState().current).toBeNull();
    expect(view.getByText('1-30 characters: lowercase letters, numbers, ., _.')).toBeTruthy();
    await view.unmount();
  });

  it('이름(400 닉네임…) — 이름 칸', async () => {
    mockSignup.mockRejectedValue(new ApiRequestError(400, '닉네임은 최대 30자입니다.'));
    const view = await renderAndFill();

    await fireEvent.press(view.getByTestId('signup-submit'));

    expect(view.getByTestId('signup-username-error').props.children).toBe(
      'Names can be up to 30 characters.',
    );
    expect(useToastStore.getState().current).toBeNull();
    await view.unmount();
  });

  it('그 외 — 위 토스트', async () => {
    mockSignup.mockRejectedValue(new TypeError('Network request failed'));
    const view = await renderAndFill();

    await fireEvent.press(view.getByTestId('signup-submit'));

    const toast = useToastStore.getState();
    expect(toast.current).toBe('Check your internet connection and try again.');
    expect(toast.placement).toBe(TOAST_PLACEMENT.top);
    expect(mockDismissTo).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('다시 고치면 칸의 서버 오류가 내려간다', async () => {
    mockSignup.mockRejectedValue(new ApiRequestError(400, '닉네임은 필수입니다.'));
    const view = await renderAndFill();
    await fireEvent.press(view.getByTestId('signup-submit'));
    expect(view.getByTestId('signup-username-error')).toBeTruthy();

    await fireEvent.changeText(view.getByTestId('signup-username'), 'Alice2');

    expect(view.queryByTestId('signup-username-error')).toBeNull();
    await view.unmount();
  });
});

describe('가입 화면 · 자판', () => {
  /** 등록된 키보드 리스너를 잡아 두고 직접 발화시킨다(로그인 화면 테스트와 같은 방식). */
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

  const KEYBOARD_HEIGHT = 336;
  const INSETS = { top: 20, right: 0, bottom: 34, left: 0 };

  async function showKeyboard(handlers: Record<string, (event: unknown) => void>) {
    await act(async () =>
      (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
        endCoordinates: {
          screenY: Dimensions.get('screen').height - KEYBOARD_HEIGHT,
          height: KEYBOARD_HEIGHT,
        },
      }),
    );
  }

  function actionsMarginBottom(view: Awaited<ReturnType<typeof render>>) {
    return StyleSheet.flatten(view.getByTestId('signup-actions').props.style).marginBottom;
  }

  it("자판이 올라오면 '가입하기' 줄을 자판 바로 위로 올리고, 닫히면 바닥으로 돌려놓는다", async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const view = await render(
      <SafeAreaInsetsContext.Provider value={INSETS}>
        <SignUpRoute />
      </SafeAreaInsetsContext.Provider>,
    );
    try {
      const actions = view.getByTestId('signup-actions');
      expect(within(actions).getByTestId('signup-submit')).toBeTruthy();
      expect(within(actions).getByTestId('signup-previous')).toBeTruthy();
      expect(actionsMarginBottom(view)).toBe(0);

      await showKeyboard(handlers);
      // 하단 안전영역(34)은 SafeAreaView 가 이미 비웠다 — 자판 336 − 34.
      expect(actionsMarginBottom(view)).toBe(KEYBOARD_HEIGHT - 34);

      await act(async () => (handlers.keyboardWillHide ?? handlers.keyboardDidHide)?.(undefined));
      expect(actionsMarginBottom(view)).toBe(0);
    } finally {
      await view.unmount();
      spy.mockRestore();
    }
  });

  it('@아이디 칸 묶음(안내 포함)을 줄어든 영역 안으로 끌어올린다 — 입력칸의 focus 를 감싼 View 가 받는다', async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    const view = await render(
      <SafeAreaInsetsContext.Provider value={INSETS}>
        <SignUpRoute />
      </SafeAreaInsetsContext.Provider>,
    );
    try {
      const handleBlock = view.getByTestId('signup-handle-block');
      expect(within(handleBlock).getByTestId('signup-handle')).toBeTruthy();
      expect(within(handleBlock).getByText(/1-30 characters/)).toBeTruthy();

      await fireEvent(handleBlock, 'layout', layout(170, 108)); // 170 ~ 278
      // FormField 는 onFocus 를 받지 않는다 — 입력칸의 focus 가 감싼 View 로 올라간다.
      await fireEvent(view.getByTestId('signup-handle'), 'focus');
      await showKeyboard(handlers);

      // 줄어든 영역(184)에 묶음 바닥(278) + 여백 24 가 들어오게 스크롤한다.
      await fireEvent(view.getByTestId('signup-scroll'), 'layout', layout(0, 184));
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 170 + 108 + 24 - 184, animated: true });
    } finally {
      await view.unmount();
      scrollTo.mockRestore();
      spy.mockRestore();
    }
  });

  it('@아이디 칸으로 올렸다가 자판이 닫히면 맨 위로 되돌린다 — iOS 는 영역이 다시 커져도 위치를 자르지 않는다', async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    scrollTo.mockClear();
    const view = await render(
      <SafeAreaInsetsContext.Provider value={INSETS}>
        <SignUpRoute />
      </SafeAreaInsetsContext.Provider>,
    );
    try {
      // 자판이 닫힌 영역(486)에는 두 칸이 다 들어간다 — 원래 스크롤할 일이 없는 화면이다.
      await fireEvent(view.getByTestId('signup-scroll'), 'layout', layout(0, 486));
      await fireEvent(view.getByTestId('signup-handle-block'), 'layout', layout(170, 108));
      await fireEvent(view.getByTestId('signup-handle'), 'focus');
      await showKeyboard(handlers);
      await fireEvent(view.getByTestId('signup-scroll'), 'layout', layout(0, 184));
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 170 + 108 + 24 - 184, animated: true });

      // 빈 곳을 눌러 닫는다 — blur 와 자판 내림이 함께 온다.
      await fireEvent(view.getByTestId('signup-handle'), 'blur');
      await act(async () => (handlers.keyboardWillHide ?? handlers.keyboardDidHide)?.(undefined));
      expect(actionsMarginBottom(view)).toBe(0);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });
    } finally {
      await view.unmount();
      scrollTo.mockRestore();
      spy.mockRestore();
    }
  });

  it('자판이 떠 있는 동안 직접 끌었으면 닫혀도 되돌리지 않는다', async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    scrollTo.mockClear();
    const view = await render(
      <SafeAreaInsetsContext.Provider value={INSETS}>
        <SignUpRoute />
      </SafeAreaInsetsContext.Provider>,
    );
    try {
      await fireEvent(view.getByTestId('signup-scroll'), 'layout', layout(0, 486));
      await fireEvent(view.getByTestId('signup-handle-block'), 'layout', layout(170, 108));
      await fireEvent(view.getByTestId('signup-handle'), 'focus');
      await showKeyboard(handlers);
      await fireEvent(view.getByTestId('signup-scroll'), 'layout', layout(0, 184));
      expect(scrollTo).toHaveBeenCalledTimes(1);

      await fireEvent(view.getByTestId('signup-scroll'), 'scrollBeginDrag');
      await act(async () => (handlers.keyboardWillHide ?? handlers.keyboardDidHide)?.(undefined));
      expect(scrollTo).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
      scrollTo.mockRestore();
      spy.mockRestore();
    }
  });

  it('끈 자리가 닫힌 영역의 내용 범위를 넘으면 닫힐 때 맨 위로 당긴다 — 스크롤 영역이 끌기 끝 · 내용 높이를 알린다', async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    scrollTo.mockClear();
    const view = await render(
      <SafeAreaInsetsContext.Provider value={INSETS}>
        <SignUpRoute />
      </SafeAreaInsetsContext.Provider>,
    );
    try {
      const scroll = view.getByTestId('signup-scroll');
      await fireEvent(scroll, 'layout', layout(0, 486));
      await fireEvent(view.getByTestId('signup-handle-block'), 'layout', layout(170, 108));
      await fireEvent(view.getByTestId('signup-handle'), 'focus');
      await showKeyboard(handlers);
      await fireEvent(view.getByTestId('signup-scroll'), 'layout', layout(0, 184));
      expect(scrollTo).toHaveBeenCalledTimes(1);

      // 내용 300 < 닫힌 영역 486 — 닫히면 0 만 올바른 자리다(iOS 는 스스로 자르지 않는다).
      const drag = (y: number) => ({
        nativeEvent: {
          contentOffset: { x: 0, y },
          contentSize: { width: 375, height: 300 },
          layoutMeasurement: { width: 375, height: 184 },
        },
      });
      await fireEvent(view.getByTestId('signup-scroll'), 'contentSizeChange', 375, 300);
      await fireEvent(view.getByTestId('signup-scroll'), 'scrollBeginDrag', drag(118));
      await fireEvent(view.getByTestId('signup-scroll'), 'scrollEndDrag', drag(90));
      await fireEvent(view.getByTestId('signup-scroll'), 'momentumScrollEnd', drag(96));
      await act(async () => (handlers.keyboardWillHide ?? handlers.keyboardDidHide)?.(undefined));
      expect(scrollTo).toHaveBeenCalledTimes(2);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });
    } finally {
      await view.unmount();
      scrollTo.mockRestore();
      spy.mockRestore();
    }
  });

  it('이름 칸 묶음(오류 포함)이 이미 영역 안이면 스크롤하지 않는다', async () => {
    const { handlers, spy } = captureKeyboardListeners();
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    const view = await render(
      <SafeAreaInsetsContext.Provider value={INSETS}>
        <SignUpRoute />
      </SafeAreaInsetsContext.Provider>,
    );
    try {
      const nameBlock = view.getByTestId('signup-name-block');
      await fireEvent(view.getByTestId('signup-username'), 'blur');
      expect(within(nameBlock).getByTestId('signup-username-error')).toBeTruthy();

      await fireEvent(nameBlock, 'layout', layout(32, 108)); // 32 ~ 140
      await fireEvent(view.getByTestId('signup-username'), 'focus');
      await showKeyboard(handlers);
      await fireEvent(view.getByTestId('signup-scroll'), 'layout', layout(0, 184));

      expect(scrollTo).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
      scrollTo.mockRestore();
      spy.mockRestore();
    }
  });
});
