/**
 * 바닥 시트가 내려가는 동안에는 안의 행이 다시 눌리지 않는다.
 *
 * 안드로이드는 행 동작을 바로 실행해서(useSheetActionLaunch), 퇴장 200ms 동안 재탭이 들어가면
 * 같은 동작이 두 번 실행됐다(바로가기 카드 두 장 전송, 연락처 피커 두 번).
 * 여기서는 퇴장 애니메이션이 끝나지 않게 고정해 "내려가는 중" 구간을 재현한다.
 */
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { Pressable, Text } from 'react-native';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';

// 안드로이드처럼 만든다: 거기서 GestureHandlerRootView 는 네이티브 컴포넌트라 `pointerEvents` 를
// 처리하지 않는다(RNGestureHandlerRootViewManager 는 unstable_forceActive 만 받는다). jest 의 기본
// 구현은 그냥 View 라서, 루트에 건 pointerEvents 도 통과해 버린다 — 그 차이를 막는다.
jest.mock('react-native-gesture-handler', () => {
  const actual = jest.requireActual('react-native-gesture-handler');
  const React = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    ...actual,
    GestureHandlerRootView: ({ children, style }: { children?: unknown; style?: unknown }) =>
      React.createElement(View, { style }, children),
  };
});

jest.mock('@/components/use-sheet-entrance', () => ({
  useSheetMotion: () => ({
    scrimStyle: {},
    sheetStyle: {},
    onSheetLayout: () => {},
    animateOut: () => {},
  }),
}));

it('ignores taps on rows after the sheet started closing itself', async () => {
  const onPress = jest.fn();
  const view = await render(
    <BottomSheetModal onClose={jest.fn()}>
      {({ close }) => (
        <Pressable
          testID="row"
          onPress={() => {
            onPress();
            close();
          }}
        >
          <Text>row</Text>
        </Pressable>
      )}
    </BottomSheetModal>,
  );
  await fireEvent.press(view.getByTestId('row'));
  await fireEvent.press(view.getByTestId('row'));
  expect(onPress).toHaveBeenCalledTimes(1);
  await view.unmount();
});

it('ignores taps on rows after the parent hid the sheet', async () => {
  const onPress = jest.fn();
  const sheet = (visible: boolean) => (
    <BottomSheetModal visible={visible} onClose={jest.fn()}>
      {() => (
        <Pressable testID="row" onPress={onPress}>
          <Text>row</Text>
        </Pressable>
      )}
    </BottomSheetModal>
  );
  const view = await render(sheet(true));
  await view.rerender(sheet(false));
  // 퇴장이 끝나지 않아 몸통은 아직 남아 있다 — 그래도 눌리면 안 된다.
  await fireEvent.press(view.getByTestId('row'));
  expect(onPress).not.toHaveBeenCalled();
  await view.unmount();
});

// 보내기 전 보안 확인 시트 — 취소(바깥 · 뒤로 · 끌기)는 내려가기 시작할 때 바로 알아야 한다. 내려가는
// 200ms 동안 늦게 온 결과가 취소한 글을 보내지 않게.
it('calls onCloseStart once as soon as the sheet starts closing itself, before the exit ends', async () => {
  const onCloseStart = jest.fn();
  const onClose = jest.fn();
  const view = await render(
    <BottomSheetModal onClose={onClose} onCloseStart={onCloseStart} backdropTestID="backdrop">
      {() => <Text>sheet</Text>}
    </BottomSheetModal>,
  );
  await fireEvent.press(view.getByTestId('backdrop'));
  await fireEvent.press(view.getByTestId('backdrop'));
  expect(onCloseStart).toHaveBeenCalledTimes(1);
  // 퇴장은 끝나지 않았다(고정) — onClose 는 아직이다.
  expect(onClose).not.toHaveBeenCalled();
  await view.unmount();
});

it('does not call onCloseStart when the parent hides the sheet', async () => {
  const onCloseStart = jest.fn();
  const sheet = (visible: boolean) => (
    <BottomSheetModal visible={visible} onClose={jest.fn()} onCloseStart={onCloseStart}>
      {() => <Text>sheet</Text>}
    </BottomSheetModal>
  );
  const view = await render(sheet(true));
  await view.rerender(sheet(false));
  expect(onCloseStart).not.toHaveBeenCalled();
  await view.unmount();
});
