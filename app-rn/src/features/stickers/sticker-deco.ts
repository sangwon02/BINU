/**
 * 이모티콘 장식 — 하트 · ? · ! · zz · 땀 · 눈물 · 음표(2026-11-30).
 *
 * 마스티콘 캐릭터 이모티콘과 내 아바타 이모티콘이 함께 쓴다. 캐릭터 그림과 따로 그려서 몸이 기울거나
 * 튀어도 장식은 제자리에서 떠오르고 흐른다. 좌표는 이모티콘 상자의 **백분율**(0~100)이라 어떤 크기로
 * 그려도 같은 자리다. 픽셀 그림이라 칸 크기(`s`)만큼 또렷하게 떨어진다.
 */

export type DecoGlyph = 'heart' | 'question' | 'bang' | 'z' | 'sweat' | 'tear' | 'note';

export interface Deco {
  g: DecoGlyph;
  /** 왼쪽 위(상자 백분율). */
  x: number;
  y: number;
  /** 칸 한 변(상자 백분율). 기본 3. */
  s?: number;
}

// prettier-ignore
const GLYPHS: Record<DecoGlyph, readonly string[]> = {
  heart: [
    '.##.##.',
    '#######',
    '#######',
    '.#####.',
    '..###..',
    '...#...',
  ],
  question: [
    '.###.',
    '##.##',
    '...##',
    '..##.',
    '..##.',
    '.....',
    '..##.',
  ],
  bang: [
    '##',
    '##',
    '##',
    '##',
    '..',
    '##',
  ],
  z: [
    '#####',
    '...#.',
    '..#..',
    '.#...',
    '#####',
  ],
  sweat: [
    '..#..',
    '.###.',
    '#####',
    '#####',
    '.###.',
  ],
  tear: [
    '.#.',
    '###',
    '###',
    '.#.',
  ],
  note: [
    '...##',
    '...#.',
    '...#.',
    '.###.',
    '####.',
    '.##..',
  ],
};

/** 장식 색 — 검은 화면 위에서 어느 캐릭터 색과도 섞이지 않게 캐릭터 색이 아닌 색을 쓴다. */
export const DECO_COLOR: Record<DecoGlyph, string> = {
  heart: '#FF5C8A',
  question: '#FFFFFF',
  bang: '#FFFFFF',
  z: '#FFFFFF',
  sweat: '#8FD3FF',
  tear: '#8FD3FF',
  note: '#FFFFFF',
};

/** 장식 하나의 SVG 경로(상자 백분율 좌표). 가로로 이어진 칸은 한 사각형으로 묶는다. */
export function decoPath(deco: Deco): string {
  const s = deco.s ?? 3;
  let d = '';
  GLYPHS[deco.g].forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (row[x] !== '#') {
        x += 1;
        continue;
      }
      const start = x;
      while (x < row.length && row[x] === '#') x += 1;
      d += `M${deco.x + start * s} ${deco.y + y * s}h${(x - start) * s}v${s}h${-(x - start) * s}z`;
    }
  });
  return d;
}

/** 같은 색 장식을 경로 하나로 — 색마다 `Path` 하나만 그린다. */
export function decoPathsByColor(decos: readonly Deco[]): { color: string; d: string }[] {
  const byColor = new Map<string, string>();
  for (const deco of decos) {
    const color = DECO_COLOR[deco.g];
    byColor.set(color, (byColor.get(color) ?? '') + decoPath(deco));
  }
  return [...byColor].map(([color, d]) => ({ color, d }));
}
