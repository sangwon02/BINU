import { act, render } from '@testing-library/react-native';
import {
  Dimensions,
  Keyboard,
  Platform,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { ChangeValueDialog } from '@/features/profile/components/change-value-dialog';

/**
 * 프로필 값 변경 창(이름 · 아이디 · 상태 메시지)이 자판에 가리지 않는지.
 *
 * 안드로이드는 자판이 올라와도 모달 창이 줄지 않는다(edge-to-edge — `useKeyboardLift` 주석).
 * 카드가 화면 가운데에 그대로 남으면 아래 버튼 줄이, 작은 기기 · 여러 줄 상태 메시지에서는
 * 입력칸까지 자판 뒤로 들어간다. 그래서 안드로이드는 KAV 를 끄고 자판 높이를 바닥 패딩으로
 * 직접 얹는다. iOS 는 KAV(padding)가 밀어 올림을 맡고, 우리 쪽 바닥 패딩은 얹지 않는다.
 *
 * ⚠️ 이 저장소의 RNTL 은 render/act 가 비동기다(await 필수).
 */

/**
 * KAV 가 **받은** props(behavior · style)를 모아 둔다.
 *
 * iOS 의 KAV(padding)는 넘겨받은 style 위에 자기 paddingBottom 을 덮어 그린다
 * (`StyleSheet.compose(style, { paddingBottom })`). 그래서 호스트 View 의 paddingBottom 은
 * 무엇을 넘기든 KAV 값(jest 에서는 레이아웃이 없어 0)이라, 호스트를 보는 단언은 절대 실패하지
 * 않는다 — 안드로이드 전용 가드를 지워도 통과했다. KAV 가 받은 값을 직접 봐야 한다.
 * (RNTL 14 는 호스트만 렌더해 `UNSAFE_getByType` 이 없다 — 진짜 KAV 를 감싸 기록만 한다.)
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

/** 가장 최근 렌더에서 이 testID 의 KAV 가 받은 behavior 와 (펼친) style. */
function lastKav(testID: string) {
  const props = [...mockKavProps].reverse().find((p) => p.testID === testID);
  if (!props) throw new Error(`KAV(${testID}) 가 렌더되지 않았다`);
  return {
    behavior: props.behavior,
    style: StyleSheet.flatten(props.style as StyleProp<ViewStyle>),
  };
}

const KEYBOARD = 336;
const SCREEN_H = Dimensions.get('screen').height;
const shown = { endCoordinates: { screenY: SCREEN_H - KEYBOARD, height: KEYBOARD } };

/**
 * 키보드 리스너를 잡아 두고 직접 발화시킨다. 같은 이벤트를 KAV 와 훅이 **둘 다** 듣기 때문에
 * 이벤트마다 전부 모아 두고 한꺼번에 부른다.
 */
function captureKeyboard() {
  const handlers: Record<string, ((event?: unknown) => void)[]> = {};
  jest.spyOn(Keyboard, 'addListener').mockImplementation(((
    event: string,
    cb: (event?: unknown) => void,
  ) => {
    (handlers[event] ??= []).push(cb);
    return { remove: jest.fn() };
  }) as unknown as typeof Keyboard.addListener);
  return (event: string, payload?: unknown) =>
    act(async () => handlers[event]?.forEach((cb) => cb(payload)));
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

async function renderDialog() {
  const view = await render(
    <ChangeValueDialog
      testID="dialog-bio"
      visible
      title="Edit Status Message"
      fieldLabel="Status Message"
      initialValue="hello"
      maxLength={60}
      multiline
      onConfirm={jest.fn()}
      onDismiss={jest.fn()}
    />,
  );
  const backdrop = () => StyleSheet.flatten(view.getByTestId('dialog-bio-backdrop').props.style);
  return { view, backdrop };
}

afterEach(() => {
  jest.restoreAllMocks();
  mockKavProps.length = 0;
});

describe('<ChangeValueDialog /> — 안드로이드 자판', () => {
  withPlatform('android');

  it('자판이 올라오면 그 높이만큼 바닥 패딩을 얹어 카드를 자판 위로 올리고, 내려가면 원래 여백으로 돌아간다', async () => {
    const emit = captureKeyboard();
    const { view, backdrop } = await renderDialog();
    try {
      // 닫혀 있을 때는 원래 모양(사방 20) 그대로다.
      expect(backdrop().padding).toBe(20);
      expect(backdrop().paddingBottom).toBeUndefined();

      // 안드로이드의 KAV 는 내려가도 패딩을 안 걷는 일이 있어(`useKeyboardLift` 주석) 꺼 둔다 —
      // 켜면 위 패딩과 겹친다. 끄고 직접 얹는 것이 한 쌍이다.
      expect(lastKav('dialog-bio-backdrop').behavior).toBeUndefined();

      await emit('keyboardDidShow', shown);
      expect(backdrop().paddingBottom).toBe(KEYBOARD);

      await emit('keyboardDidHide');
      expect(backdrop().paddingBottom).toBeUndefined();
      expect(backdrop().padding).toBe(20);
    } finally {
      await view.unmount();
    }
  });
});

describe('<ChangeValueDialog /> — iOS 자판', () => {
  withPlatform('ios');

  it('밀어 올림은 KAV 에 맡기고 자판 높이를 덧얹지 않는다', async () => {
    const emit = captureKeyboard();
    const { view } = await renderDialog();
    try {
      await emit('keyboardWillShow', shown);
      const kav = lastKav('dialog-bio-backdrop');
      // iOS 는 KAV(padding)가 카드를 자판 위로 올린다 — 이걸 끄면 iOS 에서 아무도 안 올린다.
      expect(kav.behavior).toBe('padding');
      // 우리 쪽 바닥 패딩은 안드로이드 전용이다. padding 모드의 KAV 는 그 위에 자기 값을 덮어
      // 그려서 iOS 에 얹어도 지금 화면은 같지만, behavior 가 height · position 으로 바뀌는 순간
      // KAV 의 밀어 올림과 겹쳐 두 배로 뜬다 — style 은 원래 여백(20) 그대로여야 한다.
      expect(kav.style.paddingBottom).toBeUndefined();
      expect(kav.style.padding).toBe(20);
    } finally {
      await view.unmount();
    }
  });
});
