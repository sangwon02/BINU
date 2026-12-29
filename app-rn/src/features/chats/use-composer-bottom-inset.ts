import { useContext, useEffect, useState } from 'react';
import { Dimensions, Keyboard, Platform } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

/**
 * 입력창 아래에 더해 줄 여백.
 *
 * 스레드 화면들은 `SafeAreaView edges={['top']}` 이라 하단 인셋이 붙지 않는다.
 * 그대로 두면 홈 인디케이터가 있는 기기에서 입력창이 화면 맨 밑에 붙어버린다.
 *
 * 키보드가 올라오면 입력창은 이미 키보드 높이만큼 밀려 올라가 있고, iOS 키보드
 * 프레임에는 홈 인디케이터 영역이 포함돼 있다 — 이때도 인셋을 더하면 입력창과
 * 키보드 사이가 그만큼 뜬다. 그래서 키보드가 닫혀 있을 때만 인셋을 얹는다.
 *
 * 인셋은 `useSafeAreaInsets()` 가 아니라 컨텍스트에서 직접 읽는다 — 그 훅은
 * 위에 `<SafeAreaProvider>` 가 없으면 던지는데, 스레드 렌더 테스트들은 화면을
 * 프로바이더 없이 바로 마운트한다. 실제 앱은 `src/app/_layout.tsx` 에서 감싸므로
 * 기기에서는 항상 실제 인셋이 들어온다.
 */
export function useComposerBottomInset(): number {
  return useKeyboardLift().composerBottomInset;
}

export interface KeyboardLift {
  /** 입력창 바 아래에 더할 여백 (키보드가 닫혀 있을 때만 안전영역). */
  composerBottomInset: number;
  /**
   * 스레드 본문(목록+입력창)을 밀어 올릴 높이. 키보드가 닫히면 0.
   *
   * **Android 에서 이 값을 컨테이너 `paddingBottom` 으로 직접 얹는다.**
   * 자세한 사정은 아래 ⚠️ 참조.
   */
  keyboardLift: number;
}

/**
 * 키보드에 따른 입력창 위치 — 인셋과 밀어 올릴 높이를 함께 돌려준다.
 *
 * ## ⚠️ 왜 `KeyboardAvoidingView` 만 믿지 않는가 (Android)
 *
 * `KeyboardAvoidingView behavior="padding"` 은 **키보드를 내려도 자기 패딩을 걷지
 * 않는 경우가 있다.** 그러면 입력창이 뜬 자리에 그대로 남고 아래가 검게 비며, 자판을
 * 다시 여닫아도 그대로다 — 방을 나갔다 와야(리마운트) 풀린다.
 *
 * 2026-09-02 갤럭시 노트8(420dpi · 배율 2.625)에서 실측:
 *
 *   정상(방 진입 직후)      입력창 아래 여백  37px
 *   자판 여닫은 뒤          입력창 아래 여백 226px   → 남은 패딩 189px ≈ 72dp
 *
 * 같은 상황의 키보드 이벤트는 **정상**이었다:
 *
 *   [kb] keyboardDidShow · height=334 · insets.bottom=48
 *   [kb] keyboardDidHide · height=0   · insets.bottom=48
 *
 * 즉 이벤트도 인셋도 제대로 돌아온다(48 → 0 → 48). 남는 것은 KAV 안쪽 상태뿐이라,
 * 소거법으로 원인이 거기에 있다.
 *
 * 그래서 KAV 를 비활성(`behavior` 미지정 = 그냥 View)으로 두고, **여기서 나온
 * `keyboardLift` 를 컨테이너 패딩으로 직접 얹는다.** 우리가 계산하면 내려갈 때 0 이
 * 되는 것이 보장된다.
 *
 * ⚠️ **KAV 를 끄기만 하고 이 값을 안 얹으면 입력창이 아예 안 올라온다.** 2026-09-02 에
 * 정확히 그렇게 했다가 채팅이 불가능해졌다(매니페스트에 `adjustResize` 가 있어도 이
 * 앱에서는 창이 줄어들지 않는다). 둘은 한 쌍이다 — 한쪽만 되돌리지 마라.
 *
 * ## 두 플랫폼이 같은 길을 쓴다
 *
 * `endCoordinates.screenY` 는 iOS·Android 둘 다 준다. 스레드 루트가
 * `SafeAreaView edges={['top']}` 이라 컨테이너 바닥이 화면 끝(안드로이드 네비바 ·
 * 아이폰 홈 인디케이터 뒤)까지 내려가는 것도 같다. 그래서 "화면 높이 − 자판 윗변"
 * 이 두 플랫폼 모두에서 정확한 밀어올림이 된다 — 기기별 상수나 산술 보정이 없다.
 *
 * ## 자판이 이미 올라와 있을 때 마운트되면
 *
 * 이벤트만 들으면 마운트 **전에** 올라온 자판을 모른다 — 입력창에 쓰다가(자판이 떠 있는 채)
 * "일정 추가" 시트나 말풍선 길게 누르기 메뉴를 열면, 새 인스턴스는 show 를 못 받아 0 으로
 * 시작했고 iOS 에서 시트 버튼이 자판 뒤에 깔렸다(시트 안 칸을 눌러 자판이 다시 올라올
 * 때까지). 그래서 첫 상태를 `Keyboard.isVisible()` · `Keyboard.metrics()` 에서 읽는다 — 높이는
 * show 이벤트와 같은 식(`liftOf`, screenY 기준)이다. 자판이 닫혀 있으면 예전처럼 0 에서
 * 시작한다.
 *
 * ⚠️ 그 둘은 RN 이 **did\*** 이벤트로 적어 둔 값이라 iOS 에서는 애니메이션 동안 한 박자
 * 늦다 — 내려가는 중(willHide 뒤 · didHide 전)에 마운트되면 "올라와 있음" 으로 시작하는데,
 * willHide 는 이미 지나가 버렸다. 그대로면 자판이 없는데 여백이 남는다 — 이 훅이 막으려는
 * 바로 그 증상이다. 그래서 iOS 는 will\* 을 하나도 못 받은 동안만 did\* 로도 맞춘다
 * (올라오는 중에 마운트된 반대 경우도 같다). will\* 을 한 번 받으면 예전과 똑같이 will\* 만 쓴다.
 */
export function useKeyboardLift(): KeyboardLift {
  const insets = useContext(SafeAreaInsetsContext);
  // ⚠️ "올라와 있는가" 와 "얼마나 높은가" 를 **따로** 들고 있는다. 높이 하나로
  // 둘 다 판정하면(`height > 0` 을 shown 으로) 프레임 없는 show 이벤트에서
  // 닫힘으로 오판한다 — 실제로 그렇게 만들었다가 기존 테스트가 잡았다.
  // 첫 값은 마운트하는 순간의 자판에서 읽는다(위 "이미 올라와 있을 때").
  const [keyboardShown, setKeyboardShown] = useState(isKeyboardVisibleNow);
  const [keyboardHeight, setKeyboardHeight] = useState(keyboardLiftNow);

  useEffect(() => {
    // iOS 는 will* 이 키보드 애니메이션과 같은 프레임에 와서 인셋이 먼저 걷히고,
    // Android 는 will* 이 발화하지 않으므로 did* 를 쓴다.
    const ios = Platform.OS === 'ios';
    const showEvent = ios ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = ios ? 'keyboardWillHide' : 'keyboardDidHide';
    const onShow = (e: { endCoordinates?: KeyboardFrame } | undefined) => {
      setKeyboardShown(true);
      setKeyboardHeight(liftOf(e?.endCoordinates));
    };
    // 내려갈 때는 프레임을 믿지 않고 0 으로 못박는다 — 이 훅이 존재하는 이유가
    // "내려갔는데 값이 안 돌아오는 것" 이라, 여기서만은 계산을 하지 않는다.
    const onHide = () => {
      setKeyboardShown(false);
      setKeyboardHeight(0);
    };
    // 위 showEvent · hideEvent 를 한 번이라도 받았는가. iOS 의 did* 보충은 그 전까지만 쓴다.
    let caughtUp = false;
    const subscriptions = [
      Keyboard.addListener(showEvent, (e) => {
        caughtUp = true;
        onShow(e);
      }),
      Keyboard.addListener(hideEvent, () => {
        caughtUp = true;
        onHide();
      }),
    ];
    if (ios) {
      // 애니메이션 도중에 마운트돼 will* 을 놓친 경우만 did* 로 맞춘다(위 ⚠️).
      subscriptions.push(
        Keyboard.addListener('keyboardDidShow', (e) => {
          if (!caughtUp) onShow(e);
        }),
        Keyboard.addListener('keyboardDidHide', () => {
          if (!caughtUp) onHide();
        }),
      );
    }
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, []);

  const lift = keyboardShown ? keyboardHeight : 0;
  return {
    composerBottomInset: keyboardShown ? 0 : (insets?.bottom ?? 0),
    keyboardLift: lift,
  };
}

/** 자판 프레임 — show 이벤트의 `endCoordinates` 와 `Keyboard.metrics()` 가 같은 모양이다. */
interface KeyboardFrame {
  screenY?: number;
  height?: number;
}

/**
 * 자판 프레임 → 컨테이너를 밀어 올릴 높이. show 이벤트와 마운트 시점의 첫 값이 같이 쓴다.
 *
 * ⚠️ 높이(`height`)가 아니라 **자판 윗변의 화면 좌표(`screenY`)** 로 잰다.
 *
 * 높이는 "네비게이션 바를 뺀 값" 이라, 컨테이너가 네비바 뒤까지 내려가는 이
 * 화면에서는 그만큼 덜 올라간다. 그 차이를 안전영역으로 더해 보정할 수도
 * 있지만, 네비바 유무·제스처 내비·자판 종류가 기기마다 달라 산술 보정은
 * 어디선가 어긋난다.
 *
 * `screenY` 는 자판 윗변이 화면 어디인지를 그대로 알려준다. 화면 높이에서
 * 빼면 "바닥에서 자판 윗변까지" 가 나오고, 그게 컨테이너가 밀어 올려야 할
 * 정확한 양이다 — 기기가 무엇이든 자판이 실제로 있는 자리에 맞춘다.
 */
function liftOf(frame: KeyboardFrame | null | undefined): number {
  const screenY = frame?.screenY;
  const fallbackHeight = frame?.height ?? 0;
  return typeof screenY === 'number' && screenY > 0
    ? Math.max(0, Dimensions.get('screen').height - screenY)
    : fallbackHeight;
}

/**
 * 지금 자판이 올라와 있는가(마운트 시점의 첫 값). 테스트의 부분 mock 처럼 `isVisible` 이 없는
 * `Keyboard` 면 닫힘 — 예전 첫 값 그대로다.
 */
function isKeyboardVisibleNow(): boolean {
  return Keyboard.isVisible?.() === true;
}

/** 지금 자판만큼 밀어 올릴 높이(마운트 시점의 첫 값). 닫혀 있으면 0. */
function keyboardLiftNow(): number {
  return isKeyboardVisibleNow() ? liftOf(Keyboard.metrics?.()) : 0;
}
