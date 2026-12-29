import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';

import { palette } from '@/theme/colors';
import { dsColor, dsType } from '@/theme/design-system';

/**
 * Shared lime CTA used by the group-chat (#17) screens (create invite, join,
 * leave). `tone="danger"` renders the destructive (red) variant for actions like
 * 단톡방 나가기.
 */
interface PrimaryButtonProps {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  tone?: 'primary' | 'danger';
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export function PrimaryButton({
  label,
  onPress,
  disabled = false,
  tone = 'primary',
  testID,
  style,
}: PrimaryButtonProps) {
  const danger = tone === 'danger';
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={[
        styles.button,
        danger ? styles.danger : styles.primary,
        disabled && styles.disabled,
        style,
      ]}
    >
      <Text style={[styles.label, danger ? styles.dangerLabel : styles.primaryLabel]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    // 2026-11-02 디자인 시스템 medium 버튼: 높이 44 · 둥글기 8 · Medium 14.
    height: 44,
    borderRadius: 8,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: { backgroundColor: palette.binuLime },
  danger: {
    backgroundColor: 'rgba(254,81,81,0.12)',
    borderWidth: 1,
    borderColor: dsColor.accent.red.a500,
  },
  disabled: { opacity: 0.4 },
  label: { ...dsType.ko.bodyMedium14 },
  primaryLabel: { color: dsColor.neutral.n800 },
  dangerLabel: { color: dsColor.accent.red.a500 },
});
