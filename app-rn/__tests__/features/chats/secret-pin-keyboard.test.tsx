/**
 * 채팅방 비밀번호 설정 화면 — 자판이 확인 칸을 가리지 않는다.
 *
 * 이 앱은 자판이 올라와도 창이 줄지 않는다(`useKeyboardLift` 주석). 작은 화면에서는 확인 칸과
 * 그 아래 "일치하지 않아요" 가 숫자 자판 밑에 깔렸고, 본문이 화면에 다 들어가 스크롤도 안 돼
 * 꺼낼 수 없었다. 자판이 버튼 묶음을 넘어 가린 만큼 스크롤 영역을 줄이고 포커스된 칸을
 * 끌어올리는지 지킨다.
 */

import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Dimensions, Keyboard, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

// 화면은 라우트 파일이라 default export 로 가져온다.
import SecretPinScreen from '@/app/(app)/secret-pin/[conversationId]';

// jest.mock 은 babel-jest 가 import 위로 끌어올린다.
jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    setItemAsync: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    getItemAsync: jest.fn(async (k: string) => (store.has(k) ? store.get(k)! : null)),
    deleteItemAsync: jest.fn(async (k: string) => {
      store.delete(k);
    }),
  };
});

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => ({ conversationId: 'r_kb' }),
}));

/**
 * 등록된 키보드 리스너를 잡아 두고 직접 발화시킨다(use-composer-bottom-inset 테스트와 같은
 * 방식). 한 이벤트에 여럿이 붙어도 모두 부른다.
 */
function captureKeyboardListeners() {
  const handlers: Record<string, ((event: unknown) => void)[]> = {};
  const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
    event: string,
    cb: (event: unknown) => void,
  ) => {
    (handlers[event] ??= []).push(cb);
    return { remove: jest.fn() };
  }) as unknown as typeof Keyboard.addListener);
  const emit = (names: string[], event: unknown) =>
    act(async () => {
      for (const name of names) for (const cb of handlers[name] ?? []) cb(event);
    });
  return {
    spy,
    show: (height: number) =>
      emit(['keyboardWillShow', 'keyboardDidShow'], {
        endCoordinates: { screenY: Dimensions.get('screen').height - height, height },
      }),
    hide: () => emit(['keyboardWillHide', 'keyboardDidHide'], undefined),
  };
}

type Rendered = Awaited<ReturnType<typeof render>>;

async function layout(view: Rendered, testID: string, box: object) {
  await fireEvent(view.getByTestId(testID), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 353, height: 0, ...box } },
  });
}

const marginBottom = (view: Rendered) =>
  StyleSheet.flatten(view.getByTestId('pin-scroll').props.style).marginBottom;

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

it('확인 칸에 포커스가 있으면 자판이 버튼 묶음을 넘어 가린 만큼 스크롤 영역을 줄이고 그 칸을 끌어올린다', async () => {
  const keyboard = captureKeyboardListeners();
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
  const view = await render(
    <SafeAreaInsetsContext.Provider value={{ top: 62, right: 0, bottom: 34, left: 0 }}>
      <SecretPinScreen />
    </SafeAreaInsetsContext.Provider>,
  );
  await waitFor(() => expect(view.queryByTestId('pin-confirm-input')).not.toBeNull());

  await layout(view, 'pin-actions', { height: 128 });
  await layout(view, 'pin-scroll', { height: 540 });
  // 확인 칸 묶음(라벨 · 칸 · 오류)의 바닥은 본문 기준 450 — 자판 윗변(540+128+34−300 = 402)
  // 아래라 자판에 깔린다.
  await layout(view, 'pin-confirm-group', { y: 340, height: 110 });
  // 자판이 닫혀 있으면 화면은 그대로다.
  expect(marginBottom(view)).toBe(0);

  await fireEvent(view.getByTestId('pin-confirm-input'), 'focus');
  await keyboard.show(300);
  // 자판 300 − 하단 안전영역 34 − 버튼 묶음 128 = 138 만큼 스크롤 영역이 자판 밑에 깔렸다.
  expect(marginBottom(view)).toBe(300 - 34 - 128);

  // 줄어든 스크롤 영역(540 − 138)이 다시 재지면 칸 바닥 + 여유 24 가 영역 안에 들어오게 내린다.
  scrollTo.mockClear();
  await layout(view, 'pin-scroll', { height: 540 - 138 });
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 450 + 24 - (540 - 138), animated: true });

  await keyboard.hide();
  expect(marginBottom(view)).toBe(0);
});

it('보이는 칸(첫 칸)에 포커스가 있으면 스크롤하지 않는다', async () => {
  const keyboard = captureKeyboardListeners();
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
  const view = await render(
    <SafeAreaInsetsContext.Provider value={{ top: 62, right: 0, bottom: 34, left: 0 }}>
      <SecretPinScreen />
    </SafeAreaInsetsContext.Provider>,
  );
  await waitFor(() => expect(view.queryByTestId('pin-new-input')).not.toBeNull());

  await layout(view, 'pin-actions', { height: 128 });
  await layout(view, 'pin-new-group', { y: 190, height: 130 });
  await fireEvent(view.getByTestId('pin-new-input'), 'focus');
  await keyboard.show(300);
  scrollTo.mockClear();
  await layout(view, 'pin-scroll', { height: 540 - 138 });
  // 칸 바닥 320 + 24 가 줄어든 영역 402 안이다.
  expect(scrollTo).not.toHaveBeenCalled();
});
