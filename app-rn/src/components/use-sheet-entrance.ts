import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';
import { BackHandler, Dimensions, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type AnimatedStyle,
} from 'react-native-reanimated';

/**
 * 바닥 시트의 **등장·퇴장** — 어둠은 제자리에서 서서히, 시트는 아래에서.
 *
 * ## 왜 화면/모달 애니메이션(`slide_from_bottom` · `animationType="slide"`)으로 안 하는가
 *
 * 둘 다 화면(모달) **전체**를 움직인다. 시트 뒤 어둠(scrim)도 같은 판의 일부라 시트와
 * 함께 검은 판이 아래에서 밀려 올라와 보였다. 어둠은 원래 자리에서 짙어져야
 * 자연스럽다. 그래서 바깥 판은 애니메이션 없이 띄우고, 두 움직임을 여기서 따로 그린다.
 *
 * 두 갈래로 쓴다:
 * - {@link useSheetEntrance} — 라우트로 띄운 시트(`new-conversation`). 닫기가 곧 `router.back`.
 * - {@link useSheetMotion} — RN `Modal` 시트(`ActionSheet`). 열고 닫기는 부모의 `visible`
 *   이 정하고, 이 훅은 움직임만 준다.
 */

/** 여는 시간. 모달 slide 와 비슷한 체감(≈250ms). */
export const SHEET_OPEN_MS = 260;
/** 닫기는 조금 빠르게 — 사용자가 이미 떠나기로 한 뒤다. */
const CLOSE_MS = 200;
/**
 * 출발점을 시트 높이보다 이만큼 더 아래에 둔다. 딱 높이만큼이면 둥근 윗모서리·안드로이드
 * 내비게이션 바 경계에서 시트 윗변 한 줄이 비쳐 보일 수 있다 — 첫 프레임에 완전히 가려져 있게.
 */
const HIDE_MARGIN = 24;

export interface SheetMotion {
  scrimStyle: AnimatedStyle<ViewStyle>;
  sheetStyle: AnimatedStyle<ViewStyle>;
  /** 시트에 달아 실제 높이를 잰다 — 잰 뒤에 그 높이(+여유)만큼 아래에서 출발한다. */
  onSheetLayout: (event: LayoutChangeEvent) => void;
  /** 거꾸로 돌린 뒤 done 을 부른다. 여러 번 불려도 한 번만 돈다. */
  animateOut: (done: () => void) => void;
}

/**
 * 움직임만. 마운트될 때마다 새로 열린다 — 그래서 `Modal` 안쪽처럼 **열릴 때마다 새로
 * 마운트되는 자리**에서 불러야 한다.
 */
export function useSheetMotion(): SheetMotion {
  const progress = useSharedValue(0);
  // 높이를 재기 전 첫 프레임에 시트가 제자리에 한 번 보이면 안 된다 — 화면 높이로
  // 시작해 확실히 화면 밖에 둔다.
  const sheetHeight = useSharedValue(Dimensions.get('window').height);
  const opened = useRef(false);
  const closing = useRef(false);

  // ⚠️ 여는 애니메이션은 **높이를 잰 뒤에** 시작한다. 예전엔 마운트 즉시 시작하고
  // 출발점(화면 높이)을 onLayout 이 도중에 시트 높이로 바꿨는데, onLayout 이 오는
  // 시점이 매번 달라서 시트가 올라오는 거리·속도가 열 때마다 달라 보였다. 잰 다음에
  // 시작하면 늘 "시트 높이 + 여유" 만큼, 같은 시간에 올라온다. 어둠도 같은 순간에
  // 짙어지기 시작한다(한 프레임 늦는 것은 눈에 안 띈다).
  const onSheetLayout = useCallback(
    (event: LayoutChangeEvent) => {
      sheetHeight.set(event.nativeEvent.layout.height + HIDE_MARGIN);
      // 시트 안 내용이 바뀌어 다시 재는 경우(모듈 안내 문구가 생기고 사라질 때)는
      // 높이만 갱신한다 — 이미 열린 시트를 다시 올리면 안 된다.
      if (opened.current) return;
      opened.current = true;
      progress.set(withTiming(1, { duration: SHEET_OPEN_MS, easing: Easing.out(Easing.cubic) }));
    },
    [sheetHeight, progress],
  );

  const animateOut = useCallback(
    (done: () => void) => {
      if (closing.current) return;
      closing.current = true;
      progress.set(
        withTiming(0, { duration: CLOSE_MS, easing: Easing.in(Easing.cubic) }, (finished) => {
          if (finished) runOnJS(done)();
        }),
      );
    },
    [progress],
  );

  const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: (1 - progress.value) * sheetHeight.value }],
  }));

  return { scrimStyle, sheetStyle, onSheetLayout, animateOut };
}

export interface SheetEntrance extends Omit<SheetMotion, 'animateOut'> {
  /** 거꾸로 돌린 뒤 onClosed 를 부른다. 여러 번 불려도 한 번만 닫는다. */
  close: () => void;
}

/**
 * 라우트로 띄운 시트용. 화면 애니메이션이 없으니 `router.back()` 을 바로 부르면 시트가
 * 뚝 사라진다 — `close()` 가 거꾸로 돌린 뒤에 `onClosed`(보통 `router.back`)를 부른다.
 * 안드로이드 백 버튼도 같은 길로 보낸다 — 단, **이 화면이 맨 위일 때만**(useFocusEffect).
 * 다음 걸음 화면이 위에 쌓여 있을 때 백을 가로채면 그 화면이 아니라 뒤에 깔린 시트가 닫힌다.
 */
export function useSheetEntrance(onClosed: () => void): SheetEntrance {
  const { animateOut, ...motion } = useSheetMotion();

  const close = useCallback(() => animateOut(onClosed), [animateOut, onClosed]);

  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        close();
        return true;
      });
      return () => sub.remove();
    }, [close]),
  );

  return { ...motion, close };
}
