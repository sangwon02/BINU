import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { dsColor, dsType } from '@/theme/design-system';
import { useSafeInsets } from '@/theme/use-safe-insets';

/**
 * 바텀 시트 아래 버튼 줄 — Figma `Bottom Sheet`(2419:6975)의 `button` 칸 + `Home Bar`.
 *
 * 안쪽 20 × 16 · 버튼 사이 12 로 버튼을 가로로 나눠 채우고, 그 아래에 홈 바 높이(아래
 * safe-area 인셋)를 더 비운다. 시트 카드는 이 줄 아래에 따로 paddingBottom 을 두지 않는다.
 * 인셋은 `useSafeInsets` 로 읽는다 — 시트는 RN `Modal` 안이라 `SafeAreaView` 가 0 을 잰다.
 */
export function DsSheetFooter({ children }: { children: ReactNode }) {
  const insets = useSafeInsets();
  return <View style={[styles.footer, { paddingBottom: 16 + insets.bottom }]}>{children}</View>;
}

export type DsSheetButtonVariant = 'secondary' | 'primary';

export interface DsSheetButtonProps {
  label: string;
  onPress: () => void;
  /** secondary = Cancel(Neutral 600 · 글자 Neutral 200), primary = 라임 · 글자 Neutral 800. */
  variant?: DsSheetButtonVariant;
  disabled?: boolean;
  testID?: string;
}

/**
 * Figma `Button`(2419:6972): 안쪽 8 × 14 · 모서리 4 · Title SB 18 가운데 한 줄.
 * 비활성 모양은 Figma 에 없어 `DsButton` 과 같은 불투명도 0.4 로 임시 처리했다.
 */
export function DsSheetButton({
  label,
  onPress,
  variant = 'secondary',
  disabled = false,
  testID,
}: DsSheetButtonProps) {
  const primary = variant === 'primary';
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        primary ? styles.buttonPrimary : styles.buttonSecondary,
        disabled ? styles.disabled : pressed ? styles.pressed : null,
      ]}
    >
      <Text
        numberOfLines={1}
        style={[styles.label, primary ? styles.labelPrimary : styles.labelSecondary]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  footer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 16,
  },
  button: {
    flex: 1,
    minWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 14,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonSecondary: { backgroundColor: dsColor.neutral.n600 },
  buttonPrimary: { backgroundColor: dsColor.primary.p300 },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.4 },
  label: { ...dsType.ko.titleStrong18, textAlign: 'center' },
  labelSecondary: { color: dsColor.neutral.n200 },
  labelPrimary: { color: dsColor.neutral.n800 },
});
