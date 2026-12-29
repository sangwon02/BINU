/**
 * 카톡식 스와이프 답장 — 말풍선을 옆으로 밀면 답장 대상으로 잡힌다.
 *
 * ## 설계 메모
 *
 * - **방향**: 내 것 · 상대 것 **모두 왼쪽으로** 민다. 화살표는 밀려서 비는 **오른쪽**에서
 *   드러난다(2026-09-29 사용자 결정 · 목업 그림). 예전엔 내 것=왼쪽 · 상대 것=오른쪽
 *   ("화면 안쪽")이라 말풍선마다 방향이 달랐다.
 * - **활성화 조건**: `activeOffsetX` 로 가로 이동이 확실할 때만 제스처를 잡는다.
 *   이게 없으면 세로 스크롤 중에 손가락이 살짝 기울어도 답장이 튄다.
 * - **되돌림**: 손을 떼면 항상 제자리로 스프링. 임계값을 넘겼을 때만 `onReply`.
 * - **피드백**: 임계값을 넘으면 뒤의 화살표가 진해진다. 햅틱은 `expo-haptics`
 *   의존성이 없어 넣지 않았다 — 이 단계에서 네이티브 모듈을 새로 추가하는 건
 *   빌드 리스크 대비 이득이 적다. 필요하면 나중에 붙이면 된다.
 *
 * reanimated worklet 에서 JS 콜백을 부를 때는 `runOnJS` 가 필요하다.
 */

import { useMasticonColor } from '@/features/chats/my-bubble-color';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

import { LucideIcon } from '@/components/icons/lucide-icon';

/** 이 거리를 넘겨야 답장으로 인정. 너무 짧으면 오작동, 너무 길면 뻑뻑하다. */
const TRIGGER_DISTANCE = 56;
/** 말풍선이 따라오는 최대 거리 — 넘겨도 더는 안 밀려 "걸리는" 느낌을 준다. */
const MAX_TRANSLATE = 72;
/** 세로 스크롤과 구분하기 위한 가로 활성화 임계값. */
const ACTIVE_OFFSET_X = 12;

export interface SwipeToReplyProps {
  children: ReactNode;
  /** 임계값을 넘겨 손을 뗐을 때 호출. */
  onReply: () => void;
  /** 답장 불가 메시지(예: 실패/전송중)면 제스처 자체를 끈다. */
  enabled?: boolean;
}

export function SwipeToReply({ children, onReply, enabled = true }: SwipeToReplyProps) {
  const translateX = useSharedValue(0);
  const accent = useMasticonColor();
  const passedThreshold = useSharedValue(false);

  // 언제나 왼쪽(-)으로.
  const direction = -1;

  const pan = Gesture.Pan()
    .enabled(enabled)
    .activeOffsetX([-ACTIVE_OFFSET_X, ACTIVE_OFFSET_X])
    // 세로 이동이 앞서면 목록 스크롤에 양보한다.
    .failOffsetY([-12, 12])
    .onUpdate((event) => {
      const raw = event.translationX * direction;
      // 미는 방향으로만 따라오고, 반대로는 안 움직인다.
      const clamped = Math.max(0, Math.min(raw, MAX_TRANSLATE));
      translateX.value = clamped * direction;
      passedThreshold.value = clamped >= TRIGGER_DISTANCE;
    })
    .onEnd(() => {
      if (passedThreshold.value) runOnJS(onReply)();
      passedThreshold.value = false;
      translateX.value = withSpring(0, { damping: 18, stiffness: 220 });
    });

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  // 밀릴 때 뒤에서 드러나는 화살표. 이동량에 비례해 서서히 나타난다.
  const hintStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.abs(translateX.value) / TRIGGER_DISTANCE),
  }));

  return (
    <View>
      <Animated.View style={[styles.hint, hintStyle]} pointerEvents="none">
        {/* 라임 되돌림 화살표(lucide undo-2 · 2026-09-29 목업). 예전엔 글자 ↩ 에 옛 라임
            (#C6E96B)이라 OS 폰트마다 모양이 달랐고 라임도 두 종류가 됐다. */}
        <LucideIcon name="undo2" size={22} color={accent} />
      </Animated.View>
      <GestureDetector gesture={pan}>
        <Animated.View style={animatedStyle}>{children}</Animated.View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  hint: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    justifyContent: 'center',
    // 왼쪽으로 밀리므로 화살표는 비는 오른쪽 끝에서 드러난다.
    right: 16,
  },
});
