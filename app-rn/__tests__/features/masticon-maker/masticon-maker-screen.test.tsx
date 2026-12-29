import { act, fireEvent, render, screen } from '@testing-library/react-native';
import {
  Dimensions,
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { useLanguageStore } from '@/features/i18n/language-store';
import { MasticonMakerScreen } from '@/features/masticon-maker/masticon-maker-screen';
import { submitContestEntry } from '@/features/masticon-maker/contest-api';

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn() },
  useFocusEffect: jest.fn(),
}));
jest.mock('@/features/masticon-maker/save-masticon-image', () => ({
  saveMasticonImage: jest.fn(async () => true),
}));
jest.mock('@/features/masticon-maker/contest-api', () => ({
  ...jest.requireActual('@/features/masticon-maker/contest-api'),
  submitContestEntry: jest.fn(async () => ({ id: 'mock-1', submittedAt: '' })),
}));

/**
 * KAV 가 **받은** props(behavior · style)를 모아 둔다. iOS 의 KAV(padding)는 넘겨받은 style 위에
 * 자기 paddingBottom 을 덮어 그려서(`StyleSheet.compose(style, { paddingBottom })`) 호스트 View 의
 * paddingBottom 은 무엇을 넘기든 KAV 값(jest 에서는 0)이다 — 호스트를 보면 안드로이드 전용 가드를
 * 지워도 통과한다. (RNTL 14 는 호스트만 렌더해 `UNSAFE_getByType` 이 없다 — 진짜 KAV 를 감싸
 * 기록만 한다.)
 */
const mockKavProps: { testID?: string; behavior?: string; style?: unknown }[] = [];
jest.mock('react-native/Libraries/Components/Keyboard/KeyboardAvoidingView', () => {
  const actual = jest.requireActual(
    'react-native/Libraries/Components/Keyboard/KeyboardAvoidingView',
  );
  const { createElement } = jest.requireActual('react');
  function RecordingKeyboardAvoidingView(props: Record<string, unknown>) {
    mockKavProps.push(props);
    return createElement(actual.default, props);
  }
  return { ...actual, __esModule: true, default: RecordingKeyboardAvoidingView };
});

const submitMock = submitContestEntry as unknown as jest.Mock;

const LAYOUT = { nativeEvent: { layout: { width: 360, height: 72, x: 0, y: 0 } } };
const touch = (x: number, y: number) => ({ nativeEvent: { locationX: x, locationY: y } });

describe('마스티콘 만들기 화면', () => {
  it('도구 라벨은 표시 언어를 따르고 testID 는 예전 한국어 그대로다', async () => {
    await render(<MasticonMakerScreen />);
    expect(screen.getByTestId('maker-tool-되돌리기').props.accessibilityLabel).toBe('Undo');
    expect(screen.getByTestId('maker-tool-좌우대칭').props.accessibilityLabel).toBe('Mirror');
    expect(screen.getByText('Confirm')).toBeTruthy();
  });

  it('한국어 표시에서는 예전 라벨 그대로다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    await render(<MasticonMakerScreen />);
    expect(screen.getByTestId('maker-tool-되돌리기').props.accessibilityLabel).toBe('되돌리기');
    expect(screen.getByTestId('maker-tool-모두 지우기').props.accessibilityLabel).toBe(
      '모두 지우기',
    );
    expect(screen.getByText('확인')).toBeTruthy();
  });

  it('빈 판이면 확인이 꺼져 있고, 칸을 누르면 켜진다 · 되돌리기로 다시 빈 판', async () => {
    await render(<MasticonMakerScreen />);
    expect(screen.getByTestId('maker-confirm')).toBeDisabled();

    const canvas = screen.getByTestId('maker-canvas');
    await fireEvent(canvas, 'responderGrant', touch(5, 5));
    await fireEvent(canvas, 'responderRelease', touch(5, 5));
    expect(screen.getByTestId('maker-confirm')).toBeEnabled();

    await fireEvent.press(screen.getByTestId('maker-tool-되돌리기'));
    expect(screen.getByTestId('maker-confirm')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('maker-tool-앞으로'));
    expect(screen.getByTestId('maker-confirm')).toBeEnabled();
  });

  it('기본 캐릭터 → 색 → 이름 적고 지원', async () => {
    await render(<MasticonMakerScreen />);
    await fireEvent.press(screen.getByTestId('maker-own')); // 도구 줄 → 고르기 줄
    await fireEvent(screen.getByTestId('maker-characters-viewport'), 'layout', LAYOUT);
    await fireEvent.press(screen.getByTestId('maker-preset-octopus'));
    await fireEvent.press(screen.getByTestId('maker-confirm'));
    expect(screen.getByText('Color')).toBeTruthy();

    await fireEvent(screen.getByTestId('maker-colors-viewport'), 'layout', LAYOUT);
    await fireEvent.press(screen.getByTestId('maker-color-pink'));
    await fireEvent.press(screen.getByTestId('maker-confirm'));

    expect(screen.getByTestId('maker-submit')).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId('maker-name'), '문문이');
    await fireEvent.changeText(screen.getByTestId('maker-description'), '바다에서 왔어요');
    await fireEvent.press(screen.getByTestId('maker-submit'));
    expect(await screen.findByTestId('maker-close')).toBeTruthy();
    expect(submitMock).toHaveBeenCalledWith(
      expect.objectContaining({
        name: '문문이',
        description: '바다에서 왔어요',
        color: 'pink',
        basedOn: 'octopus',
      }),
    );
  });
});

/**
 * 완성 단계의 이름 · 소개 칸은 링 그림(300) 아래에 있다. 이 앱은 자판이 올라와도 창이 줄지 않아
 * (`useKeyboardLift` 주석) 그대로 두면 칸이 자판 · 아래 버튼 줄 뒤로 들어간다.
 *
 * 지키는 것: 포커스된 칸을 스크롤 영역 안으로 끌어올린다(두 플랫폼), 안드로이드는 자판 높이
 * (하단 안전영역 제외)를 바닥 패딩으로 얹었다가 내려가면 걷는다, iOS 는 KAV(padding)에 맡기고
 * 우리 쪽 바닥 패딩은 얹지 않는다.
 */
describe('완성 단계 — 자판이 올라온 동안', () => {
  const KEYBOARD = 336;
  const SCREEN_H = Dimensions.get('screen').height;
  const VIEWPORT = { nativeEvent: { layout: { x: 0, y: 0, width: 393, height: 200 } } };
  const NAME_FIELD = { nativeEvent: { layout: { x: 0, y: 448, width: 313, height: 46 } } };

  /**
   * 키보드 리스너를 잡아 두고 직접 발화시킨다. 같은 이벤트를 KAV 와 훅이 **둘 다** 듣기 때문에
   * 마지막 하나만 남기면(다른 테스트의 방식) KAV 쪽만 불린다 — 이벤트마다 전부 모아 둔다.
   */
  function captureKeyboard() {
    const handlers: Record<string, ((event?: unknown) => void)[]> = {};
    const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      cb: (event?: unknown) => void,
    ) => {
      (handlers[event] ??= []).push(cb);
      return { remove: jest.fn() };
    }) as unknown as typeof Keyboard.addListener);
    const emit = (event: string, payload?: unknown) =>
      act(async () => handlers[event]?.forEach((cb) => cb(payload)));
    return { spy, emit };
  }

  const shown = { endCoordinates: { screenY: SCREEN_H - KEYBOARD, height: KEYBOARD } };
  const body = () => StyleSheet.flatten(screen.getByTestId('maker-done-body').props.style);
  /** 가장 최근 렌더에서 완성 단계 KAV 가 받은 behavior 와 (펼친) style. */
  const doneKav = () => {
    const props = [...mockKavProps].reverse().find((p) => p.testID === 'maker-done-body');
    if (!props) throw new Error('완성 단계 KAV 가 렌더되지 않았다');
    return {
      behavior: props.behavior,
      style: StyleSheet.flatten(props.style as StyleProp<ViewStyle>),
    };
  };

  async function goToDone() {
    await fireEvent.press(screen.getByTestId('maker-own')); // 도구 줄 → 고르기 줄
    await fireEvent(screen.getByTestId('maker-characters-viewport'), 'layout', LAYOUT);
    await fireEvent.press(screen.getByTestId('maker-preset-octopus'));
    await fireEvent.press(screen.getByTestId('maker-confirm'));
    await fireEvent(screen.getByTestId('maker-colors-viewport'), 'layout', LAYOUT);
    await fireEvent.press(screen.getByTestId('maker-confirm'));
    expect(screen.getByTestId('maker-name')).toBeTruthy();
    // 고르기 줄(OptionPager)도 같은 ScrollView 프로토타입의 scrollTo({ x }) 를 부른다 — 여기서 비운다.
    jest.mocked(ScrollView.prototype.scrollTo).mockClear();
  }

  afterEach(() => {
    jest.restoreAllMocks();
    mockKavProps.length = 0;
  });

  it('iOS: 이름 칸에 포커스한 채 자판이 올라오면 그 칸 바닥(+24)이 보이게 스크롤하고, 패딩은 KAV 에 맡긴다', async () => {
    const { emit } = captureKeyboard();
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
    await render(<MasticonMakerScreen />);
    await goToDone();

    await fireEvent(screen.getByTestId('maker-done-scroll'), 'layout', VIEWPORT);
    await fireEvent(screen.getByTestId('maker-name'), 'layout', NAME_FIELD);
    await fireEvent(screen.getByTestId('maker-name'), 'focus');
    // 자판이 오기 전에는 건드리지 않는다.
    expect(scrollTo).not.toHaveBeenCalled();

    await emit('keyboardWillShow', shown);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 448 + 46 + 24 - 200, animated: true });
    // iOS 의 밀어 올림은 KAV(padding) 몫이다 — 이걸 끄면 iOS 에서 아무도 안 올린다.
    const kav = doneKav();
    expect(kav.behavior).toBe('padding');
    // 우리 쪽 바닥 패딩은 안드로이드 전용이다. padding 모드의 KAV 는 그 위에 자기 값을 덮어 그려서
    // iOS 에 얹어도 지금 화면은 같지만, behavior 가 height · position 으로 바뀌는 순간 KAV 의 밀어
    // 올림과 겹쳐 두 배로 뜬다 — KAV 가 받는 style 에는 바닥 패딩이 없어야 한다.
    expect(kav.style.paddingBottom).toBeUndefined();
  });

  describe('안드로이드', () => {
    const original = Platform.OS;
    beforeAll(() => {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    });
    afterAll(() => {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => original });
    });

    it('자판 높이(하단 안전영역 제외)만큼 바닥 패딩을 얹고 포커스된 칸을 끌어올리며, 내려가면 걷는다', async () => {
      const { emit } = captureKeyboard();
      const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
      await render(
        <SafeAreaInsetsContext.Provider value={{ top: 24, right: 0, bottom: 48, left: 0 }}>
          <MasticonMakerScreen />
        </SafeAreaInsetsContext.Provider>,
      );
      await goToDone();
      // 자판이 닫혀 있으면 원래 모양 그대로다.
      expect(body().paddingBottom ?? 0).toBe(0);
      // 안드로이드의 KAV 는 꺼 둔다(`useKeyboardLift` 주석) — 끄고 직접 얹는 것이 한 쌍이다.
      expect(doneKav().behavior).toBeUndefined();

      await fireEvent(screen.getByTestId('maker-done-scroll'), 'layout', VIEWPORT);
      await fireEvent(screen.getByTestId('maker-name'), 'layout', NAME_FIELD);
      await fireEvent(screen.getByTestId('maker-name'), 'focus');
      await emit('keyboardDidShow', shown);

      expect(body().paddingBottom).toBe(KEYBOARD - 48);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 448 + 46 + 24 - 200, animated: true });

      await emit('keyboardDidHide');
      expect(body().paddingBottom ?? 0).toBe(0);
    });
  });
});
