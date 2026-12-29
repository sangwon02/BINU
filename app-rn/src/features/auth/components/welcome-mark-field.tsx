import { StyleSheet, View } from 'react-native';

import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';

export interface WelcomeMarkFieldProps {
  /** 화면 폭에 맞춰 환산된 마크 크기. */
  width: number;
  height: number;
}

/** Decorative brand-mark cluster behind the welcome headline — rotated, muted grey on black. */
export function WelcomeMarkField({ width, height }: WelcomeMarkFieldProps) {
  return (
    <View style={styles.wrap} pointerEvents="none">
      <View style={styles.tilted}>
        <OnboardingPixelMark width={width} height={height} color="#3B3B3B" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tilted: { transform: [{ rotate: '18deg' }, { translateY: 20 }] },
});
