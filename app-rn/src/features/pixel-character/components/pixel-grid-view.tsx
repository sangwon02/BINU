import { memo, useMemo } from 'react';
import Svg, { Path } from 'react-native-svg';

import type { PixelGrid } from '../pixel-art';
import { gridToPaths } from '../pixel-paths';

/** 조합된 그리드를 SVG 로. `cell` 은 `snapCell` 로 맞춘 한 칸 크기(pt). */
export const PixelGridView = memo(function PixelGridView({
  grid,
  cell,
  testID,
}: {
  grid: PixelGrid;
  cell: number;
  testID?: string;
}) {
  const paths = useMemo(() => gridToPaths(grid), [grid]);
  const rows = grid.length;
  // 사람은 24칸, 고양이 사진 자리는 20칸 — 넘어온 격자 폭 그대로
  const cols = grid[0]?.length ?? 0;
  return (
    <Svg testID={testID} width={cols * cell} height={rows * cell} viewBox={`0 0 ${cols} ${rows}`}>
      {paths.map((p) => (
        <Path key={p.color} d={p.d} fill={p.color} />
      ))}
    </Svg>
  );
});
