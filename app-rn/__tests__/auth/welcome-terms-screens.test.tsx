/**
 * 환영 화면 · 약관 화면 (2026-10-27 · 휴대폰 번호 + 인증번호 로그인).
 *
 * 환영: 버튼이 하나다 — '계정이 없으신가요? 가입하기' 줄과 가입 완료 · 비밀번호 변경 완료
 * 변형이 없다. 약관: 번호 인증이 넘긴 가입 티켓 · 추천을 가입 화면으로 잇고, 필수 동의를
 * `agreed` 로 전한다. '이전' 은 번호 인증 화면으로 돌아간다.
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */
import { fireEvent, render } from '@testing-library/react-native';
import { router } from 'expo-router';
import React from 'react';

import TermsRoute from '@/app/(auth)/terms';
import WelcomeRoute from '@/app/(auth)/welcome';
import { useLanguageStore } from '@/features/i18n/language-store';

const mockParams: { ticket?: string; suggested?: string } = {};
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));

beforeEach(() => {
  (router.push as jest.Mock).mockReset();
  (router.back as jest.Mock).mockReset();
  delete mockParams.ticket;
  delete mockParams.suggested;
});

describe('환영 화면', () => {
  it('BINU 시작하기 하나뿐이다 — 가입하기 줄이 없다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await render(<WelcomeRoute />);
    expect(view.getByTestId('welcome-login')).toBeTruthy();
    expect(view.getByText('BINU 시작하기')).toBeTruthy();
    expect(view.queryByTestId('welcome-signup')).toBeNull();
    expect(view.queryByText('계정이 없으신가요?')).toBeNull();
    expect(view.queryByText('가입하기')).toBeNull();
    await view.unmount();
  });

  it('기본 문구만 쓴다 — 가입 완료 · 비밀번호 변경 완료 변형이 없다', async () => {
    const view = await render(<WelcomeRoute />);
    expect(view.getByText('Let’s get\nStarted')).toBeTruthy();
    expect(view.queryByText('Welcome\nto BINU')).toBeNull();
    expect(view.queryByText('Password\nUpdated')).toBeNull();
    await view.unmount();
  });

  it('버튼은 번호 인증(로그인) 화면으로 간다', async () => {
    const view = await render(<WelcomeRoute />);
    await fireEvent.press(view.getByTestId('welcome-login'));
    expect(router.push).toHaveBeenCalledWith('/(auth)/login');
    await view.unmount();
  });
});

describe('약관 화면', () => {
  async function agreeRequired(view: Awaited<ReturnType<typeof render>>) {
    await fireEvent.press(view.getByTestId('terms-age14'));
    await fireEvent.press(view.getByTestId('terms-tos'));
    await fireEvent.press(view.getByTestId('terms-privacy'));
  }

  it('필수 동의 후 계속 → 티켓 · 추천 · 동의를 가입 화면으로 잇는다', async () => {
    Object.assign(mockParams, { ticket: 'stk-1', suggested: 'user_k2m9qa' });
    const view = await render(<TermsRoute />);

    await agreeRequired(view);
    await fireEvent.press(view.getByTestId('terms-continue'));

    expect(router.push).toHaveBeenCalledWith({
      pathname: '/(auth)/signup',
      params: { ticket: 'stk-1', suggested: 'user_k2m9qa', agreed: '1' },
    });
    await view.unmount();
  });

  it('필수 동의 전에는 계속이 꺼져 있다', async () => {
    Object.assign(mockParams, { ticket: 'stk-1' });
    const view = await render(<TermsRoute />);

    await fireEvent.press(view.getByTestId('terms-continue'));

    expect(router.push).not.toHaveBeenCalled();
    await view.unmount();
  });

  it("'이전' 은 번호 인증 화면으로 돌아간다 — '로그인으로 돌아가기' 가 아니다", async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await render(<TermsRoute />);
    expect(view.getByText('이전')).toBeTruthy();
    expect(view.queryByText('로그인으로 돌아가기')).toBeNull();

    await fireEvent.press(view.getByTestId('terms-previous'));

    expect(router.back).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});
