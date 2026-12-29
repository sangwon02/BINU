import { useEffect } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { create } from 'zustand';

import { redesignColors } from '@/theme/redesign';

/**
 * 근거 말풍선 테두리 — 라임이가 “!” 할 때 · 카드를 펼쳤을 때 그 제안의 근거 메시지에 라임색 테두리를 두른다.
 * 메시지 행에 새 줄을 끼우지 않는다. 무대가 `setGlow` 로 켜고, 말풍선은 `LimeGlowFrame` 을 겹쳐 그린다(그 말풍선만
 * 다시 그려진다).
 */

interface GlowState {
  messageId: string | null;
  setGlow(messageId: string | null): void;
}

export const useLimeGlowStore = create<GlowState>((set) => ({
  messageId: null,
  setGlow: (messageId) => set({ messageId }),
}));

export function useLimeGlow(messageId: string): boolean {
  return useLimeGlowStore((s) => s.messageId === messageId);
}

/** 말풍선 위에 겹치는 테두리(누르기는 막지 않는다). `radius` 는 말풍선 둥글기. */
export function LimeGlowFrame({ messageId, radius }: { messageId: string; radius: number }) {
  const on = useLimeGlow(messageId);
  const opacity = useSharedValue(0);
  useEffect(() => {
    opacity.value = withTiming(on ? 1 : 0, { duration: on ? 220 : 260 });
  }, [on, opacity]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View
      pointerEvents="none"
      testID={on ? `lime-glow-${messageId}` : undefined}
      style={[styles.frame, { borderRadius: radius + 2 }, style]}
    />
  );
}

const styles = StyleSheet.create({
  frame: {
    position: 'absolute',
    left: -2,
    top: -2,
    right: -2,
    bottom: -2,
    borderWidth: 2,
    borderColor: redesignColors.lime,
    shadowColor: redesignColors.lime,
    shadowOpacity: 0.35,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 0 },
  },
});
