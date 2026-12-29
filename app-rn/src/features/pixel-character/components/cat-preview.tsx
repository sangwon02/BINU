import { memo, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import {
  CAT_FLOOR,
  CAT_WIDTH,
  renderCatFrame,
  type CatFrameId,
  type CatLook,
} from '../cat/cat-sprite';
import { mix, TILE } from '../pixel-art';
import { snapCell } from '../pixel-paths';
import { catPhotoGrid } from '../pixel-png';

import { PixelGridView } from './pixel-grid-view';

/** 시안 GIF 와 같은 박자 — 1틱 80ms (12.5fps). */
const TICK_MS = 80;
const SWAY: readonly (readonly [CatFrameId, number])[] = [
  ['sit_idle_A', 3],
  ['sit_idle_B', 2],
  ['sit_idle_B2', 4],
  ['sit_idle_B', 2],
  ['sit_idle_A', 2],
  ['sit_idle_C', 4],
];
/** 꼬리 흔들고 쉬고, 한 번 더 흔들고 깜빡. 약 7초에 한 바퀴. */
const IDLE: readonly (readonly [CatFrameId, number])[] = [
  ...SWAY,
  ['sit_idle_A', 20],
  ...SWAY,
  ['sit_idle_A', 8],
  ['sit_blink_half', 1],
  ['sit_blink_closed', 2],
  ['sit_blink_half', 1],
  ['sit_idle_A', 20],
];
/** 바닥 높이 — 오른쪽 아래 랜덤 조합 버튼(아래 10 + 높이 44)보다 위에 앉힌다. */
const FLOOR_PT = 60;
const INSET_BORDER = 2;

/** 고양이 아바타 (2026-11-15) — 고른 바탕 위에 앉은 고양이 + 오른쪽 위 프로필 사진 자리. */
export const CatPreview = memo(function CatPreview({
  look,
  tile,
  width,
  height,
  animate,
}: {
  look: CatLook;
  tile: number;
  width: number;
  height: number;
  /** 동작 줄이기 · 화면 밖이면 가만히 앉아 있다. */
  animate: boolean;
}) {
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (!animate) {
      setStep(0);
      return;
    }
    let i = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      i = (i + 1) % IDLE.length;
      setStep(i);
      timer = setTimeout(tick, IDLE[i][1] * TICK_MS);
    };
    timer = setTimeout(tick, IDLE[0][1] * TICK_MS);
    return () => clearTimeout(timer);
  }, [animate]);

  const frame = IDLE[step][0];
  const grid = renderCatFrame(frame, look);
  const insetGrid = useMemo(() => catPhotoGrid(look, frame), [look, frame]);

  const cell = snapCell(Math.min(width / 36, (height - FLOOR_PT) / 26));
  const floorRow = Math.floor((height - FLOOR_PT) / cell);
  const left = Math.floor((Math.ceil(width / cell) - CAT_WIDTH) / 2) * cell;
  // 사람 미리보기의 얼굴 크롭과 같은 크기 상자
  const insetCols = insetGrid[0]?.length ?? 1;
  const insetCell = snapCell(Math.min(108, Math.max(64, height * 0.26)) / insetCols);
  const insetSize = insetCols * insetCell + INSET_BORDER * 2;
  const bg = TILE[tile] ?? TILE[0];

  return (
    <View style={[styles.stage, { width, height, backgroundColor: bg }]} testID="character-preview">
      <View
        style={[styles.floor, { top: floorRow * cell, backgroundColor: mix(bg, '#000000', 0.2) }]}
      />
      {/* 발 아래 외곽선 줄(CAT_FLOOR + 1)이 바닥 첫 줄에 걸친다 — 사람 미리보기와 같다 */}
      <View style={[styles.figure, { left, top: (floorRow - CAT_FLOOR - 1) * cell }]}>
        <PixelGridView grid={grid} cell={cell} testID="character-figure" />
      </View>
      <View
        style={[styles.inset, { width: insetSize, height: insetSize, backgroundColor: bg }]}
        testID="character-head-inset"
      >
        <PixelGridView grid={insetGrid} cell={insetCell} />
      </View>
    </View>
  );
});

/** '내 아바타' 탭의 고양이 카드. 21칸 폭으로 그려 치비 카드(92 x 84)와 키를 맞춘다. */
export const CatFigure = memo(function CatFigure({
  look,
  width,
}: {
  look: CatLook;
  width: number;
}) {
  const grid = useMemo(() => catPhotoGrid(look), [look]);
  return <PixelGridView grid={grid} cell={snapCell(width / 21)} />;
});

const styles = StyleSheet.create({
  stage: { borderRadius: 14, overflow: 'hidden' },
  floor: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  figure: { position: 'absolute' },
  inset: {
    position: 'absolute',
    top: 10,
    right: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    borderWidth: INSET_BORDER,
    borderColor: 'rgba(255,255,255,0.75)',
    overflow: 'hidden',
  },
});
