/**
 * 로그인 전 언어 전환 (2026-12-05) — 처음 설치한 사람도 가입 전에 영어 · 한국어를 고른다.
 * 고른 값은 설정 탭의 언어와 같은 스토어로 들어가, 가입 화면 문구가 바로 바뀐다.
 */
import { fireEvent, render } from '@testing-library/react-native';
import { Text } from 'react-native';

import { AuthLanguageToggle } from '@/features/auth/components/auth-language-toggle';
import { useLanguageStore, useT } from '@/features/i18n/language-store';

function Copy() {
  const t = useT();
  return <Text>{t('Sign in or sign up', '로그인하거나 가입하기')}</Text>;
}

describe('AuthLanguageToggle', () => {
  afterEach(() => {
    useLanguageStore.setState({ language: 'en' });
  });

  it('shows both languages by their own names and marks the current one', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const screen = await render(<AuthLanguageToggle />);
    expect(screen.getByText('English')).toBeTruthy();
    expect(screen.getByText('한국어')).toBeTruthy();
    expect(screen.getByTestId('auth-language-ko').props.accessibilityState).toEqual({
      selected: true,
    });
    expect(screen.getByTestId('auth-language-en').props.accessibilityState).toEqual({
      selected: false,
    });
  });

  it('switches the auth copy to English and back', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const screen = await render(
      <>
        <AuthLanguageToggle />
        <Copy />
      </>,
    );
    expect(screen.getByText('로그인하거나 가입하기')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('auth-language-en'));
    expect(useLanguageStore.getState().language).toBe('en');
    expect(screen.getByText('Sign in or sign up')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('auth-language-ko'));
    expect(screen.getByText('로그인하거나 가입하기')).toBeTruthy();
  });
});
