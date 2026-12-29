import { memo, useMemo } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

import type { RenderFrame } from '../render-frame';
import { SPRITE_INK, type SpriteRows } from './sprites';

/** 움직이는 자리 — 왼쪽 위에 두고 transform 으로만 옮긴다(레이아웃을 다시 하지 않는다). */
const styles = StyleSheet.create({
  slot: { position: 'absolute', left: 0, top: 0 },
});

export const slotStyle = styles.slot;

export type RectList = 'boxes' | 'shots' | 'bombs';

/** 사각 자리 하나 — 장애물 · 블록 · 총알. `list` 의 `index` 번째 상자가 없으면 숨는다. */
export const BoxSlot = memo(function BoxSlot({
  index,
  frame,
  u,
  color,
  list,
}: {
  index: number;
  frame: SharedValue<RenderFrame>;
  u: number;
  color: string;
  list: RectList;
}) {
  const style = useAnimatedStyle(() => {
    const a = frame.value[list];
    const i = index * 4;
    if (i >= a.length) return { opacity: 0, width: 0, height: 0 };
    return {
      opacity: 1,
      width: a[i + 2]! * u,
      height: a[i + 3]! * u,
      transform: [{ translateX: a[i]! * u }, { translateY: a[i + 1]! * u }],
    };
  });
  return <Animated.View style={[styles.slot, { backgroundColor: color }, style]} />;
});

/** 픽셀 그림 하나. 글자 하나가 판의 `u`pt. */
export const Sprite = memo(function Sprite({
  rows,
  u,
  color,
}: {
  rows: SpriteRows;
  u: number;
  color: string;
}) {
  // 글자별로 한 경로 — 칸마다 Rect 를 그리는 것보다 훨씬 가볍다.
  const paths = useMemo(() => {
    const byInk = new Map<string, string>();
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x += 1) {
        const ink = row[x]!;
        if (ink !== '.') byInk.set(ink, `${byInk.get(ink) ?? ''}M${x},${y}h1v1h-1z`);
      }
    });
    return [...byInk];
  }, [rows]);
  const w = rows[0]?.length ?? 0;
  return (
    <Svg width={w * u} height={rows.length * u} viewBox={`0 0 ${w} ${rows.length}`}>
      {paths.map(([ink, d]) => (
        <Path key={ink} d={d} fill={ink === '#' ? color : (SPRITE_INK[ink] ?? color)} />
      ))}
    </Svg>
  );
});
