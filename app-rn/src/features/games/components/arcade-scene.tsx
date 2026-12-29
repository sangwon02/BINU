import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type NativeTouchEvent,
} from 'react-native';
import Animated, {
  useAnimatedProps,
  useAnimatedStyle,
  type SharedValue,
} from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

import { useT } from '@/features/i18n/language-store';

import { RUSH, type ArcadeKind, type TowerLevel } from '../arcade-engines';
import { FIELD, scoreDigits } from '../engines';
import { ARCADE_PAINTS } from '../arcade-paint';
import type { RenderFrame } from '../render-frame';
import { slotStyle, Sprite } from './game-slots';
import { PixelText, pixelTextPath, pixelTextWidth } from './pixel-text';
import { ARCADE_COLOR, SPRITE, type SpriteRows } from './sprites';

/** 게임마다의 그림 · 색. 층 수는 `render-frame` 의 foes · foes1 · foes2 와 같다. */
const ART: Record<ArcadeKind, { player: SpriteRows; playerColor: string }> = {
  rush: {
    player: SPRITE.cannon,
    playerColor: ARCADE_COLOR.green,
  },
  swarm: {
    player: SPRITE.jet,
    playerColor: ARCADE_COLOR.white,
  },
  tower: {
    player: SPRITE.astronaut,
    playerColor: ARCADE_COLOR.white,
  },
};

const AnimatedPath = Animated.createAnimatedComponent(Path);

const HUD_TOP = 4;
/** 아래쪽 목숨 줄. */
const LIVES_Y = 208;

/** 오락실 3종의 판 — 움직이는 것은 `frame` 으로 UI 스레드에서 옮긴다(`game-canvas` 머리말). */
export const ArcadeScene = memo(function ArcadeScene({
  kind,
  frame,
  u,
  scene,
}: {
  kind: ArcadeKind;
  frame: SharedValue<RenderFrame>;
  u: number;
  scene: TowerLevel | null;
}) {
  const art = ART[kind];
  return (
    <>
      <StarField frame={frame} u={u} scroll={kind !== 'tower'} />
      {kind === 'rush' ? (
        <View
          style={[styles.line, { top: (RUSH.line + 10) * u, height: u * 0.6 }]}
          pointerEvents="none"
        />
      ) : null}
      {scene ? <StationScene scene={scene} u={u} /> : null}
      <PaintLayers kind={kind} frame={frame} u={u} />
      <ArcadePlayer frame={frame} u={u} rows={art.player} color={art.playerColor} />
    </>
  );
});

/** 움직이는 것 전부 — 색마다 경로 하나(`arcade-paint` 머리말). */
const PaintLayers = memo(function PaintLayers({
  kind,
  frame,
  u,
}: {
  kind: ArcadeKind;
  frame: SharedValue<RenderFrame>;
  u: number;
}) {
  return (
    <Svg
      width={FIELD.w * u}
      height={FIELD.h * u}
      viewBox={`0 0 ${FIELD.w} ${FIELD.h}`}
      style={StyleSheet.absoluteFill}
    >
      {ARCADE_PAINTS[kind].map((p, i) => (
        <PaintLayer key={i} index={i} color={p.color} frame={frame} />
      ))}
    </Svg>
  );
});

function PaintLayer({
  index,
  color,
  frame,
}: {
  index: number;
  color: string;
  frame: SharedValue<RenderFrame>;
}) {
  const props = useAnimatedProps(() => ({ d: frame.value.paths[index] ?? '' }));
  return <AnimatedPath animatedProps={props} fill={color} />;
}

const ArcadePlayer = memo(function ArcadePlayer({
  frame,
  u,
  rows,
  color,
}: {
  frame: SharedValue<RenderFrame>;
  u: number;
  rows: SpriteRows;
  color: string;
}) {
  const style = useAnimatedStyle(() => ({
    opacity: frame.value.dim ? 0.25 : 1,
    transform: [{ translateX: frame.value.px * u }, { translateY: frame.value.py * u }],
  }));
  return (
    <Animated.View style={[slotStyle, style]}>
      <Sprite rows={rows} u={u} color={color} />
    </Animated.View>
  );
});

/**
 * 하는 중의 점수 숫자 — `live`(공유 값)를 UI 스레드에서 읽어 경로만 바꾼다. 점수가 오를 때마다 React 로
 * 다시 그리면 그 커밋 동안 Reanimated 가 한 장 밀려 맞히는 순간마다 잔떨림이 났다(2026-11-13). 맞히는
 * 순간에는 React 가 끼지 않고, 점수가 1초쯤 그대로면 Reanimated 가 그 값을 React 에 한 번 맞춰 둔다.
 * `floor` 는 HI-SCORE 용(방 최고 점수보다 아래로 내려가지 않는다). 그림은 `PixelText` 와 같다.
 */
function ScoreDigits({
  live,
  floor = 0,
  digits,
  cell,
}: {
  live: SharedValue<number>;
  floor?: number;
  digits: number;
  cell: number;
}) {
  const props = useAnimatedProps(() => {
    const v = Math.min(Math.max(floor, live.value), 10 ** digits - 1);
    return { d: pixelTextPath(String(v).padStart(digits, '0')) };
  });
  const cols = digits * 4 - 1;
  return (
    <Svg width={cols * cell} height={5 * cell} viewBox={`0 0 ${cols} 5`}>
      <AnimatedPath animatedProps={props} fill={ARCADE_COLOR.white} />
    </Svg>
  );
}

/** 위 `SCORE` / `HI-SCORE` · 아래 남은 목숨. `live` 가 있으면 숫자는 그 값을 따른다(하는 중). */
export function ArcadeHud({
  kind,
  score,
  live,
  hi,
  lives,
  u,
}: {
  kind: ArcadeKind;
  score: number;
  live?: SharedValue<number>;
  hi: number;
  lives: number;
  u: number;
}) {
  const cell = u * 0.7;
  const digits = scoreDigits(kind);
  const pad = (v: number) => String(Math.min(v, 10 ** digits - 1)).padStart(digits, '0');
  // 앱을 떠났다 오면 Reanimated 가 그 사이 묵은 UI 갱신을 버려 숫자가 옛 값으로 보일 수 있다(주로
  // 안드로이드) — 돌아올 때 숫자를 다시 붙여 지금 점수에서 새로 읽는다.
  const [resumed, setResumed] = useState(0);
  useEffect(() => {
    if (!live) return undefined;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') setResumed((n) => n + 1);
    });
    return () => sub.remove();
  }, [live]);
  const right = (text: string) => FIELD.w * u - pixelTextWidth(text, cell) - 4 * u;
  const art = ART[kind];
  return (
    <>
      <View style={[styles.abs, { left: 24 * u, top: HUD_TOP * u, gap: 2 * u }]}>
        <PixelText text="SCORE" cell={cell} color={ARCADE_COLOR.red} />
        {live ? (
          <ScoreDigits key={resumed} live={live} digits={digits} cell={cell} />
        ) : (
          <PixelText text={pad(score)} cell={cell} color={ARCADE_COLOR.white} />
        )}
      </View>
      <View style={[styles.abs, { left: right('HI-SCORE'), top: HUD_TOP * u, gap: 2 * u }]}>
        <PixelText text="HI-SCORE" cell={cell} color={ARCADE_COLOR.red} />
        {live ? (
          <ScoreDigits key={resumed} live={live} floor={hi} digits={digits} cell={cell} />
        ) : (
          <PixelText text={pad(Math.max(hi, score))} cell={cell} color={ARCADE_COLOR.white} />
        )}
      </View>
      <View style={[styles.lives, { left: 3 * u, top: LIVES_Y * u, gap: 3 * u }]}>
        {Array.from({ length: Math.max(0, lives) }, (_, i) => (
          <View key={i} testID="game-life">
            <Sprite rows={art.player} u={u * 0.5} color={art.playerColor} />
          </View>
        ))}
      </View>
    </>
  );
}

/** 별 배경 — 슈터는 아래로 흐른다. 같은 그림 두 장을 이어 붙여 끊기지 않게 한다. */
const StarField = memo(function StarField({
  frame,
  u,
  scroll,
}: {
  frame: SharedValue<RenderFrame>;
  u: number;
  scroll: boolean;
}) {
  const height = FIELD.h * u;
  const style = useAnimatedStyle(() => ({
    transform: [{ translateY: scroll ? (frame.value.scroll * u * 0.5) % height : 0 }],
  }));
  const d = useMemo(() => {
    let r = 0x1badf00d;
    const out: string[] = [];
    for (let i = 0; i < 70; i += 1) {
      r ^= r << 13;
      r >>>= 0;
      r ^= r >>> 17;
      r ^= r << 5;
      r >>>= 0;
      out.push(`M${r % FIELD.w},${(r >>> 8) % FIELD.h}h1v1h-1z`);
    }
    return out.join('');
  }, []);
  const sheet = (
    <Svg width={FIELD.w * u} height={height} viewBox={`0 0 ${FIELD.w} ${FIELD.h}`}>
      <Path d={d} fill="#5A5F78" />
    </Svg>
  );
  return (
    <Animated.View style={[slotStyle, style]}>
      <View style={{ position: 'absolute', top: -height }}>{sheet}</View>
      {sheet}
    </Animated.View>
  );
});

/** Station 의 금속 층 · 사다리 — 층이 바뀔 때만 다시 그린다. */
const StationScene = memo(function StationScene({ scene, u }: { scene: TowerLevel; u: number }) {
  const { floors, rivets, ladders } = useMemo(() => {
    let f = '';
    let r = '';
    for (const b of scene.floors) {
      f += `M${b.x},${b.y}h${b.w}v${b.h}h${-b.w}z`;
      for (let x = 2; x < b.w; x += 6) r += `M${x},${b.y + 1}h1v1h-1z`;
    }
    let l = '';
    for (const b of scene.ladders) {
      l += `M${b.x},${b.y}h1v${b.h}h-1z M${b.x + b.w - 1},${b.y}h1v${b.h}h-1z`;
      for (let y = b.y + 3; y < b.y + b.h; y += 5) l += `M${b.x},${y}h${b.w}v1h${-b.w}z`;
    }
    return { floors: f, rivets: r, ladders: l };
  }, [scene]);
  return (
    <Svg
      width={FIELD.w * u}
      height={FIELD.h * u}
      viewBox={`0 0 ${FIELD.w} ${FIELD.h}`}
      style={StyleSheet.absoluteFill}
    >
      <Path d={ladders} fill={ARCADE_COLOR.cyan} />
      <Path d={floors} fill={ARCADE_COLOR.steel} />
      <Path d={rivets} fill={ARCADE_COLOR.rivet} />
    </Svg>
  );
});

/** Station 조작 버튼 자리 — 맨 아래 층 밑. */
const PAD = { y: 184, h: 22, w: 22, step: 23, left: 3 } as const;

const PAD_BUTTONS = ['left', 'right', 'up', 'down', 'jump'] as const;
type PadButton = (typeof PAD_BUTTONS)[number];

/** 패드 안 가로 자리(패드 왼쪽 끝 기준 · 게임 칸) → 그 자리의 버튼. 버튼 사이 틈은 null. */
function padButtonAt(x: number): PadButton | null {
  if (x < 0) return null;
  const index = Math.floor(x / PAD.step);
  if (x - index * PAD.step > PAD.w) return null;
  return PAD_BUTTONS[index] ?? null;
}

/**
 * 조작 버튼. 방향을 누른 채 점프해야 해서 패드 전체를 View 하나로 두고 **눌린 손가락 전부**의 자리로
 * 버튼을 가린다. 버튼마다 `onTouchStart` 를 달면 안드로이드에서 두 번째 손가락도 첫 손가락의 버튼으로
 * 가서 점프가 안 되고, 떼면 이동까지 멈춘다. `Pressable` 은 responder 가 하나만 잡혀 쓸 수 없다.
 */
export function StationPad({
  u,
  onPad,
  onJump,
}: {
  u: number;
  onPad: (axis: 'dx' | 'dy', value: number) => void;
  onJump: () => void;
}) {
  const t = useT();
  const held = useRef<ReadonlySet<PadButton>>(new Set());
  // 패드에서 시작한 손가락만 본다 — iOS 의 `touches` 에는 게임 판을 누른 손가락도 들어 있고, 그 손가락을
  // 떼는 이벤트는 패드로 오지 않아 이동이 멈추지 않는다.
  const fingers = useRef(new Set<string>());
  const sync = (touches: readonly NativeTouchEvent[]) => {
    const next = new Set<PadButton>();
    for (const touch of touches) {
      if (!fingers.current.has(touch.identifier)) continue;
      const button = padButtonAt(touch.locationX / u);
      if (button !== null) next.add(button);
    }
    const before = held.current;
    held.current = next;
    const axis = (set: ReadonlySet<PadButton>, minus: PadButton, plus: PadButton) =>
      set.has(minus) ? -1 : set.has(plus) ? 1 : 0;
    const dx = axis(next, 'left', 'right');
    const dy = axis(next, 'up', 'down');
    if (dx !== axis(before, 'left', 'right')) onPad('dx', dx);
    if (dy !== axis(before, 'up', 'down')) onPad('dy', dy);
    if (next.has('jump') && !before.has('jump')) onJump();
  };
  const onStart = (e: GestureResponderEvent) => {
    for (const touch of e.nativeEvent.changedTouches) fingers.current.add(touch.identifier);
    sync(e.nativeEvent.touches);
  };
  const onMove = (e: GestureResponderEvent) => sync(e.nativeEvent.touches);
  const onRelease = (e: GestureResponderEvent) => {
    for (const touch of e.nativeEvent.changedTouches) fingers.current.delete(touch.identifier);
    sync(e.nativeEvent.touches);
  };
  const labels: Record<PadButton, string> = {
    left: '◀',
    right: '▶',
    up: '▲',
    down: '▼',
    jump: t('JUMP', '점프'),
  };
  return (
    <View
      testID="game-pad"
      onTouchStart={onStart}
      onTouchMove={onMove}
      onTouchEnd={onRelease}
      onTouchCancel={onRelease}
      style={[
        styles.pad,
        {
          left: PAD.left * u,
          top: PAD.y * u,
          width: (PAD.step * (PAD_BUTTONS.length - 1) + PAD.w) * u,
          height: PAD.h * u,
        },
      ]}
    >
      {PAD_BUTTONS.map((id, i) => (
        <View
          key={id}
          testID={`game-pad-${id}`}
          accessibilityRole="button"
          accessibilityLabel={id}
          pointerEvents="none"
          style={[
            styles.padButton,
            {
              left: i * PAD.step * u,
              top: 0,
              width: PAD.w * u,
              height: PAD.h * u,
              borderRadius: 2 * u,
            },
          ]}
        >
          <Text style={styles.padLabel}>{labels[id]}</Text>
        </View>
      ))}
    </View>
  );
}

/** 게임 고르기 목록의 그림 — 그 게임의 얼굴. 옛 게임은 그리지 않는다. */
export function GameIcon({ kind }: { kind: string }) {
  if (kind === 'rush')
    return <Sprite rows={SPRITE.alienEye[0]} u={3.2} color={ARCADE_COLOR.green} />;
  if (kind === 'swarm') return <Sprite rows={SPRITE.jet} u={3} color={ARCADE_COLOR.white} />;
  if (kind === 'tower') return <Sprite rows={SPRITE.astronaut} u={3} color={ARCADE_COLOR.white} />;
  return null;
}

const styles = StyleSheet.create({
  abs: { position: 'absolute' },
  lives: { position: 'absolute', flexDirection: 'row' },
  line: { position: 'absolute', left: 0, right: 0, backgroundColor: ARCADE_COLOR.green },
  pad: { position: 'absolute' },
  padButton: {
    position: 'absolute',
    backgroundColor: '#2D2D2D',
    alignItems: 'center',
    justifyContent: 'center',
  },
  padLabel: { color: '#E0E0E0', fontSize: 16, fontWeight: '700' },
});
