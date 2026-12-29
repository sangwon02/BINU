/**
 * "Add to Schedule" 시트 — 자판이 제목 · 장소 칸을 가리지 않는다.
 *
 * 이 앱은 자판이 올라와도 창이 줄지 않는다(`useKeyboardLift` 주석). 시트가 뜨는 RN `Modal`
 * 창도 같아서, 제목 · 장소 칸을 열면 자판이 시트 아래쪽을 덮어 칸이 자판 뒤로 숨었다
 * (2026-10-29). 시트 바닥에 자판 높이만큼 여백을 얹어 시트째 자판 위로 올린다.
 *
 * 그 여백도 시트 높이에 들어가므로, 자판이 올라와 있는 동안은 시트 최대 높이(90%)를 "화면 −
 * 상단 안전영역" 으로 푼다 — 아니면 작은 화면에서 시트가 잘리고 버튼 줄이 자판 뒤로 밀린다.
 * 그래도 잘리면(더 작은 화면 · 더 높은 자판) 행 묶음만 스크롤로 줄고 버튼 줄은 자판 위에 남는다.
 */
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { Dimensions, Keyboard, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { AddToScheduleSheet } from '@/features/schedule/components/add-to-schedule-sheet';
import type { FoundAppointment } from '@/features/schedule/appointment-parser';

// 움직임은 이 테스트의 관심이 아니다 — 시트가 바로 제자리에 있게 한다.
jest.mock('@/components/use-sheet-entrance', () => ({
  useSheetMotion: () => ({
    scrimStyle: {},
    sheetStyle: {},
    onSheetLayout: () => {},
    animateOut: () => {},
  }),
}));

// 등록(SecureStore · 알림 예약)은 이 테스트가 누르지 않는다.
jest.mock('@/features/schedule/schedule-store', () => ({
  useScheduleStore: (select: (s: { add: () => Promise<void> }) => unknown) =>
    select({ add: () => Promise.resolve() }),
}));

/** 등록된 키보드 리스너를 잡아 두고 직접 발화시킨다(use-composer-bottom-inset 테스트와 같은 방식). */
function captureKeyboardListeners() {
  const handlers: Record<string, (event: unknown) => void> = {};
  const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
    event: string,
    cb: (event: unknown) => void,
  ) => {
    handlers[event] = cb;
    return { remove: jest.fn() };
  }) as unknown as typeof Keyboard.addListener);
  return { handlers, spy };
}

function appointment(): FoundAppointment {
  const next = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
  return {
    when: {
      year: next.getFullYear(),
      month: next.getMonth() + 1,
      day: next.getDate(),
      hour: 19,
      minute: 0,
    },
    hasExplicitDate: true,
    meridiemGuessed: false,
    matched: '저녁 7시',
    spans: [],
  };
}

const BOTTOM_INSET = 34;
const TOP_INSET = 62;

async function renderSheet() {
  return render(
    <SafeAreaInsetsContext.Provider
      value={{ top: TOP_INSET, right: 0, bottom: BOTTOM_INSET, left: 0 }}
    >
      <AddToScheduleSheet
        appointment={appointment()}
        peerName="민지"
        conversationId="peer-minji"
        onClose={jest.fn()}
      />
    </SafeAreaInsetsContext.Provider>,
  );
}

it('자판이 닫혀 있으면 하단 안전영역만, 올라오면 자판 높이만큼 시트를 올리고, 내려가면 되돌린다', async () => {
  const { handlers, spy } = captureKeyboardListeners();
  const view = await renderSheet();
  try {
    const padding = () =>
      StyleSheet.flatten(view.getByTestId('schedule-sheet-card').props.style).paddingBottom;
    // 예전 그대로 — 홈 인디케이터 · 내비게이션 바만큼.
    expect(padding()).toBe(BOTTOM_INSET);

    // 제목 행을 눌러 칸을 열면 자판이 뜬다.
    await fireEvent.press(view.getByTestId('schedule-sheet-title'));
    expect(view.getByTestId('schedule-sheet-title-input')).toBeTruthy();

    const keyboardHeight = 336;
    await act(async () =>
      (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
        endCoordinates: {
          screenY: Dimensions.get('screen').height - keyboardHeight,
          height: keyboardHeight,
        },
      }),
    );
    // 자판 높이(화면 바닥 → 자판 윗변)만큼 — 안전영역은 자판이 덮으므로 더하지 않는다.
    expect(padding()).toBe(keyboardHeight);

    await act(async () => (handlers.keyboardWillHide ?? handlers.keyboardDidHide)?.(undefined));
    expect(padding()).toBe(BOTTOM_INSET);
  } finally {
    await view.unmount();
    spy.mockRestore();
  }
});

it('장소 칸을 열 때도 같은 길로 올라온다', async () => {
  const { handlers, spy } = captureKeyboardListeners();
  const view = await renderSheet();
  try {
    await fireEvent.press(view.getByTestId('schedule-sheet-place'));
    expect(view.getByTestId('schedule-sheet-place-input')).toBeTruthy();

    await act(async () =>
      (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
        endCoordinates: { screenY: Dimensions.get('screen').height - 300, height: 300 },
      }),
    );
    expect(
      StyleSheet.flatten(view.getByTestId('schedule-sheet-card').props.style).paddingBottom,
    ).toBe(300);
  } finally {
    await view.unmount();
    spy.mockRestore();
  }
});

/**
 * 시트 래퍼(`BottomSheetModal` 의 `sheetWrapStyle` 을 받는 뷰)의 스타일 — 카드에서 위로 올라가며
 * `maxHeight` 를 가진 첫 조상을 찾는다.
 */
function sheetWrapStyleOf(view: Awaited<ReturnType<typeof renderSheet>>) {
  let node = view.getByTestId('schedule-sheet-card').parent;
  while (node) {
    const style = StyleSheet.flatten(node.props.style) as { maxHeight?: unknown } | undefined;
    if (style?.maxHeight !== undefined) return style;
    node = node.parent;
  }
  throw new Error('maxHeight 를 가진 시트 래퍼를 못 찾았다');
}

it('자판이 올라와 있는 동안만 시트 최대 높이를 "화면 − 상단 안전영역" 으로 풀어 버튼 줄까지 자판 위에 둔다', async () => {
  const { handlers, spy } = captureKeyboardListeners();
  const view = await renderSheet();
  try {
    // 자판이 닫혀 있으면 예전 제한 그대로.
    expect(sheetWrapStyleOf(view).maxHeight).toBe('90%');

    await fireEvent.press(view.getByTestId('schedule-sheet-title'));
    const screenH = Dimensions.get('screen').height;
    const keyboardHeight = 336;
    const keyboardTop = screenH - keyboardHeight;
    await act(async () =>
      (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
        endCoordinates: { screenY: keyboardTop, height: keyboardHeight },
      }),
    );

    const cap = sheetWrapStyleOf(view).maxHeight;
    expect(cap).toBe(screenH - TOP_INSET);
    // 제한에서 자판 여백을 뺀 몫 = 상태바 아래 ~ 자판 윗변. 시트 내용(제목 · 날짜 · 장소 행 +
    // 버튼 줄)은 이 안에 들어가므로 무엇도 자판 뒤로 밀려 내려가지 않는다. 90% 로 두면 이 몫이
    // 화면의 10% − 상단 안전영역만큼 더 작아진다.
    const padding = StyleSheet.flatten(
      view.getByTestId('schedule-sheet-card').props.style,
    ).paddingBottom;
    expect((cap as number) - (padding as number)).toBe(keyboardTop - TOP_INSET);

    // 내려가면 예전 제한으로 돌아온다.
    await act(async () => (handlers.keyboardWillHide ?? handlers.keyboardDidHide)?.(undefined));
    expect(sheetWrapStyleOf(view).maxHeight).toBe('90%');
  } finally {
    await view.unmount();
    spy.mockRestore();
  }
});

/**
 * 그래도 시트가 잘리는 경우(≈640dp 화면 · 삼성 자판 숫자 줄 · 큰 글씨 — 2026-10-29 리뷰 S6-2).
 * 예전엔 내용이 줄지 않아 넘친 만큼 버튼 줄(취소 · 추가)이 자판 뒤 여백으로 밀려 내려갔다.
 * 행 묶음만 `ScrollView` 에 넣어 그것만 줄고, 손잡이 · 버튼 줄은 그대로 남게 한다.
 */
describe('시트가 잘려도 버튼 줄은 자판 위에 남는다', () => {
  it('행 묶음만 줄어드는 스크롤 영역에 있고, 버튼 줄은 그 밖(카드 맨 아래)에 있다', async () => {
    const view = await renderSheet();
    try {
      const scroll = view.getByTestId('schedule-sheet-contents');
      const style = StyleSheet.flatten(scroll.props.style);
      // 잘리면 줄고(flexShrink 1), 안 잘리면 내용 높이 그대로(flexGrow 0 — 예전 모양과 같다).
      expect(style.flexShrink).toBe(1);
      expect(style.flexGrow).toBe(0);
      // 칸에 쓰는 중에도(자판이 떠 있어도) 행 · 스테퍼가 한 번에 눌린다 — 예전엔 그냥 View 였다.
      expect(scroll.props.keyboardShouldPersistTaps).toBe('handled');
      expect(scroll.props.bounces).toBe(false);

      for (const id of ['schedule-sheet-title', 'schedule-sheet-date', 'schedule-sheet-place']) {
        expect(within(scroll).queryByTestId(id)).not.toBeNull();
      }
      for (const id of ['schedule-sheet-cancel', 'schedule-sheet-add']) {
        expect(within(scroll).queryByTestId(id)).toBeNull();
        expect(view.getByTestId(id)).toBeTruthy();
      }
    } finally {
      await view.unmount();
    }
  });

  // 장소는 맨 아래 행이다 — 자판이 올라와 시트가 잘리면서 영역이 줄면 쓰던 칸이 영역 아래로 빠진다.
  it('장소를 쓰는 중에 스크롤 영역 크기가 바뀌면 끝까지 내려 칸을 보인다(제목은 맨 위라 그대로)', async () => {
    const scrollToEnd = jest.spyOn(ScrollView.prototype, 'scrollToEnd');
    const view = await renderSheet();
    try {
      const relayout = (height: number) =>
        fireEvent(view.getByTestId('schedule-sheet-contents'), 'layout', {
          nativeEvent: { layout: { x: 0, y: 20, width: 390, height } },
        });

      await fireEvent.press(view.getByTestId('schedule-sheet-title'));
      await relayout(200);
      expect(scrollToEnd).not.toHaveBeenCalled();

      await fireEvent.press(view.getByTestId('schedule-sheet-place'));
      await relayout(180);
      expect(scrollToEnd).toHaveBeenCalledWith({ animated: false });
    } finally {
      await view.unmount();
      scrollToEnd.mockRestore();
    }
  });
});

/**
 * 입력창에 쓰다가(자판이 떠 있는 채) 말풍선의 "일정 추가" 를 누르면 시트가 자판이 이미 올라온
 * 뒤에 마운트된다 — show 이벤트를 못 받아 예전엔 iOS 에서 시트가 자판 뒤에 깔렸다(리뷰 S6-4).
 */
it('자판이 이미 올라와 있을 때 열어도 처음부터 자판 위에 선다', async () => {
  const { spy } = captureKeyboardListeners();
  const keyboardHeight = 336;
  const screenH = Dimensions.get('screen').height;
  const visible = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
  const metrics = jest.spyOn(Keyboard, 'metrics').mockReturnValue({
    screenX: 0,
    screenY: screenH - keyboardHeight,
    width: 390,
    height: keyboardHeight,
  });
  const view = await renderSheet();
  try {
    expect(
      StyleSheet.flatten(view.getByTestId('schedule-sheet-card').props.style).paddingBottom,
    ).toBe(keyboardHeight);
    expect(sheetWrapStyleOf(view).maxHeight).toBe(screenH - TOP_INSET);
  } finally {
    await view.unmount();
    spy.mockRestore();
    visible.mockRestore();
    metrics.mockRestore();
  }
});
