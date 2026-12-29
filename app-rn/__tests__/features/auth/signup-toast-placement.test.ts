import { act, renderHook } from '@testing-library/react-native';

import { TOAST_PLACEMENT, useToastStore } from '@/components/toast';
import { usePhoneAuth } from '@/features/auth/use-phone-auth';

/**
 * 로그인 · 가입 흐름의 토스트는 화면 위 가운데(2026-10-16 요청). 휴대폰 인증 단계의 실패
 * 토스트가 기본값(아래)으로 돌아가지 않는지 못 박는다 — 가입 폼(signup.tsx)도 같은 placement 다.
 * (2026-10-27 · 회원가입 인증 훅이 휴대폰 로그인/가입 훅 `usePhoneAuth` 로 바뀌었다.)
 */
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('@/api/hooks/useAuth', () => ({
  usePhoneAuthRequestCode: () => ({
    mutateAsync: jest.fn().mockRejectedValue(new Error('offline')),
    isPending: false,
  }),
  usePhoneAuthVerify: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));

afterEach(() => useToastStore.setState({ current: null }));

it('전화 인증 실패 토스트는 위에 뜬다', async () => {
  const { result } = await renderHook(() => usePhoneAuth());
  await act(async () => {});
  await act(async () => {
    await result.current.onSendCode();
  });
  const toast = useToastStore.getState();
  expect(toast.current).toBe('Check your internet connection and try again.');
  expect(toast.placement).toBe(TOAST_PLACEMENT.top);
});
