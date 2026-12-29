import { Gesture } from 'react-native-gesture-handler';
import {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type AnimatedStyle,
} from 'react-native-reanimated';
import type { ViewStyle } from 'react-native';
import type { PanGesture } from 'react-native-gesture-handler';

/**
 * 바닥 시트 · **그랩바를 아래로 끌어 닫기**.
 *
 * ## 왜 훅으로 빼는가
 *
 * 같은 스무 줄이 시트마다 복붙되면 임계값·스프링 값이 조용히 갈린다. 그러면 같은
 * 앱인데 시트마다 "끌리는 느낌"이 달라진다 — `action-sheet.tsx` 첫 주석이 그랩바
 * 폭·제목 크기에 대해 말하는 문제와 같은 종류다. 감각에 관한 상수는 특히 눈에 안
 * 띄게 갈라진다(숫자가 조금 다른 것을 아무도 리뷰에서 못 잡는다).
 *
 * 값은 `attach-sheet` 가 먼저 쓰던 것을 그대로 가져왔다 — 이미 기기에서 감이 맞다고
 * 확인된 값이라 새로 고르지 않았다.
 *
 * ## 쓰는 법
 *
 * ```tsx
 * const { pan, sheetStyle } = useSheetDragDismiss(onClose);
 * // ...
 * <Animated.View style={sheetStyle}>
 *   <GestureDetector gesture={pan}>
 *     <View collapsable={false}>{그랩바}</View>
 *   </GestureDetector>
 * </Animated.View>
 * ```
 *
 * ⚠️ `GestureDetector` 의 자식에 `collapsable={false}` 가 필요하다. 안드로이드가
 * 자식 없는 View 를 렌더 트리에서 지워 버려 제스처가 붙을 대상이 사라진다.
 *
 * ⚠️ RN `Modal` 안에서 쓰려면 모달 안쪽을 `GestureHandlerRootView` 로 한 번 더
 * 감싸야 한다 — 모달은 별도 뷰 계층이라 앱 루트의 root view 가 닿지 않는다.
 * (모달이 아닌 오버레이라면 앱 루트 것이 그대로 닿으므로 필요 없다.)
 */

/** 드래그가 스크롤로 오인되지 않게 하는 최소 이동. */
const DRAG_ACTIVATE = 10;
/** 이 거리를 넘겨 손을 떼면 닫는다. 스펙: "핸들을 아래로 드래그하면 닫힘". */
const DRAG_DISMISS = 80;
/** 덜 끌고 놓았을 때 제자리로 돌아가는 스프링. */
const SPRING = { damping: 22, stiffness: 260 } as const;

export interface SheetDragDismiss {
  /** `GestureDetector` 에 넘길 제스처. 그랩바(손가락 영역)에만 붙인다. */
  pan: PanGesture;
  /** 시트를 감싸는 `Animated.View` 의 style. */
  sheetStyle: AnimatedStyle<ViewStyle>;
}

export function useSheetDragDismiss(onClose: () => void): SheetDragDismiss {
  const dragY = useSharedValue(0);

  // 제스처는 렌더에서 만든다 — `useMemo` 로 감싸면 React Compiler 가 shared value 를
  // 훅 인자로 본다(`attach-sheet` · `swipe-to-reply` 와 같은 규율).
  const pan = Gesture.Pan()
    .activeOffsetY(DRAG_ACTIVATE)
    .onUpdate((event) => {
      // 위로 끄는 것은 무시한다 — 시트가 화면 위로 떠오르면 아래가 비어 보인다.
      dragY.value = Math.max(0, event.translationY);
    })
    .onEnd((event) => {
      if (event.translationY > DRAG_DISMISS) {
        // 끌려 내려간 자리 그대로 둔 채 닫는다 — 퇴장(`useSheetMotion`)이 거기서 이어서
        // 내려간다. 예전엔 모달 slide 에 맡기면서 0 으로 되돌렸는데, 그러면 시트가 한 번
        // 제자리로 튀어 올랐다가 내려갔다. 이 훅을 쓰는 시트는 열릴 때마다 몸통이 새로
        // 마운트되므로(`BottomSheetModal` · `ActionSheet` · 모듈 시트) 다음 열림은 0 에서
        // 시작한다.
        runOnJS(onClose)();
        return;
      }
      dragY.value = withSpring(0, SPRING);
    });

  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: dragY.value }] }));

  return { pan, sheetStyle };
}
