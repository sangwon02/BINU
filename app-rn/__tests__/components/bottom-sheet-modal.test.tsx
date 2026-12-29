/**
 * 공용 바닥 시트 껍데기 — 모든 바텀 시트가 모듈 연결 시트와 같은 움직임(2026-09-29 지시).
 *
 * 움직임 자체(260ms/200ms)는 `useSheetMotion` 이 정하고, 여기서는 **닫기 순서**를 지킨다:
 * 안에서 닫으면 내려간 뒤 onClose, `after` 는 onClose 보다 먼저, 부모가 닫으면 모달이 치워진다.
 */

import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { Pressable, Text } from 'react-native';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';

describe('<BottomSheetModal />', () => {
  it('안에서 close() 하면 onClose 가 불린다', async () => {
    const onClose = jest.fn();
    const view = await render(
      <BottomSheetModal onClose={onClose}>
        {({ close }) => (
          <Pressable testID="inner-close" onPress={() => close()}>
            <Text>sheet</Text>
          </Pressable>
        )}
      </BottomSheetModal>,
    );
    await fireEvent.press(view.getByTestId('inner-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('close(after) 의 after 는 onClose 보다 먼저 불린다', async () => {
    const order: string[] = [];
    const view = await render(
      <BottomSheetModal onClose={() => order.push('close')}>
        {({ close }) => (
          <Pressable testID="inner-after" onPress={() => close(() => order.push('after'))}>
            <Text>sheet</Text>
          </Pressable>
        )}
      </BottomSheetModal>,
    );
    await fireEvent.press(view.getByTestId('inner-after'));
    expect(order).toEqual(['after', 'close']);
    await view.unmount();
  });

  it('바깥(백드롭)을 누르면 닫힌다', async () => {
    const onClose = jest.fn();
    const view = await render(
      <BottomSheetModal onClose={onClose} backdropTestID="backdrop">
        {() => <Text>sheet</Text>}
      </BottomSheetModal>,
    );
    await fireEvent.press(view.getByTestId('backdrop'));
    expect(onClose).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('부모가 visible 을 내리면 시트를 치운다', async () => {
    const view = await render(
      <BottomSheetModal visible onClose={() => {}}>
        {() => <Text>sheet body</Text>}
      </BottomSheetModal>,
    );
    expect(view.queryByText('sheet body')).not.toBeNull();
    await view.rerender(
      <BottomSheetModal visible={false} onClose={() => {}}>
        {() => <Text>sheet body</Text>}
      </BottomSheetModal>,
    );
    expect(view.queryByText('sheet body')).toBeNull();
    await view.unmount();
  });
});
