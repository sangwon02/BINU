import { memo, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { compose, GRID_TOP, GRID_WIDTH, mix, TILE } from '../pixel-art';
import { snapCell } from '../pixel-paths';
import type { PixelRecipe } from '../pixel-recipe';

import { PixelGridView } from './pixel-grid-view';

const MIN_SCENE_ROWS = 53;
/** 캐릭터를 놓는 기준 줄 수. 마지막 칸 아래로 바닥이 깔린다(시안의 `sh - 51`). */
const FIGURE_OFFSET = 51;
const FLOOR_ROW = GRID_TOP + 43;
const INSET_ROWS = 24;
const INSET_BORDER = 2;
const OPEN_MS = 3_800;
const CLOSED_MS = 200;

/** 고른 바탕 위 전신 + 오른쪽 위 얼굴 크롭. */
export const CharacterPreview = memo(function CharacterPreview({
  recipe,
  width,
  height,
  animate,
}: {
  recipe: PixelRecipe;
  width: number;
  height: number;
  /** 동작 줄이기 · 화면 밖이면 깜빡이지 않는다. */
  animate: boolean;
}) {
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    if (!animate) {
      setClosed(false);
      return;
    }
    let isClosed = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      isClosed = !isClosed;
      setClosed(isClosed);
      timer = setTimeout(tick, isClosed ? CLOSED_MS : OPEN_MS);
    };
    timer = setTimeout(tick, OPEN_MS);
    return () => clearTimeout(timer);
  }, [animate]);

  const grid = useMemo(() => compose(recipe, closed), [recipe, closed]);
  const insetGrid = useMemo(() => grid.slice(0, INSET_ROWS), [grid]);

  const rows = Math.max(MIN_SCENE_ROWS, Math.ceil((30 * height) / width));
  const cell = snapCell(height / rows);
  const shownRows = Math.ceil(height / cell);
  const left = Math.floor((Math.ceil(width / cell) - GRID_WIDTH) / 2) * cell;
  const figureRow = shownRows - FIGURE_OFFSET;
  const insetCell = snapCell(Math.min(108, Math.max(64, height * 0.26)) / GRID_WIDTH);
  const insetSize = GRID_WIDTH * insetCell + INSET_BORDER * 2;
  const tile = TILE[recipe.tile];

  return (
    <View
      style={[styles.stage, { width, height, backgroundColor: tile }]}
      testID="character-preview"
    >
      <View
        style={[
          styles.floor,
          {
            top: (figureRow + FLOOR_ROW) * cell,
            backgroundColor: mix(tile, '#000000', 0.2),
          },
        ]}
      />
      <View style={[styles.figure, { left, top: figureRow * cell }]}>
        <PixelGridView grid={grid} cell={cell} testID="character-figure" />
      </View>
      <View
        style={[styles.inset, { width: insetSize, height: insetSize, backgroundColor: tile }]}
        testID="character-head-inset"
      >
        <PixelGridView grid={insetGrid} cell={insetCell} />
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  stage: { borderRadius: 14, overflow: 'hidden' },
  floor: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  figure: { position: 'absolute' },
  inset: {
    position: 'absolute',
    top: 10,
    right: 10,
    borderRadius: 10,
    borderWidth: INSET_BORDER,
    borderColor: 'rgba(255,255,255,0.75)',
    overflow: 'hidden',
  },
});
