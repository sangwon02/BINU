import { StyleSheet, View } from 'react-native';

import { onboardingTokens } from '../onboarding-tokens';
import { OnboardingPixelMark } from './onboarding-pixel-mark';

/** 마크 원본 비율(375:395) — 폭만 받아 높이를 맞춘다. */
const MARK_ASPECT = 395 / 375;

export interface OnboardingHeroMarkProps {
  /** 화면 폭에 맞춰 환산된 마크 폭. */
  width: number;
}

/** Brand mark, bottom-right anchored so it sits flush against the card and screen edge. */
export function OnboardingHeroMark({ width }: OnboardingHeroMarkProps) {
  return (
    <View style={styles.bottomRight} pointerEvents="none">
      <OnboardingPixelMark
        width={width}
        height={width * MARK_ASPECT}
        color={onboardingTokens.markFill}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  bottomRight: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
  },
});
