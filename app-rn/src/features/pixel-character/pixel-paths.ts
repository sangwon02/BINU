import { PixelRatio } from 'react-native';

import type { CatLook } from './cat/cat-sprite';
import type { PixelGrid, PixelLook } from './pixel-art';

export type ColorPath = { readonly color: string; readonly d: string };

/**
 * 색마다 Path 하나로 묶는다. 칸마다 사각형을 그리면 500개 넘는 노드가 생기고 경계에 틈이 비친다.
 * 같은 줄에서 이어진 같은 색은 사각형 하나로 합친다.
 */
export function gridToPaths(grid: PixelGrid): ColorPath[] {
  const byColor = new Map<string, string>();
  grid.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const color = row[x];
      if (!color) {
        x += 1;
        continue;
      }
      let end = x + 1;
      while (end < row.length && row[end] === color) end += 1;
      byColor.set(color, `${byColor.get(color) ?? ''}M${x} ${y}h${end - x}v1h${x - end}z`);
      x = end;
    }
  });
  return Array.from(byColor, ([color, d]) => ({ color, d }));
}

/**
 * 한 칸 크기를 기기 픽셀 배수로 내린다. 배율이 2.625 같은 안드로이드에서 칸 경계가 픽셀 중간에
 * 걸리면 이웃한 색 사이로 배경이 실선처럼 비친다.
 */
export function snapCell(points: number, density: number = PixelRatio.get()): number {
  const device = Math.floor(points * density);
  return Math.max(1, device) / density;
}

/** 그림이 같으면 같은 값. 썸네일 memo 비교용이라 객체가 새로 만들어져도 다시 그리지 않는다. */
export function lookKey(look: PixelLook & { cat?: CatLook }): string {
  const base = [
    look.skin,
    look.hair,
    look.hairC,
    look.eye,
    look.iris,
    look.outfit,
    look.cloth,
    look.tile,
    look.blush ?? 1,
  ].join('|');
  const c = look.cat;
  // 사람 키는 예전과 같은 글자 — 고양이일 때만 뒤에 붙는다
  return c ? `${base}|cat:${c.fur}:${c.pattern}:${c.iris}` : base;
}
