import { useEffect } from 'react';
import {
  Pressable,
  StyleSheet,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { dsColor } from '@/theme/design-system';

/**
 * 각진 토글 — Figma BINU-2026 `toggle`(2954:19768, 채팅 설정용). 라임 트랙 + 흰 사각 썸.
 *
 * 디자인 시스템 Components 장의 알약 토글(`DsToggle`)과는 다른 컴포넌트다. 채팅 설정
 * 시트는 이 각진 쪽을 쓴다(2026-11-02 사용자 지정).
 *
 * RN `Switch` 를 쓰지 않는 이유: 네이티브 스위치는 iOS(둥근 알약)와 안드로이드
 * (머티리얼 트랙)가 서로 다르게 생겼고 각진 모양을 어느 쪽도 못 낸다. 직접
 * 그리면 두 플랫폼이 같은 모양이 된다.
 *
 * `accessibilityRole="switch"` + `onValueChange` 는 `Switch` 와 같은 계약이라, 스크린리더와
 * 기존 테스트(`getAllByRole('switch')` · `fireEvent(…, 'valueChange', v)`)가 그대로 통한다.
 */
export interface LimeToggleProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  testID?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  hitSlop?: PressableProps['hitSlop'];
  style?: StyleProp<ViewStyle>;
}

/** Figma 값: 트랙 54×24 · 둥글기 4 / 썸 28×20 · 둥글기 4 · 위 2 · 왼쪽 2(꺼짐) ↔ 24(켜짐). */
const TRACK_WIDTH = 54;
const TRACK_HEIGHT = 24;
const THUMB_WIDTH = 28;
const INSET = 2;
const THUMB_TRAVEL = TRACK_WIDTH - THUMB_WIDTH - INSET * 2;

export function LimeToggle({
  value,
  onValueChange,
  testID,
  accessibilityLabel,
  disabled,
  hitSlop = 10,
  style,
}: LimeToggleProps) {
  const offset = useSharedValue(value ? THUMB_TRAVEL : 0);

  useEffect(() => {
    offset.value = withTiming(value ? THUMB_TRAVEL : 0, { duration: 150 });
  }, [value, offset]);

  const thumbStyle = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }));

  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={
        disabled === undefined ? { checked: value } : { checked: value, disabled }
      }
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      hitSlop={hitSlop}
      style={[styles.track, value ? styles.trackOn : styles.trackOff, style]}
    >
      <Animated.View style={[styles.thumb, thumbStyle]} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: {
    width: TRACK_WIDTH,
    height: TRACK_HEIGHT,
    borderRadius: 4,
    padding: INSET,
    justifyContent: 'center',
    overflow: 'hidden',
  },
  trackOn: { backgroundColor: dsColor.primary.p300 },
  trackOff: { backgroundColor: dsColor.neutral.n600 },
  thumb: {
    width: THUMB_WIDTH,
    height: TRACK_HEIGHT - INSET * 2,
    borderRadius: 4,
    backgroundColor: dsColor.neutral.n0,
    // Figma drop shadow: y 4 · blur 4 · 검정 10%
    boxShadow: '0 4px 4px rgba(0,0,0,0.1)',
  },
});
