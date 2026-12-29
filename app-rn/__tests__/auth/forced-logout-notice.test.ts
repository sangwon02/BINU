/**
 * 강제 로그아웃 안내창 (2026-10-27).
 *
 * 강제 로그아웃 뒤에는 시작 화면으로 가서 로그인 화면의 사유를 못 본다. 그래서 만료 · 다른 기기
 * 로그인도 계정 없음처럼 바로 안내창을 띄운다.
 */
import { Alert } from 'react-native';

import {
  showSessionExpiredNotice,
  showSessionSupersededNotice,
} from '@/features/auth/forced-logout-notice';
import { useLanguageStore } from '@/features/i18n/language-store';
import { SESSION_SUPERSEDED_MESSAGE } from '@/store/auth';

let alertSpy: jest.SpyInstance;

beforeEach(() => {
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  alertSpy.mockRestore();
  useLanguageStore.setState({ language: 'ko' });
});

describe('만료 안내창', () => {
  it('한국어', () => {
    useLanguageStore.setState({ language: 'ko' });
    showSessionExpiredNotice();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [title, body, buttons] = alertSpy.mock.calls[0];
    expect(title).toBe('로그인이 만료됐어요');
    expect(body).toBe('로그인 시간이 만료되어 다시 로그인해 주세요.');
    expect(buttons).toEqual([{ text: '확인' }]);
  });

  it('영어', () => {
    useLanguageStore.setState({ language: 'en' });
    showSessionExpiredNotice();
    const [title, body, buttons] = alertSpy.mock.calls[0];
    expect(title).toBe('Session expired');
    expect(body).toBe('Your session has expired. Please sign in again.');
    expect(buttons).toEqual([{ text: 'OK' }]);
  });
});

describe('다른 기기 로그인 안내창', () => {
  it('한국어 본문은 로그인 화면 사유와 같은 문장이다', () => {
    useLanguageStore.setState({ language: 'ko' });
    showSessionSupersededNotice();
    const [title, body] = alertSpy.mock.calls[0];
    expect(title).toBe('로그아웃되었어요');
    expect(body).toBe(SESSION_SUPERSEDED_MESSAGE);
  });

  it('영어', () => {
    useLanguageStore.setState({ language: 'en' });
    showSessionSupersededNotice();
    const [title, body] = alertSpy.mock.calls[0];
    expect(title).toBe('Signed out');
    expect(body).toBe('You were signed out because your account was signed in on another device.');
  });
});
