import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { DsButton, DsCheckbox, DsIconButton, DsRadio, DsToggle } from '@/components/ds';
import { dsColor } from '@/theme/design-system';

/**
 * 디자인 시스템 1단계 컴포넌트. 색은 Figma 라이트/다크 프레임에서 읽은 값이라,
 * 모드에 따라 바뀌는 자리(secondary 버튼 · 꺼진 컨트롤)를 값으로 못 박는다.
 */
const bg = (testID: string) =>
  StyleSheet.flatten(screen.getByTestId(testID).props.style).backgroundColor;

describe('DsButton', () => {
  it('누르면 onPress 를 부르고, 비활성이면 부르지 않는다', async () => {
    const onPress = jest.fn();
    const { rerender } = await render(<DsButton testID="b" label="확인" onPress={onPress} />);
    await fireEvent.press(screen.getByText('확인'));
    expect(onPress).toHaveBeenCalledTimes(1);

    await rerender(<DsButton testID="b" label="확인" onPress={onPress} disabled />);
    await fireEvent.press(screen.getByText('확인'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('secondary 배경은 라이트 Neutral 200 · 다크 Neutral 600', async () => {
    const { rerender } = await render(
      <DsButton testID="b" label="x" onPress={jest.fn()} variant="secondary" scheme="light" />,
    );
    expect(bg('b')).toBe(dsColor.neutral.n200);
    await rerender(
      <DsButton testID="b" label="x" onPress={jest.fn()} variant="secondary" scheme="dark" />,
    );
    expect(bg('b')).toBe(dsColor.neutral.n600);
  });

  it('primary 는 모드와 상관없이 Primary 300', async () => {
    await render(
      <DsButton testID="b" label="x" onPress={jest.fn()} variant="primary" scheme="dark" />,
    );
    expect(bg('b')).toBe(dsColor.primary.p300);
  });
});

describe('DsToggle', () => {
  it('누르면 반대 값을 알리고, 켜짐은 라임 · 꺼짐(다크)은 Neutral 600', async () => {
    const onValueChange = jest.fn();
    const { rerender } = await render(
      <DsToggle testID="t" value={false} onValueChange={onValueChange} scheme="dark" />,
    );
    expect(bg('t')).toBe(dsColor.neutral.n600);
    await fireEvent.press(screen.getByRole('switch'));
    expect(onValueChange).toHaveBeenCalledWith(true);

    await rerender(<DsToggle testID="t" value onValueChange={onValueChange} scheme="dark" />);
    expect(bg('t')).toBe(dsColor.primary.p300);
  });
});

describe('DsCheckbox', () => {
  it('누르면 반대 값을 알린다', async () => {
    const onValueChange = jest.fn();
    await render(<DsCheckbox value onValueChange={onValueChange} />);
    await fireEvent.press(screen.getByRole('checkbox'));
    expect(onValueChange).toHaveBeenCalledWith(false);
  });
});

describe('DsRadio', () => {
  it('선택돼 있어도 누르면 onSelect 만 부른다(스스로 꺼지지 않는다)', async () => {
    const onSelect = jest.fn();
    await render(<DsRadio selected onSelect={onSelect} />);
    await fireEvent.press(screen.getByRole('radio'));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

describe('DsIconButton', () => {
  it('모드에 맞는 아이콘 색을 넘기고, alert 일 때만 점을 그린다', async () => {
    const renderIcon = jest.fn(() => null);
    const { rerender } = await render(
      <DsIconButton
        testID="i"
        renderIcon={renderIcon}
        onPress={jest.fn()}
        accessibilityLabel="목록"
        scheme="light"
      />,
    );
    expect(renderIcon).toHaveBeenLastCalledWith(dsColor.neutral.n700);
    expect(screen.queryByTestId('i-alert')).toBeNull();

    await rerender(
      <DsIconButton
        testID="i"
        renderIcon={renderIcon}
        onPress={jest.fn()}
        accessibilityLabel="목록"
        scheme="dark"
        alert
      />,
    );
    expect(renderIcon).toHaveBeenLastCalledWith(dsColor.neutral.n0);
    expect(screen.getByTestId('i-alert')).toBeTruthy();
  });
});
