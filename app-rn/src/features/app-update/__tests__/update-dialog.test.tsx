import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';

import { NoticeDialog } from '@/components/notice-dialog';

const base = { visible: true, title: '새 버전이 나왔어요', items: ['안내'], testIDPrefix: 'up' };

describe('NoticeDialog for app updates', () => {
  it('confirm runs its own action, close dismisses', async () => {
    const onConfirm = jest.fn();
    const onDismiss = jest.fn();
    await render(<NoticeDialog {...base} onConfirm={onConfirm} onDismiss={onDismiss} />);
    await fireEvent.press(screen.getByTestId('up-confirm'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('up-close'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('required update cannot be closed', async () => {
    const onDismiss = jest.fn();
    await render(
      <NoticeDialog {...base} dismissible={false} onConfirm={jest.fn()} onDismiss={onDismiss} />,
    );
    expect(screen.queryByTestId('up-close')).toBeNull();
    await fireEvent.press(screen.getByTestId('up-backdrop'));
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('without onConfirm the button still just closes (existing callers)', async () => {
    const onDismiss = jest.fn();
    await render(<NoticeDialog {...base} onDismiss={onDismiss} />);
    await fireEvent.press(screen.getByTestId('up-confirm'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
