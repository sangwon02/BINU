import { Pressable, StyleSheet, Text } from 'react-native';

import { redesignColors, redesignLayout } from '@/theme/redesign';
import { dsColor, dsType } from '@/theme/design-system';

export interface AuthPrimaryButtonProps {
  text: string;
  enabled: boolean;
  onPress: () => void;
  testID?: string;
  /** 라운드 오버라이드 — 기본값(0, 디자인 시스템 large 버튼)과 다른 라운드가 필요할 때만. */
  borderRadius?: number;
}

/**
 * 화면 하단 주 CTA. 웰컴 화면의 "Get Started with BINU"(56dp / 라운드 4 / 라임 +
 * #111111 글자)와 **같은 버튼**이 되도록 리디자인 토큰으로 맞췄다. 예전에는 라임이
 * 레거시 `palette.binuLime`(#D6FE51)이고 글자색이 #453D3D 라, 웰컴에서 로그인으로
 * 넘어가는 순간 같은 자리의 같은 버튼이 미묘하게 다른 색으로 바뀌었다.
 *
 * 비활성은 회색(#787878) 배경 + 검정 글자, 테두리 없음.
 *
 * 2026-11-02 디자인 시스템 large 버튼(Figma 2087:3392~3396)으로 맞췄다: 높이 54 · 각진
 * 모서리 · Pretendard Medium 16. 비활성 모양은 Figma 에 없어 위 회색을 그대로 둔다.
 */
export function AuthPrimaryButton({
  text,
  enabled,
  onPress,
  testID,
  borderRadius,
}: AuthPrimaryButtonProps) {
  return (
    <Pressable
      testID={testID}
      disabled={!enabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ disabled: !enabled }}
      style={[
        styles.button,
        enabled ? styles.buttonEnabled : styles.buttonDisabled,
        borderRadius !== undefined ? { borderRadius } : null,
      ]}
    >
      <Text style={[styles.label, enabled ? styles.labelEnabled : styles.labelDisabled]}>
        {text}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    height: redesignLayout.ctaHeight,
    borderRadius: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonEnabled: { backgroundColor: redesignColors.ctaBackground },
  buttonDisabled: { backgroundColor: dsColor.neutral.n400 },
  label: { ...dsType.ko.bodyMedium16 },
  labelEnabled: { color: redesignColors.ctaText },
  labelDisabled: { color: '#000000' },
});
