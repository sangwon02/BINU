import { memo, useMemo, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

import { UiIcon } from '@/components/icons/ui-icons';
import type { MasticonId } from '@/features/chats/veil-masticon';
import { MasticonFigure } from '@/features/friend-qr/components/masticon-figure';
import { useT } from '@/features/i18n/language-store';

import type { ArcadeKind, TowerLevel } from '../arcade-engines';
import { BUG, FIELD, RUN, scoreDigits, type GameKind } from '../engines';
import type { RenderFrame } from '../render-frame';
import { ArcadeHud, ArcadeScene, StationPad } from './arcade-scene';
import { BoxSlot, slotStyle } from './game-slots';
import { PixelText } from './pixel-text';

/** 디자인 실측 — 장애물 · 버그 · 별의 회색, 버튼 바탕. */
const GRAY = '#3D3D3D';
const STAR = '#2A2A2A';
const BUTTON = '#2A2A2A';

/** 회색 버그(7×4 칸) — Bug 디자인의 작은 인베이더. */
const BUG_ROWS = ['.#####.', '##.#.##', '#######', '#.#.#.#'] as const;

/**
 * 미리 깔아 두는 자리 수 — 한 화면에 동시에 있는 장애물 · 버그 · 총알보다 넉넉하게. 자리는 처음에
 * 한 번만 만들고 그 뒤로는 UI 스레드가 위치만 바꾼다(아래 머리말). 남는 자리는 숨긴다.
 */
const BOX_SLOTS = 24;
const SHOT_SLOTS = 12;
const BOX_SLOT_IDS = Array.from({ length: BOX_SLOTS }, (_, i) => i);
const SHOT_SLOT_IDS = Array.from({ length: SHOT_SLOTS }, (_, i) => i);

/**
 * 게임 화면 — 세로 전체 화면 판(`FIELD` 칸)을 폭에 맞춰 늘려 그린다. 모양(검정 · 흐린 별 · 회색
 * 장애물 · 픽셀 점수 · 왼쪽 위 ✕)은 디자인 GIF 3종 그대로다.
 *
 * ## 매끄럽게 (2026-11-03)
 *
 * 처음엔 걸음마다 React 로 판 전체를 다시 그렸다 — 초당 25번만 움직여 툭툭 끊겼고, 다시 그리기 자체도
 * 무거웠다(아이폰 실기기에서 렉). 이제 움직이는 것(플레이어 · 장애물 · 버그 · 총알)은 미리 깔아 둔
 * 자리를 `frame`(Reanimated 공유 값) 으로 **UI 스레드에서** 옮긴다 — React 는 점수 · 시작 · 끝이
 * 바뀔 때만 다시 그린다. `frame` 은 걸음 사이를 메운 자리다(`render-frame`).
 *
 * 그리기만 한다 — 누르기 · 끌기는 부모가 `onPressIn` · `onMove` 로 받는다.
 */
export const GameCanvas = memo(function GameCanvas({
  kind,
  frame,
  score,
  liveScore,
  hi = 0,
  lives = 0,
  scene = null,
  width,
  color,
  masticon,
  ready,
  readyNote,
  overlay,
  onPressIn,
  onMove,
  onRelease,
  onClose,
  onPad,
  onJump,
}: {
  kind: GameKind;
  /** 지금 그릴 자리 — 부모가 화면마다 바꾼다. */
  frame: SharedValue<RenderFrame>;
  score: number;
  /** 하는 중의 점수(오락실 3종) — UI 스레드가 숫자만 바꾼다. 없으면 `score` 를 그린다. */
  liveScore?: SharedValue<number>;
  /** 이 방의 최고 점수 — 오락실 3종만. */
  hi?: number;
  /** 남은 목숨 — 오락실 3종만. */
  lives?: number;
  /** Tower 의 층 · 사다리 — 층이 바뀔 때만 바뀐다. */
  scene?: TowerLevel | null;
  /** 판 폭(pt) — 높이는 판 비율로 정해진다. */
  width: number;
  /** 플레이어 마스티콘 색 — 점수 · 총알 · "TAP TO PLAY". */
  color: string;
  masticon: MasticonId;
  /** 시작 전 — "TAP TO PLAY". */
  ready: boolean;
  /** 시작 전 "TAP TO PLAY" 아래에 겹칠 안내(도전 문구 · 조작법). */
  readyNote?: ReactNode;
  /** 끝난 뒤 판 위에 겹칠 결과 · 버튼. */
  overlay?: ReactNode;
  onPressIn: (x: number) => void;
  onMove: (x: number) => void;
  onRelease: () => void;
  onClose: () => void;
  /** 방향 버튼(Tower) — 축마다 -1 · 0 · 1. */
  onPad?: (axis: 'dx' | 'dy', value: number) => void;
  onJump?: () => void;
}) {
  const t = useT();
  const u = width / FIELD.w;
  const height = FIELD.h * u;
  const digits = scoreDigits(kind);
  const scoreText = String(Math.min(score, 10 ** digits - 1)).padStart(digits, '0');
  const toX = (e: GestureResponderEvent) => e.nativeEvent.locationX / u;
  const arcade: ArcadeKind | null =
    kind === 'rush' || kind === 'swarm' || kind === 'tower' ? kind : null;

  return (
    <View
      style={[styles.card, { width, height }]}
      testID="game-canvas"
      // 판 자신이 손길을 받는다 — 자식(장애물 · 그림) 위를 눌러도 판 좌표가 온다.
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderGrant={(e) => onPressIn(toX(e))}
      onResponderMove={(e) => onMove(toX(e))}
      onResponderRelease={onRelease}
      onResponderTerminate={onRelease}
    >
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {arcade ? (
          <ArcadeScene kind={arcade} frame={frame} u={u} scene={scene} />
        ) : (
          <>
            <Stars u={u} />
            {kind === 'run' ? (
              <View style={[styles.line, { top: RUN.ground * u, height: u, left: 0, right: 0 }]} />
            ) : null}
            {kind === 'bug' ? <DottedLine u={u} y={BUG.line} /> : null}
            {BOX_SLOT_IDS.map((i) =>
              kind === 'bug' ? (
                <BugSlot key={i} index={i} frame={frame} u={u} />
              ) : (
                <BoxSlot key={i} index={i} frame={frame} u={u} color={GRAY} list="boxes" />
              ),
            )}
            {kind === 'bug'
              ? SHOT_SLOT_IDS.map((i) => (
                  <BoxSlot key={`s${i}`} index={i} frame={frame} u={u} color={color} list="shots" />
                ))
              : null}
            <Player frame={frame} u={u} masticon={masticon} />
            <View style={{ position: 'absolute', top: 10 * u, right: 10 * u }}>
              <PixelText text={scoreText} cell={1.4 * u} color={color} />
            </View>
          </>
        )}
        {arcade ? (
          <ArcadeHud kind={arcade} score={score} live={liveScore} hi={hi} lives={lives} u={u} />
        ) : null}
        {ready ? (
          <View style={[styles.readyBox, { top: height * 0.32 }]}>
            <PixelText text="TAP TO PLAY" cell={1.5 * u} color={color} />
            {readyNote}
          </View>
        ) : null}
      </View>
      {kind === 'tower' && onPad && onJump ? (
        <StationPad u={u} onPad={onPad} onJump={onJump} />
      ) : null}
      {overlay ? <View style={styles.overlay}>{overlay}</View> : null}

      <Pressable
        onPress={onClose}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={t('Close game', '게임 닫기')}
        testID="game-close"
        style={[
          styles.close,
          { left: 8 * u, top: 8 * u, width: 12 * u, height: 12 * u, borderRadius: 2 * u },
        ]}
      >
        <UiIcon name="x" size={6 * u} color="#8A8A8A" />
      </Pressable>
    </View>
  );
});

/** 플레이어 — 마스티콘 그림은 자리의 절반 크기로 가운데에 그려진다(16칸 몸을 32칸 자리에). */
const Player = memo(function Player({
  frame,
  u,
  masticon,
}: {
  frame: SharedValue<RenderFrame>;
  u: number;
  masticon: MasticonId;
}) {
  const size = 16;
  const style = useAnimatedStyle(() => ({
    transform: [
      { translateX: (frame.value.px - size / 2) * u },
      { translateY: (frame.value.py - size / 2) * u },
    ],
  }));
  return (
    <Animated.View style={[slotStyle, style]}>
      <MasticonFigure id={masticon} size={size * 2 * u} />
    </Animated.View>
  );
});

/** 버그 자리 하나 — 모양이 늘 같아 위치만 옮긴다. */
const BugSlot = memo(function BugSlot({
  index,
  frame,
  u,
}: {
  index: number;
  frame: SharedValue<RenderFrame>;
  u: number;
}) {
  const style = useAnimatedStyle(() => {
    const a = frame.value.boxes;
    const i = index * 4;
    if (i >= a.length) return { opacity: 0 };
    return {
      opacity: 1,
      transform: [{ translateX: a[i]! * u }, { translateY: a[i + 1]! * u }],
    };
  });
  return (
    <Animated.View style={[slotStyle, style]}>
      <GrayBug u={u} />
    </Animated.View>
  );
});

const GrayBug = memo(function GrayBug({ u }: { u: number }) {
  const d = useMemo(() => {
    let out = '';
    BUG_ROWS.forEach((row, y) => {
      for (let x = 0; x < row.length; x += 1) if (row[x] === '#') out += `M${x},${y}h1v1h-1z`;
    });
    return out;
  }, []);
  return (
    <Svg
      width={BUG.size.w * u}
      height={BUG.size.h * u}
      viewBox={`0 0 ${BUG_ROWS[0].length} ${BUG_ROWS.length}`}
    >
      <Path d={d} fill={GRAY} />
    </Svg>
  );
});

/** 점선 — Bug 의 방어선. */
function DottedLine({ u, y }: { u: number; y: number }) {
  const d = useMemo(() => {
    let out = '';
    for (let x = 2; x < FIELD.w; x += 4) out += `M${x},0h1v1h-1z`;
    return out;
  }, []);
  return (
    <View style={{ position: 'absolute', left: 0, top: y * u }}>
      <Svg width={FIELD.w * u} height={u} viewBox={`0 0 ${FIELD.w} 1`}>
        <Path d={d} fill={GRAY} />
      </Svg>
    </View>
  );
}

/** 흐린 별 — 늘 같은 자리(판과 무관한 고정 무늬). */
const Stars = memo(function Stars({ u }: { u: number }) {
  const d = useMemo(() => {
    let r = 0x2468ace1;
    let out = '';
    for (let i = 0; i < 80; i += 1) {
      r ^= r << 13;
      r >>>= 0;
      r ^= r >>> 17;
      r ^= r << 5;
      r >>>= 0;
      const x = r % FIELD.w;
      const y = (r >>> 8) % FIELD.h;
      out += `M${x},${y}h1v1h-1z`;
    }
    return out;
  }, []);
  return (
    <Svg
      width={FIELD.w * u}
      height={FIELD.h * u}
      viewBox={`0 0 ${FIELD.w} ${FIELD.h}`}
      style={StyleSheet.absoluteFill}
    >
      <Path d={d} fill={STAR} />
    </Svg>
  );
});

const styles = StyleSheet.create({
  card: { backgroundColor: '#000000', overflow: 'hidden' },
  readyBox: { position: 'absolute', left: 0, right: 0, alignItems: 'center', gap: 16 },
  // 결과는 판 아래쪽 — 마지막 장면(어디서 졌는지)이 위에 그대로 보이게.
  overlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingVertical: 28,
    paddingHorizontal: 20,
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(0,0,0,0.78)',
  },
  line: { position: 'absolute', backgroundColor: GRAY },
  close: {
    position: 'absolute',
    backgroundColor: BUTTON,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
