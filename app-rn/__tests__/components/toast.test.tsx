import { render } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { TOAST_PLACEMENT, TOAST_VARIANT, Toast, useToastStore } from '@/components/toast';

/**
 * 토스트는 앱 전역에 **하나**만 뜨는데 종류(성공/에러)와 위치(위/아래)가 호출마다
 * 다르다. 두 값이 store 에 남는 구조라, 앞의 호출이 남긴 값을 뒤의 호출이 물려받는
 * 사고가 나기 쉽다 — 성공 토스트를 한 번 띄운 뒤의 에러가 라임 체크로 뜨는 식이다.
 * 여기서 "옵션을 안 주면 매번 기본값으로 되돌아간다"를 못 박는다.
 */
describe('useToastStore', () => {
  beforeEach(() => {
    useToastStore.getState().dismiss();
    useToastStore.setState({
      variant: TOAST_VARIANT.error,
      placement: TOAST_PLACEMENT.bottom,
    });
  });

  it('옵션 없이 부르면 기존 동작(에러 · 아래)이다', () => {
    useToastStore.getState().show('무슨 일이 생겼어요.');
    expect(useToastStore.getState()).toMatchObject({
      current: '무슨 일이 생겼어요.',
      variant: TOAST_VARIANT.error,
      placement: TOAST_PLACEMENT.bottom,
    });
  });

  it('성공 토스트 다음의 기본 토스트가 성공을 물려받지 않는다', () => {
    useToastStore.getState().show('Status Message edited.', {
      variant: TOAST_VARIANT.success,
      placement: TOAST_PLACEMENT.top,
    });
    expect(useToastStore.getState().variant).toBe(TOAST_VARIANT.success);

    useToastStore.getState().show('전송에 실패했어요.');
    expect(useToastStore.getState()).toMatchObject({
      variant: TOAST_VARIANT.error,
      placement: TOAST_PLACEMENT.bottom,
    });
  });
});

/** `Toast` 가 `useSafeAreaInsets()` 를 쓰므로 컨텍스트 없이는 렌더가 터진다. */
const withInsets = ({ children }: { children: ReactNode }) => (
  <SafeAreaInsetsContext.Provider value={{ top: 62, right: 0, bottom: 34, left: 0 }}>
    {children}
  </SafeAreaInsetsContext.Provider>
);

describe('<Toast />', () => {
  beforeEach(() => useToastStore.getState().dismiss());

  it('띄운 문구가 없으면 아무것도 그리지 않는다', async () => {
    const view = await render(<Toast />, { wrapper: withInsets });
    expect(view.queryByTestId('toast')).toBeNull();
    await view.unmount();
  });

  it('성공은 체크 아이콘, 기본은 경고 아이콘을 그린다', async () => {
    useToastStore.getState().show('Username edited.', {
      variant: TOAST_VARIANT.success,
      placement: TOAST_PLACEMENT.top,
    });
    const ok = await render(<Toast />, { wrapper: withInsets });
    expect(ok.getByText('Username edited.')).toBeTruthy();
    expect(ok.getByTestId('toast-icon-success')).toBeTruthy();
    expect(ok.queryByTestId('toast-icon-error')).toBeNull();
    await ok.unmount();

    useToastStore.getState().show('실패했어요.');
    const err = await render(<Toast />, { wrapper: withInsets });
    expect(err.getByTestId('toast-icon-error')).toBeTruthy();
    expect(err.queryByTestId('toast-icon-success')).toBeNull();
    await err.unmount();
  });
});
