/**
 * 회원 탈퇴 화면 (2026-12-10) — 확인 창을 거쳐 `DELETE /me`, 서버가 지웠다고 답한 뒤에만 이 기기를 지운다.
 */
import { act, fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import { apiClient } from '@/api/client';
import { useToastStore } from '@/components/toast';
import { DeleteAccountScreen } from '@/features/settings/delete-account-screen';
import { useAuthStore } from '@/store/auth-store';

const initialSignOut = useAuthStore.getState().signOut;

async function openDialog(signOut: jest.Mock) {
  useAuthStore.setState({ signOut, signingOut: false });
  const view = await render(<DeleteAccountScreen />);
  await fireEvent.press(view.getByTestId('delete-account-open'));
  return view;
}

afterEach(() => {
  jest.restoreAllMocks();
  useAuthStore.setState({ signOut: initialSignOut, signingOut: false });
});

describe('회원 탈퇴', () => {
  it('버튼만 눌러서는 탈퇴하지 않는다 — 확인하면 DELETE /me 뒤에 이 기기를 지운다', async () => {
    const order: string[] = [];
    const request = jest.spyOn(apiClient, 'request').mockImplementation(async () => {
      order.push('server');
      return undefined as never;
    });
    const signOut = jest.fn(async () => void order.push('local'));
    const view = await openDialog(signOut);
    try {
      expect(request).not.toHaveBeenCalled();
      await fireEvent.press(view.getByTestId('delete-account-confirm'));
      expect(request).toHaveBeenCalledWith('/me', { method: 'DELETE' });
      expect(signOut).toHaveBeenCalledWith(null, { wipeLocalData: true });
      expect(order).toEqual(['server', 'local']);
    } finally {
      await view.unmount();
    }
  });

  it('⚠️ 서버가 실패하면 이 기기의 대화를 지우지 않고, 다시 시도할 수 있다', async () => {
    const request = jest.spyOn(apiClient, 'request').mockRejectedValue(new Error('network'));
    const show = jest.spyOn(useToastStore.getState(), 'show');
    const signOut = jest.fn(async () => undefined);
    const view = await openDialog(signOut);
    try {
      await fireEvent.press(view.getByTestId('delete-account-confirm'));
      expect(signOut).not.toHaveBeenCalled();
      expect(show).toHaveBeenCalledTimes(1);
      await fireEvent.press(view.getByTestId('delete-account-open'));
      await fireEvent.press(view.getByTestId('delete-account-confirm'));
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      await view.unmount();
    }
  });

  it('연달아 눌러도 요청은 한 번이다', async () => {
    let finish = () => {};
    const request = jest
      .spyOn(apiClient, 'request')
      .mockImplementation(
        () => new Promise((resolve) => (finish = () => resolve(undefined as never))),
      );
    const view = await openDialog(jest.fn(async () => undefined));
    try {
      const confirm = view.getByTestId('delete-account-confirm');
      await fireEvent.press(confirm);
      await fireEvent.press(confirm);
      expect(request).toHaveBeenCalledTimes(1);
      await act(async () => finish());
    } finally {
      await view.unmount();
    }
  });
});
