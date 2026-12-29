import { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { mix, TILE, type PixelGrid } from '../pixel-art';
import { cropGrid, originalHeadCrop } from '../coshow-originals';
import { gridToPaths, snapCell } from '../pixel-paths';
import { sprite, type ChibiLook, type Pose } from '../motion/scene-frame';

/** 엔진이 그리는 치비 한 장(외곽선 포함)의 크기: 22칸 x 4px + 외곽선 2px x 2. */
const SPRITE_W = 92;
const SPRITE_H = 84;

/** 채팅 모션 캐릭터 한 장을 SVG 로 — CO-SHOW 캐릭터 고르기 · 미리보기에서 쓴다. */
const SMILE: Pose = { mouth: 'smile' };

export const ChibiFigure = memo(function ChibiFigure({
  look,
  width,
  pose = SMILE,
}: {
  look: ChibiLook;
  width: number;
  /** 부르는 쪽에서 상수로 넘긴다 (바뀔 때마다 다시 그린다). */
  pose?: Pose;
}) {
  const paths = useMemo(
    () =>
      sprite(look, pose).map(({ color, rects }) => ({
        color,
        d: rects.map(([x, y, w, h]) => `M${x} ${y}h${w}v${h}h${-w}Z`).join(''),
      })),
    [look, pose],
  );
  const height = (width * SPRITE_H) / SPRITE_W;
  return (
    <Svg width={width} height={height} viewBox={`0 0 ${SPRITE_W} ${SPRITE_H}`}>
      {paths.map(({ color, d }, i) => (
        <Path key={i} fill={color} d={d} />
      ))}
    </Svg>
  );
});

/** 고른 바탕 위에 치비 전신 — 내 아바타 화면 위쪽 미리보기 자리. */
export function ChibiStage({
  look,
  tile,
  width,
  height,
}: {
  look: ChibiLook;
  tile: number;
  width: number;
  height: number;
}) {
  const bg = TILE[tile] ?? TILE[0];
  const figure = Math.min(width * 0.6, (height * 0.86 * SPRITE_W) / SPRITE_H);
  return (
    <View
      style={[styles.stage, { width, height, backgroundColor: bg }]}
      testID="character-chibi-preview"
    >
      <View
        style={[styles.floor, { height: height * 0.12, backgroundColor: mix(bg, '#000000', 0.2) }]}
      />
      <View style={[styles.figure, { bottom: height * 0.12 - (figure * 6) / SPRITE_W }]}>
        <ChibiFigure look={look} width={figure} />
      </View>
    </View>
  );
}

/**
 * CO-SHOW 원래 그림(앱용 캐릭터로 바꾸기 전) — 그림 자체 바탕색 위에 칸을 그대로 칠한다.
 * 안드로이드는 작은 PNG 를 늘리면 번져서 SVG 칸으로 그린다.
 */
export function OriginalStage({
  grid,
  width,
  height,
}: {
  grid: PixelGrid;
  width: number;
  height: number;
}) {
  const size = grid.length;
  const paths = useMemo(() => gridToPaths(grid), [grid]);
  // 오른쪽 위: 프로필 사진에 들어갈 얼굴 자리 (내가 꾸민 캐릭터 미리보기와 같은 자리 · 크기)
  const head = useMemo(() => cropGrid(grid, originalHeadCrop(grid)), [grid]);
  const headPaths = useMemo(() => gridToPaths(head), [head]);
  const bg = grid[0]?.[0] ?? '#17171a';
  const cell = snapCell(Math.min(width, height) / size);
  // 발판: 그림 맨 아래 줄들의 바닥색 띠. 그림을 바닥에 붙이고 띠를 화면 폭 전체로 이어 그린다
  // (내가 꾸민 캐릭터 미리보기처럼 발판이 맨 아래에 깔리게 — 가운데 두면 발판이 떠 보였다)
  const mid = Math.floor(size / 2);
  const floorColor = grid[size - 1]?.[mid] ?? null;
  let floorRows = 0;
  while (floorRows < size / 4 && floorColor && grid[size - 1 - floorRows]?.[0] === floorColor)
    floorRows += 1;
  const insetCell = snapCell(Math.min(108, Math.max(64, height * 0.26)) / head.length);
  const insetSize = head.length * insetCell + INSET_BORDER * 2;
  return (
    <View
      style={[styles.stage, styles.bottom, { width, height, backgroundColor: bg }]}
      testID="character-original-preview"
    >
      {floorRows > 0 && floorColor ? (
        <View
          testID="character-original-floor"
          style={[styles.floor, { height: floorRows * cell, backgroundColor: floorColor }]}
        />
      ) : null}
      <Svg width={size * cell} height={size * cell} viewBox={`0 0 ${size} ${size}`}>
        {paths.map((p) => (
          <Path key={p.color} d={p.d} fill={p.color} />
        ))}
      </Svg>
      <View
        style={[styles.inset, { width: insetSize, height: insetSize, backgroundColor: bg }]}
        testID="character-original-head-inset"
      >
        <Svg
          width={head.length * insetCell}
          height={head.length * insetCell}
          viewBox={`0 0 ${head.length} ${head.length}`}
        >
          {headPaths.map((p) => (
            <Path key={p.color} d={p.d} fill={p.color} />
          ))}
        </Svg>
      </View>
    </View>
  );
}

const INSET_BORDER = 2;

const styles = StyleSheet.create({
  bottom: { justifyContent: 'flex-end' },
  inset: {
    position: 'absolute',
    top: 10,
    right: 10,
    borderRadius: 10,
    borderWidth: INSET_BORDER,
    borderColor: 'rgba(255,255,255,0.75)',
    overflow: 'hidden',
  },
  stage: { borderRadius: 14, overflow: 'hidden', alignItems: 'center' },
  floor: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  figure: { position: 'absolute' },
});
