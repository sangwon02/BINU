import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';

import { dsType } from '@/theme/design-system';

import { dsSchemeColors, dsSharedColors, useDsScheme, type DsScheme } from './ds-scheme';

/**
 * Figma `button` (2058:3036 라이트 · 2087:3385 다크).
 *
 * - medium: 높이 44 · 둥글기 8 · 좌우 10 · Body M 14. Figma 폭은 165 고정이지만 쓰는 곳마다
 *   폭이 달라서 폭은 부모가 정하게 뒀다(`style` 로 width/flex 지정).
 * - large: 높이 54 · 둥글기 0 · Body M 16. 화면 하단 CTA 용으로 가로를 꽉 채운다.
 *
 * 눌림·비활성 모양은 Figma 에 없다. 눌림은 불투명도 0.8, 비활성은 0.4 로 임시 처리했다.
 */
export type DsButtonVariant = 'black' | 'secondary' | 'primary';
export type DsButtonSize = 'medium' | 'large';

export interface DsButtonProps {
  label: string;
  onPress: () => void;
  variant?: DsButtonVariant;
  size?: DsButtonSize;
  disabled?: boolean;
  scheme?: DsScheme;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function DsButton({
  label,
  onPress,
  variant = 'black',
  size = 'medium',
  disabled = false,
  scheme,
  style,
  testID,
}: DsButtonProps) {
  const colors = dsSchemeColors[useDsScheme(scheme)];
  const bg =
    variant === 'primary'
      ? dsSharedColors.accent
      : variant === 'secondary'
        ? colors.buttonSecondaryBg
        : dsSharedColors.black;
  const fg =
    variant === 'primary'
      ? dsSharedColors.onAccent
      : variant === 'secondary'
        ? colors.buttonSecondaryText
        : dsSharedColors.onBlack;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        size === 'large' ? styles.large : styles.medium,
        { backgroundColor: bg },
        disabled ? styles.disabled : pressed && styles.pressed,
        style,
      ]}
    >
      <Text
        numberOfLines={1}
        style={[size === 'large' ? dsType.ko.bodyMedium16 : dsType.ko.bodyMedium14, { color: fg }]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  medium: { height: 44, borderRadius: 8 },
  large: { height: 54, alignSelf: 'stretch' },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.4 },
});
