import { Pressable, StyleSheet, View } from 'react-native';

import { dsSchemeColors, dsSharedColors, useDsScheme, type DsScheme } from './ds-scheme';

/**
 * Figma `radio` (2058:2798 라이트 · 2087:3374 다크) — 지름 20 · 테두리 1.5 · 선택 점 지름 10.
 * 라디오는 그룹 안에서 하나만 고르는 것이라 다시 눌러도 꺼지지 않는다 — `onSelect` 만 받는다.
 */
export interface DsRadioProps {
  selected: boolean;
  onSelect: () => void;
  scheme?: DsScheme;
  testID?: string;
  accessibilityLabel?: string;
}

export function DsRadio({ selected, onSelect, scheme, testID, accessibilityLabel }: DsRadioProps) {
  const colors = dsSchemeColors[useDsScheme(scheme)];

  return (
    <Pressable
      testID={testID}
      accessibilityRole="radio"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected }}
      onPress={onSelect}
      hitSlop={10}
      style={[styles.ring, { backgroundColor: colors.radioFill, borderColor: colors.radioBorder }]}
    >
      {selected && <View style={styles.dot} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  ring: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: dsSharedColors.accent },
});
