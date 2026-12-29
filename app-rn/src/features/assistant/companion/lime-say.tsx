import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { figmaNeutral } from '@/theme/redesign';

/**
 * 라임이 말풍선 — 밝은 회색 바탕(#F2F2F2) + 검정 글자(14.5 · Medium), 둥글기 14, 아래 작은 꼬리, 오른쪽 회색 `›`.
 * 테두리 · 그림자 · 이름표 · 강조색 · 안내 문구는 넣지 않는다(채팅 말풍선 색과 겹치지 않아 라임이 말인 것이 보인다).
 *
 * 라임이가 서 있는 x 에 맞춰 놓고(무대 밖으로 나가면 안쪽으로 민다) 꼬리가 라임이 머리를 가리킨다. 꼬리 쪽에서
 * 커지며 나온다(280ms).
 */

export const SAY_MAX_WIDTH = 264;
const EDGE = 12;
const TAIL = 7;

/** 말풍선 왼쪽 · 꼬리 x — 라임이 x 를 가리키되 무대 안에 둔다. 순수 계산(테스트). */
export function placeSay(limeX: number, stageWidth: number, width: number) {
  const max = Math.max(EDGE, stageWidth - width - EDGE);
  const left = Math.min(max, Math.max(EDGE, limeX - 26));
  const tailX = Math.min(width - 14, Math.max(14, limeX - left));
  return { left, tailX };
}

export function LimeSay({
  text,
  limeX,
  stageWidth,
  bottom,
  onPress,
  onHeight,
}: {
  text: string;
  limeX: number;
  stageWidth: number;
  /** 무대 아래에서 말풍선 꼬리 끝까지. */
  bottom: number;
  onPress: () => void;
  onHeight?: (h: number) => void;
}) {
  const t = useT();
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const scale = useSharedValue(0.6);
  const opacity = useSharedValue(0);
  useEffect(() => {
    scale.value = withTiming(1, { duration: 280, easing: Easing.out(Easing.back(1.6)) });
    opacity.value = withTiming(1, { duration: 160 });
  }, [scale, opacity]);

  const place = size ? placeSay(limeX, stageWidth, size.width) : null;
  const anim = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ scale: scale.value }],
  }));

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (!size || size.width !== width || size.height !== height) {
      setSize({ width, height });
      onHeight?.(height + TAIL);
    }
  };

  return (
    <Animated.View
      style={[
        styles.wrap,
        { bottom: bottom + TAIL, left: place?.left ?? EDGE, opacity: place ? 1 : 0 },
        // 꼬리 쪽(아래)에서 커진다.
        { transformOrigin: place ? `${place.tailX}px 100%` : 'bottom' },
        anim,
      ]}
      testID="lime-say"
    >
      <Pressable
        onPress={onPress}
        onLayout={onLayout}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={text}
        accessibilityHint={t('Opens Lime’s suggestion', '라임이 제안 보기')}
        style={styles.bubble}
        testID="lime-say-bubble"
      >
        {/* 한국어는 어절 단위로 줄을 바꾼다(iOS ‘hangul-word’ · 안드로이드는 기본 줄바꿈). */}
        <Text style={styles.text} lineBreakStrategyIOS="hangul-word">
          {text}
        </Text>
        <Text style={styles.chevron}>›</Text>
      </Pressable>
      {place ? <View style={[styles.tail, { left: place.tailX - TAIL }]} /> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', maxWidth: SAY_MAX_WIDTH },
  bubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: figmaNeutral.n100,
    borderRadius: 14,
    paddingVertical: 9,
    paddingLeft: 13,
    paddingRight: 10,
  },
  text: {
    flexShrink: 1,
    color: '#111111',
    fontSize: 14.5,
    lineHeight: 14.5 * 1.38,
    fontFamily: fontFamily.medium,
  },
  chevron: { color: '#9A9A96', fontSize: 18, lineHeight: 20, fontFamily: fontFamily.medium },
  tail: {
    position: 'absolute',
    bottom: -TAIL + 1,
    width: 0,
    height: 0,
    borderLeftWidth: TAIL,
    borderRightWidth: TAIL,
    borderTopWidth: TAIL,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderTopColor: figmaNeutral.n100,
  },
});
