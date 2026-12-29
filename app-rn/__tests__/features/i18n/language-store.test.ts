import * as SecureStore from 'expo-secure-store';

import { pickLanguage, translate, useLanguageStore } from '@/features/i18n/language-store';

describe('language-store', () => {
  afterEach(() => {
    useLanguageStore.setState({ language: 'en' });
  });

  it('defaults to Korean on a fresh install (sign-up starts in Korean)', () => {
    // jest.setup 이 테스트마다 영어로 고정하므로, 막 불러온 새 스토어로 기본값을 본다.
    jest.isolateModules(() => {
      const fresh =
        require('@/features/i18n/language-store') as typeof import('@/features/i18n/language-store');
      expect(fresh.useLanguageStore.getState().language).toBe('ko');
      expect(fresh.translate('Profile', '프로필')).toBe('프로필');
    });
  });

  it('keeps the tests on English (jest.setup pin) unless a test picks Korean', () => {
    expect(useLanguageStore.getState().language).toBe('en');
    expect(translate('Profile', '프로필')).toBe('Profile');
  });

  it('switches every translate() call to Korean once ko is chosen', () => {
    useLanguageStore.getState().setLanguage('ko');
    expect(translate('Profile', '프로필')).toBe('프로필');
  });

  it('persists the choice to SecureStore', () => {
    const spy = jest.spyOn(SecureStore, 'setItemAsync');
    useLanguageStore.getState().setLanguage('ko');
    expect(spy).toHaveBeenCalledWith('binu.app.language', 'ko');
  });

  it('pickLanguage picks the pair member for the language', () => {
    expect(pickLanguage('en', 'Sign Out', '로그아웃')).toBe('Sign Out');
    expect(pickLanguage('ko', 'Sign Out', '로그아웃')).toBe('로그아웃');
  });
});
