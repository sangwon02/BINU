import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { dsSchemeColors, dsSharedColors, useDsScheme, type DsScheme } from './ds-scheme';

/**
 * Figma `icon_button` (2058:2633) — 36×36 터치 영역 가운데 24 아이콘, 오른쪽 위(28, 2)에
 * 지름 6 "New" 점. 배경은 없다.
 *
 * 아이콘은 Figma 에서 슬롯이라 고정하지 않고 `renderIcon` 으로 받는다. 모드에 맞는 아이콘
 * 색(라이트 Neutral 700 · 다크 Neutral 0)을 넘겨주니 `UiIcon` 에 그대로 꽂으면 된다:
 *   <DsIconButton renderIcon={(c) => <UiIcon name="search" color={c} />} … />
 */
export interface DsIconButtonProps {
  renderIcon: (color: string) => ReactNode;
  onPress: () => void;
  /** 아이콘만 있는 버튼이라 스크린리더용 이름이 꼭 필요하다. */
  accessibilityLabel: string;
  alert?: boolean;
  scheme?: DsScheme;
  testID?: string;
}

export function DsIconButton({
  renderIcon,
  onPress,
  accessibilityLabel,
  alert = false,
  scheme,
  testID,
}: DsIconButtonProps) {
  const colors = dsSchemeColors[useDsScheme(scheme)];

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={({ pressed }) => [styles.box, pressed && styles.pressed]}
    >
      {renderIcon(colors.icon)}
      {alert && <View testID={testID ? `${testID}-alert` : undefined} style={styles.dot} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },
  dot: {
    position: 'absolute',
    left: 28,
    top: 2,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: dsSharedColors.alertDot,
  },
});
