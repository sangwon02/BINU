import { useMemo } from 'react';
import Svg, { Path } from 'react-native-svg';

import type { MakerCells } from '../maker-grid';

/**
 * 판(행 문자열)을 SVG 하나로 — 고르기 줄 썸네일 · 완성 화면. 가로로 이어진 칸은 사각형 하나로
 * 묶는다(칸마다 그리면 경계마다 안티에일리어싱 틈이 비친다 — `veil-masticon.ts` 와 같은 이유).
 *
 * `crop` 이면 칠한 부분만 잘라 그린다 — 판 어디에 그렸든 가운데에 꽉 차게.
 */
export function PixelArt({
  cells,
  color,
  size,
  crop = false,
  testID,
}: {
  cells: MakerCells;
  color: string;
  /** 긴 변(pt). */
  size: number;
  crop?: boolean;
  testID?: string;
}) {
  const { d, w, h } = useMemo(() => pathOf(cells, crop), [cells, crop]);
  const unit = size / Math.max(w, h);
  return (
    <Svg width={w * unit} height={h * unit} viewBox={`0 0 ${w} ${h}`} testID={testID}>
      <Path d={d} fill={color} />
    </Svg>
  );
}

function pathOf(cells: MakerCells, crop: boolean): { d: string; w: number; h: number } {
  let top = 0;
  let left = 0;
  let bottom = cells.length - 1;
  let right = (cells[0]?.length ?? 1) - 1;
  if (crop) {
    const rows = cells.map((r, y) => (r.includes('#') ? y : -1)).filter((y) => y >= 0);
    if (rows.length > 0) {
      top = rows[0] ?? 0;
      bottom = rows[rows.length - 1] ?? 0;
      left = Math.min(...cells.map((r) => (r.includes('#') ? r.indexOf('#') : Infinity)));
      right = Math.max(...cells.map((r) => r.lastIndexOf('#')));
    }
  }
  let d = '';
  for (let y = top; y <= bottom; y += 1) {
    const r = cells[y] ?? '';
    let x = left;
    while (x <= right) {
      if (r[x] !== '#') {
        x += 1;
        continue;
      }
      const start = x;
      while (x <= right && r[x] === '#') x += 1;
      d += `M${start - left},${y - top}h${x - start}v1h${start - x}z`;
    }
  }
  return { d, w: right - left + 1, h: bottom - top + 1 };
}
