import { act, renderHook } from '@testing-library/react-native';
import { Dimensions, Keyboard, Platform } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import type { ReactNode } from 'react';

import {
  useComposerBottomInset,
  useKeyboardLift,
} from '@/features/chats/use-composer-bottom-inset';

/**
 * 입력창이 홈 인디케이터에 붙어버리던 회귀를 잡는다 (모든 채팅방 공통).
 *
 * 스레드 화면들은 `SafeAreaView edges={['top']}` 이라 하단 인셋이 자동으로
 * 붙지 않는다. 이 훅이 그 인셋을 대신 얹어 주는데, 키보드가 올라온 동안에는
 * KeyboardAvoidingView(behavior="padding") 가 이미 키보드 높이(홈 인디케이터
 * 영역 포함)만큼 밀어 올리므로 인셋을 빼야 입력창과 키보드가 붙는다.
 */

/** 등록된 키보드 리스너를 잡아 두고 테스트에서 직접 발화시킨다. */
function captureKeyboardListeners() {
  const handlers: Record<string, (event?: unknown) => void> = {};
  jest.spyOn(Keyboard, 'addListener').mockImplementation(((
    event: string,
    cb: (event?: unknown) => void,
  ) => {
    handlers[event] = cb;
    return { remove: jest.fn() };
  }) as unknown as typeof Keyboard.addListener);
  return handlers;
}

function withInsets(bottom: number) {
  return function InsetsWrapper({ children }: { children: ReactNode }) {
    return (
      <SafeAreaInsetsContext.Provider value={{ top: 62, right: 0, bottom, left: 0 }}>
        {children}
      </SafeAreaInsetsContext.Provider>
    );
  };
}

/** 이 스택에서는 첫 렌더가 한 tick 뒤에 커밋된다 — 읽기 전에 비워 준다. */
async function mount(bottom: number | null) {
  const view = await renderHook(() => useComposerBottomInset(), {
    wrapper: bottom === null ? undefined : withInsets(bottom),
  });
  await act(async () => {});
  return view;
}

afterEach(() => jest.restoreAllMocks());

it('키보드가 닫혀 있으면 하단 safe-area 인셋을 그대로 얹는다', async () => {
  const { result } = await mount(34);
  expect(result.current).toBe(34);
});

it('키보드가 올라오면 0 으로 떨어져 입력창과 키보드 사이가 뜨지 않는다', async () => {
  const handlers = captureKeyboardListeners();
  const { result } = await mount(34);
  expect(result.current).toBe(34);

  await act(async () => (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.());
  expect(result.current).toBe(0);

  await act(async () => (handlers.keyboardWillHide ?? handlers.keyboardDidHide)?.());
  expect(result.current).toBe(34);
});

it('SafeAreaProvider 가 없어도 던지지 않고 0 을 돌려준다', async () => {
  // 스레드 렌더 테스트들은 화면을 프로바이더 없이 바로 마운트한다 —
  // `useSafeAreaInsets()` 를 썼다면 이 지점에서 스위트가 통째로 죽는다.
  const { result } = await mount(null);
  expect(result.current).toBe(0);
});

it('인셋이 0 인 기기(홈 버튼)에서는 여백을 더하지 않는다', async () => {
  const { result } = await mount(0);
  expect(result.current).toBe(0);
});

/**
 * 자판이 이미 올라와 있는 채로 마운트되는 경우 (2026-10-29 리뷰 S6-4).
 *
 * 입력창에 쓰다가(자판이 떠 있는 채) "일정 추가" 시트나 말풍선 메뉴를 열면 새 훅 인스턴스는
 * show 이벤트를 못 받는다. 예전에는 0 으로 시작해 iOS 에서 시트 버튼이 자판 뒤에 깔렸다.
 * 첫 값을 `Keyboard.isVisible()` · `Keyboard.metrics()` 에서 show 이벤트와 같은 식으로 읽는다.
 */
describe('마운트할 때 자판이 이미 올라와 있으면', () => {
  const SCREEN_H = Dimensions.get('screen').height;
  // 높이는 일부러 screenY 와 어긋나게 준다 — 안드로이드의 height 는 내비게이션 바를 뺀 값이라
  // screenY 로 잰 값보다 작다. show 이벤트와 같은 식(screenY 기준)인지가 여기서 갈린다.
  const LIFT = 336;
  const metrics = { screenX: 0, screenY: SCREEN_H - LIFT, width: 390, height: LIFT - 48 };

  function keyboardAlreadyUp(frame: object | undefined = metrics) {
    jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
    jest.spyOn(Keyboard, 'metrics').mockReturnValue(frame as ReturnType<typeof Keyboard.metrics>);
  }

  function withPlatform(os: 'ios' | 'android') {
    const original = Platform.OS;
    beforeAll(() => {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });
    });
    afterAll(() => {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => original });
    });
  }

  async function mountLift() {
    const view = await renderHook(() => useKeyboardLift(), { wrapper: withInsets(34) });
    await act(async () => {});
    return view;
  }

  const shownEvent = (lift: number) => ({
    endCoordinates: { screenY: SCREEN_H - lift, height: lift },
  });

  it('첫 값부터 자판 윗변(screenY)까지 올리고 하단 인셋은 얹지 않는다', async () => {
    captureKeyboardListeners();
    keyboardAlreadyUp();
    const { result } = await mountLift();
    expect(result.current).toEqual({ composerBottomInset: 0, keyboardLift: LIFT });
  });

  it('프레임에 screenY 가 없으면 show 이벤트처럼 height 로 대신한다', async () => {
    captureKeyboardListeners();
    keyboardAlreadyUp({ height: 280 });
    const { result } = await mountLift();
    expect(result.current).toEqual({ composerBottomInset: 0, keyboardLift: 280 });
  });

  it('자판이 닫혀 있으면 예전처럼 닫힘에서 시작한다', async () => {
    captureKeyboardListeners();
    jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false);
    const metricsSpy = jest.spyOn(Keyboard, 'metrics');
    const { result } = await mountLift();
    expect(result.current).toEqual({ composerBottomInset: 34, keyboardLift: 0 });
    // 닫혀 있으면 (낡았을 수 있는) 프레임을 읽지도 않는다.
    expect(metricsSpy).not.toHaveBeenCalled();
  });

  it('isVisible · metrics 가 없는 부분 mock 의 Keyboard 에서도 던지지 않고 닫힘으로 시작한다', async () => {
    captureKeyboardListeners();
    const keyboard = Keyboard as unknown as Record<string, unknown>;
    Object.defineProperty(keyboard, 'isVisible', { configurable: true, value: undefined });
    Object.defineProperty(keyboard, 'metrics', { configurable: true, value: undefined });
    try {
      const { result } = await mountLift();
      expect(result.current).toEqual({ composerBottomInset: 34, keyboardLift: 0 });
    } finally {
      // 인스턴스 위에 덮은 것만 걷어 원래(프로토타입) 메서드로 돌린다.
      delete keyboard.isVisible;
      delete keyboard.metrics;
    }
    expect(typeof Keyboard.isVisible).toBe('function');
  });

  describe('iOS', () => {
    withPlatform('ios');

    it('내려가면 예전처럼 0 으로 못박는다', async () => {
      const handlers = captureKeyboardListeners();
      keyboardAlreadyUp();
      const { result } = await mountLift();
      await act(async () => handlers.keyboardWillHide?.());
      expect(result.current).toEqual({ composerBottomInset: 34, keyboardLift: 0 });
    });

    // isVisible 은 RN 이 did* 로 적어 둔 값이라 내려가는 애니메이션 동안에도 true 다 —
    // willHide 가 이미 지나간 뒤 마운트되면 did* 로라도 걷지 않으면 여백이 남는다.
    it('내려가는 중에 마운트돼 willHide 를 놓쳤으면 didHide 로 걷는다', async () => {
      const handlers = captureKeyboardListeners();
      keyboardAlreadyUp();
      const { result } = await mountLift();
      expect(result.current.keyboardLift).toBe(LIFT);
      await act(async () => handlers.keyboardDidHide?.());
      expect(result.current).toEqual({ composerBottomInset: 34, keyboardLift: 0 });
    });

    it('올라오는 중에 마운트돼 willShow 를 놓쳤으면 didShow 로 올린다', async () => {
      const handlers = captureKeyboardListeners();
      jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false);
      const { result } = await mountLift();
      await act(async () => handlers.keyboardDidShow?.(shownEvent(300)));
      expect(result.current).toEqual({ composerBottomInset: 0, keyboardLift: 300 });
    });

    // will* 을 한 번 받은 뒤로는 예전과 똑같이 will* 만 쓴다 — did* 는 한 박자 늦게 오고,
    // 빠르게 여닫으면 순서가 엇갈릴 수 있다.
    it('will* 을 한 번 받은 뒤로는 did* 를 보지 않는다', async () => {
      const handlers = captureKeyboardListeners();
      const { result } = await mountLift();
      await act(async () => handlers.keyboardWillShow?.(shownEvent(300)));
      await act(async () => handlers.keyboardDidHide?.());
      expect(result.current).toEqual({ composerBottomInset: 0, keyboardLift: 300 });
      await act(async () => handlers.keyboardWillHide?.());
      await act(async () => handlers.keyboardDidShow?.(shownEvent(300)));
      expect(result.current).toEqual({ composerBottomInset: 34, keyboardLift: 0 });
    });
  });

  describe('안드로이드', () => {
    withPlatform('android');

    it('did* 만 듣고, 내려가면 0 으로 못박는다', async () => {
      const handlers = captureKeyboardListeners();
      keyboardAlreadyUp();
      const { result } = await mountLift();
      expect(result.current).toEqual({ composerBottomInset: 0, keyboardLift: LIFT });
      // 안드로이드는 will* 이 오지 않는다 — 보충 리스너도 따로 붙이지 않는다.
      expect(Object.keys(handlers).sort()).toEqual(['keyboardDidHide', 'keyboardDidShow']);
      await act(async () => handlers.keyboardDidHide?.());
      expect(result.current).toEqual({ composerBottomInset: 34, keyboardLift: 0 });
    });
  });
});
