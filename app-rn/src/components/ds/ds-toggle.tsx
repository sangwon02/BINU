import { useEffect } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { dsSchemeColors, dsSharedColors, useDsScheme, type DsScheme } from './ds-scheme';

/**
 * Figma `toggle` (2058:2784 라이트 · 2087:3360 다크) — 40×24 알약 트랙 + 지름 18 흰 썸.
 * 썸 중심이 꺼짐 x=11 · 켜짐 x=28 이라 왼쪽 여백 2, 오른쪽 여백 3 으로 좌우가 다르다(Figma 그대로).
 *
 * `LimeToggle`(각진 2026-08 목업 토글)과는 모양이 달라서 대체하지 않고 따로 뒀다.
 * 계약(`accessibilityRole="switch"` + `onValueChange`)은 같다.
 */
export interface DsToggleProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  scheme?: DsScheme;
  testID?: string;
  accessibilityLabel?: string;
}

const KNOB = 18;
const OFF_X = 2;
const ON_X = 19;

export function DsToggle({
  value,
  onValueChange,
  scheme,
  testID,
  accessibilityLabel,
}: DsToggleProps) {
  const colors = dsSchemeColors[useDsScheme(scheme)];
  const x = useSharedValue(value ? ON_X : OFF_X);

  useEffect(() => {
    x.value = withTiming(value ? ON_X : OFF_X, { duration: 150 });
  }, [value, x]);

  const knobStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));

  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value }}
      onPress={() => onValueChange(!value)}
      hitSlop={10}
      style={[
        styles.track,
        { backgroundColor: value ? dsSharedColors.accent : colors.controlOffBg },
      ]}
    >
      <Animated.View style={[styles.knob, knobStyle]} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: { width: 40, height: 24, borderRadius: 12, justifyContent: 'center' },
  knob: {
    width: KNOB,
    height: KNOB,
    borderRadius: KNOB / 2,
    backgroundColor: dsSharedColors.toggleKnob,
    // Figma drop shadow: y 4 · blur 25 · 검정 5%
    boxShadow: '0 4px 25px rgba(0,0,0,0.05)',
  },
});
