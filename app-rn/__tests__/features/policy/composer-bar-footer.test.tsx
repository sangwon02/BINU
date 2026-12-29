/**
 * 입력창의 보안 확인 자리 — 바 아래 한 줄(`footer`)과 보내기 직전 붙잡기(`interceptSend`).
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Text } from 'react-native';

import { ComposerBar } from '@/features/chats/components/composer-bar';

const mockPlaySendSound = jest.fn();
jest.mock('@/features/chats/send-sound', () => ({
  playSendSound: () => mockPlaySendSound(),
}));

function props(over: Partial<React.ComponentProps<typeof ComposerBar>> = {}) {
  return { testIDPrefix: 'test', value: '', onChangeText: jest.fn(), onSend: jest.fn(), ...over };
}

beforeEach(() => mockPlaySendSound.mockClear());

describe('footer', () => {
  it('바 아래에 그린다', async () => {
    await render(<ComposerBar {...props({ footer: <Text testID="foot">안내</Text> })} />);
    expect(screen.getByTestId('foot')).toBeTruthy();
    expect(screen.getByTestId('test-bar')).toBeTruthy();
  });

  it('입력창이 잠기면 그리지 않는다', async () => {
    await render(
      <ComposerBar {...props({ disabled: true, footer: <Text testID="foot">안내</Text> })} />,
    );
    expect(screen.queryByTestId('foot')).toBeNull();
  });
});

describe('interceptSend', () => {
  it('붙잡으면 보내지도 소리 내지도 않고, 같은 글로 다시 누르면 다시 묻는다', async () => {
    const intercept = jest.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    const p = props({ value: '비번 qwer1234', interceptSend: intercept });
    await render(<ComposerBar {...p} />);
    await act(async () => fireEvent.press(screen.getByTestId('test-send')));
    expect(intercept).toHaveBeenCalledWith('비번 qwer1234');
    expect(p.onSend).not.toHaveBeenCalled();
    expect(mockPlaySendSound).not.toHaveBeenCalled();
    // 두 번 보내기 막기에 걸리지 않는다 — 다음 누름이 다시 묻고, 이번엔 보낸다.
    await act(async () => fireEvent.press(screen.getByTestId('test-send')));
    expect(intercept).toHaveBeenCalledTimes(2);
    expect(p.onSend).toHaveBeenCalledWith('비번 qwer1234');
    expect(mockPlaySendSound).toHaveBeenCalledTimes(1);
  });

  it('없으면 예전처럼 바로 보낸다', async () => {
    const p = props({ value: '안녕' });
    await render(<ComposerBar {...p} />);
    await act(async () => fireEvent.press(screen.getByTestId('test-send')));
    expect(p.onSend).toHaveBeenCalledWith('안녕');
  });
});
