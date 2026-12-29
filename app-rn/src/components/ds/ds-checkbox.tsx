import { Pressable, StyleSheet } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { dsSchemeColors, dsSharedColors, useDsScheme, type DsScheme } from './ds-scheme';

/**
 * Figma `checkbox` (2058:2789 라이트 · 2087:3365 다크).
 * medium 24 · 둥글기 4 / small 16 · 둥글기 3. 체크 표시는 크기와 상관없이 16×16 이고,
 * 꺼짐 상태에도 체크 표시가 흐린 색으로 남는다(Figma 그대로).
 */
export interface DsCheckboxProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  size?: 'medium' | 'small';
  scheme?: DsScheme;
  testID?: string;
  accessibilityLabel?: string;
}

/** Figma `ic_check` 경로 원본. */
const CHECK_PATH =
  'M12.7929 4.29289C13.1834 3.90237 13.8164 3.90237 14.207 4.29289C14.5975 4.68342 14.5975 5.31643 14.207 5.70696L7.91887 11.995C7.41124 12.5024 6.58861 12.5024 6.08098 11.995L2.29289 8.20696C1.90237 7.81643 1.90237 7.18342 2.29289 6.79289C2.68342 6.40237 3.31643 6.40237 3.70696 6.79289L6.99992 10.0859L12.7929 4.29289Z';

export function DsCheckbox({
  value,
  onValueChange,
  size = 'medium',
  scheme,
  testID,
  accessibilityLabel,
}: DsCheckboxProps) {
  const colors = dsSchemeColors[useDsScheme(scheme)];

  return (
    <Pressable
      testID={testID}
      accessibilityRole="checkbox"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value }}
      onPress={() => onValueChange(!value)}
      hitSlop={10}
      style={[
        styles.box,
        size === 'small' ? styles.small : styles.medium,
        { backgroundColor: value ? dsSharedColors.accent : colors.controlOffBg },
      ]}
    >
      <Svg width={16} height={16} viewBox="0 0 16 16">
        <Path d={CHECK_PATH} fill={value ? colors.checkOnMark : colors.checkOffMark} />
      </Svg>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  medium: { width: 24, height: 24, borderRadius: 4 },
  small: { width: 16, height: 16, borderRadius: 3 },
});
