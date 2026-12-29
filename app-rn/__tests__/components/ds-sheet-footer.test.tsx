import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { DsSheetButton, DsSheetFooter } from '@/components/ds';
import { dsColor } from '@/theme/design-system';

/** Figma `Bottom Sheet`(2419:6975) 의 버튼 칸 + 홈 바. */
const styleOf = (testID: string) => StyleSheet.flatten(screen.getByTestId(testID).props.style);

describe('DsSheetButton', () => {
  it('Cancel 은 Neutral 600 · 모서리 4 · 위아래 14', async () => {
    await render(<DsSheetButton testID="c" label="Cancel" onPress={jest.fn()} />);
    expect(styleOf('c')).toMatchObject({
      backgroundColor: dsColor.neutral.n600,
      borderRadius: 4,
      paddingVertical: 14,
    });
    expect(StyleSheet.flatten(screen.getByText('Cancel').props.style)).toMatchObject({
      color: dsColor.neutral.n200,
      fontSize: 18,
    });
  });

  it('비활성이면 누르지 않는다', async () => {
    const onPress = jest.fn();
    await render(<DsSheetButton label="Add" variant="primary" onPress={onPress} disabled />);
    await fireEvent.press(screen.getByText('Add'));
    expect(onPress).not.toHaveBeenCalled();
  });
});

describe('DsSheetFooter', () => {
  it('안쪽 20 × 16 위에 홈 바 높이(아래 인셋)를 더한다', async () => {
    await render(
      <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom: 34, left: 0 }}>
        <DsSheetFooter>
          <DsSheetButton testID="c" label="Cancel" onPress={jest.fn()} />
        </DsSheetFooter>
      </SafeAreaInsetsContext.Provider>,
    );
    const footer = screen.getByTestId('c').parent;
    expect(StyleSheet.flatten(footer?.props.style)).toMatchObject({
      paddingHorizontal: 20,
      paddingTop: 16,
      paddingBottom: 16 + 34,
      gap: 12,
    });
  });
});
