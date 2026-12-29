import { fireEvent, render } from '@testing-library/react-native';

import { SignOutDialog } from '@/features/profile/components/sign-out-dialog';

/**
 * 로그아웃 확인 모달의 스펙(2026-08 목업) 중 **화면에서만 지킬 수 있는** 두 조항:
 * Cancel / X 는 닫기만 하고, 진행 중에는 아무 버튼도 다시 눌리지 않는다.
 *
 * ⚠️ `fireEvent` 는 반드시 `await` 한다. 안 하면 act() 스코프가 열린 채로 남아
 * **다음 테스트의 render 가 빈 트리**를 준다(이 스택 공통 함정).
 */
describe('<SignOutDialog />', () => {
  it('Cancel 과 X 는 로그아웃을 실행하지 않고 닫기만 한다', async () => {
    const onConfirm = jest.fn();
    const onDismiss = jest.fn();
    const view = await render(
      <SignOutDialog visible onConfirm={onConfirm} onDismiss={onDismiss} />,
    );

    await fireEvent.press(view.getByTestId('sign-out-cancel'));
    await fireEvent.press(view.getByTestId('sign-out-close'));

    expect(onDismiss).toHaveBeenCalledTimes(2);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('진행 중에는 중복 선택이 막힌다', async () => {
    const onConfirm = jest.fn();
    const onDismiss = jest.fn();
    const view = await render(
      <SignOutDialog visible isPending onConfirm={onConfirm} onDismiss={onDismiss} />,
    );

    expect(view.getByText('Signing out…')).toBeTruthy();
    await fireEvent.press(view.getByTestId('sign-out-confirm'));
    await fireEvent.press(view.getByTestId('sign-out-cancel'));
    await fireEvent.press(view.getByTestId('sign-out-close'));

    expect(onConfirm).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('닫혀 있으면 아무것도 그리지 않는다', async () => {
    const view = await render(
      <SignOutDialog visible={false} onConfirm={jest.fn()} onDismiss={jest.fn()} />,
    );
    expect(view.queryByTestId('sign-out-dialog')).toBeNull();
  });
});
