/**
 * 왼쪽 가장자리 스와이프 → 뒤로가기 (iOS 식 제스처).
 *
 * ## 왜 직접 만들었나
 *
 * expo-router 의 native-stack 은 `gestureEnabled` 가 iOS 전용이라 안드로이드에서는
 * 뒤로 스와이프가 아예 없다. 네비게이터를 JS stack 으로 바꾸면 전체 화면 전환 성능이
 * 같이 딸려 오므로, 이 화면들에만 붙는 얇은 제스처로 해결한다.
 *
 * ## 설계 메모
 *
 * - **가장자리에서만**: 활성 영역을 왼쪽 24dp 로 제한한다. 화면 전체에서 받으면
 *   말풍선 스와이프 답장(`SwipeToReply`)과 충돌한다.
 * - **따라오는 피드백**: 손가락을 따라 화면이 밀린다. 임계값을 못 넘기고 떼면 제자리로
 *   스프링 — 사용자가 "취소됐다" 를 눈으로 확인할 수 있어야 한다.
 * - **되돌아오지 않음**: 임계값을 넘기면 그대로 화면 밖으로 밀지 않고 즉시 `onBack`.
 *   전환 애니메이션은 네비게이터가 이어서 그린다.
 * - `enabled=false` 로 끌 수 있다 — 모달이 떠 있을 때처럼 뒤로가기가 애매한 상황.
 */

import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

/** 왼쪽 가장자리 활성 폭. 너무 넓으면 버블 스와이프를 잡아먹는다. */
const EDGE_WIDTH = 24;
/** 이 거리를 넘겨 떼면 뒤로. */
const TRIGGER_DISTANCE = 80;
/** 화면이 따라오는 최대 거리 — 넘겨도 더는 안 밀려 "걸리는" 느낌을 준다. */
const MAX_TRANSLATE = 120;
/** 세로 스크롤과 구분하기 위한 가로 활성화 임계값. */
const ACTIVE_OFFSET_X = 10;

export interface EdgeSwipeBackProps {
  children: ReactNode;
  onBack: () => void;
  enabled?: boolean;
}

export function EdgeSwipeBack({ children, onBack, enabled = true }: EdgeSwipeBackProps) {
  const translateX = useSharedValue(0);

  const pan = Gesture.Pan()
    .enabled(enabled)
    // 양수 하나만 주면 **오른쪽으로 밀 때만** 활성화된다(뒤로가기 방향).
    .activeOffsetX(ACTIVE_OFFSET_X)
    .failOffsetY([-16, 16])
    .onUpdate((event) => {
      translateX.value = Math.min(MAX_TRANSLATE, Math.max(0, event.translationX));
    })
    .onEnd((event) => {
      if (event.translationX > TRIGGER_DISTANCE) {
        translateX.value = withSpring(0, { damping: 30, stiffness: 300 });
        runOnJS(onBack)();
        return;
      }
      translateX.value = withSpring(0, { damping: 22, stiffness: 260 });
    });

  const style = useAnimatedStyle(() => ({ transform: [{ translateX: translateX.value }] }));

  return (
    <Animated.View style={[styles.fill, style]}>
      {children}
      {/* 제스처 수신 영역은 자식 위에 얇게 얹는다. `box-none` 이라 여기에 없는
          픽셀은 그대로 아래로 통과한다(헤더 뒤로가기 버튼 등이 막히지 않는다). */}
      <GestureDetector gesture={pan}>
        <View style={styles.edge} collapsable={false} testID="edge-swipe-back" />
      </GestureDetector>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  edge: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: EDGE_WIDTH,
  },
});
