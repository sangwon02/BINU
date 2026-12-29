/**
 * 가입 첫 칸은 **표시 이름**이다 (2026-08 전환).
 *
 * ⚠️ 회귀 방어: 아이디 입력을 없애면서 nickname 자리에 **전화번호**를 넣은 적이 있다.
 * 그러면 상대에게 내 전화번호가 표시명으로 보인다. 그리고 화면에는 아이디 칸이 그대로
 * 남아 있어서, 사용자가 입력한 값이 조용히 버려졌다.
 *
 * 이름에는 아이디 규칙(소문자·문자집합·최소 길이)을 적용하지 않는다 — 한글 이름이
 * 반려되던 자리다.
 */

import { render } from '@testing-library/react-native';
import React from 'react';

import { SignUpView } from '@/features/auth/components/signup-view';

function makeProps(over: Partial<React.ComponentProps<typeof SignUpView>> = {}) {
  return {
    username: '',
    handle: '',
    usernameErrorMessage: null,
    handleErrorMessage: null,
    isSubmitting: false,
    isSuggestingHandle: false,
    onUsernameChange: () => {},
    onHandleChange: () => {},
    onSuggestHandle: () => {},
    onSubmit: () => {},
    onPrevious: () => {},
    ...over,
  } as React.ComponentProps<typeof SignUpView>;
}

describe('가입 화면 · 표시 이름', () => {
  it("첫 칸이 'Name' 이다 — 아이디는 서버가 만들고 화면에 안 보인다", async () => {
    const view = await render(<SignUpView {...makeProps()} />);
    expect(view.queryByText('Name')).not.toBeNull();
    expect(view.queryByText('이름')).toBeNull();
  });

  it('한글 이름으로도 제출할 수 있다 — 아이디 규칙을 적용하지 않는다', async () => {
    const onSubmit = jest.fn();
    const view = await render(
      <SignUpView
        {...makeProps({
          username: '이상원',
          onSubmit,
        })}
      />,
    );
    const btn = view.getByTestId('signup-submit');
    expect(btn.props.accessibilityState?.disabled).not.toBe(true);
  });

  it('이름이 비면 제출이 잠긴다', async () => {
    const view = await render(<SignUpView {...makeProps({ username: '  ' })} />);
    expect(view.getByTestId('signup-submit').props.accessibilityState?.disabled).toBe(true);
  });

  it('고유번호 칸은 선택이다 — 비워 두면 서버가 만든다고 안내한다', async () => {
    const view = await render(<SignUpView {...makeProps()} />);
    expect(view.queryByText('@ID (Optional)')).not.toBeNull();
    expect(view.getByTestId('signup-handle').props.placeholder).toContain('auto-generate');
  });
});
