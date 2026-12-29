import { render } from '@testing-library/react-native';
import React from 'react';

import { NumberKeypad } from '@/components/number-keypad';

describe('<NumberKeypad />', () => {
  // 마지막 줄의 빈칸과 '0' 키가 같은 key 를 쓰면 React 가 매번 콘솔 오류를 띄웠다
  // (2026-09-29 · 비밀번호 화면을 열 때마다 LogBox).
  it('키가 겹친다는 React 경고 없이 그려진다', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const view = await render(<NumberKeypad onDigit={jest.fn()} onBackspace={jest.fn()} />);
    const keyWarnings = error.mock.calls.filter((args) => String(args[0]).includes('same key'));
    expect(keyWarnings).toHaveLength(0);
    error.mockRestore();
    await view.unmount();
  });
});
