/**
 * 연결 시트 픽셀 마크의 애니메이션 프레임 (`PixelMarkProgress`).
 *
 * 브랜드 마크(`OnboardingPixelMark`)를 10행 격자로 나눠
 *  - 연결 중: 대각선으로 지나가는 빛 띠
 *  - 보안 확인 중: 아래부터 채워지는 라임
 * 을 프레임마다 하나의 SVG path 로 미리 만들어 둔다. 화면은 몇 십 ms 마다 path 하나를
 * 바꿔 끼우기만 한다 — 칸마다 애니메이션 뷰를 두면 백 개 넘는 뷰가 매 프레임 움직인다.
 *
 * 실루엣은 원본 path 를 clipPath 로 써서 자른다. 그래서 여기 칸들은 마크를 **덮기만**
 * 하면 되고, 아래 사각형 근사(모서리 반경 4 무시)는 "이 칸이 마크에 걸치는가" 를 고르는
 * 데만 쓴다. 마지막 채움 프레임은 아예 전체 사각형이라 다 채운 모습이 원본과 같다.
 */

/** 원본 path 가 실제로 차지하는 범위 (viewBox 373×394 보다 조금 넘친다). */
const MARK_W = 375;
const MARK_H = 395;

const ROWS = 10;
const CELL = MARK_H / ROWS;
const COLS = Math.ceil(MARK_W / CELL);

/** 한 프레임 간격. 픽셀 마크라 매끄러운 60fps 보다 끊어지는 걸음이 어울린다. */
export const PIXEL_MARK_STEP_MS = 80;

/** 마크 바깥까지 넉넉히 덮는 사각형 — clipPath 가 정확한 실루엣으로 자른다. */
export const PIXEL_MARK_FULL = 'M-8 -8H384V404H-8Z';

// 원본 path 의 외곽선(모서리 반경 무시) · 구멍 둘 · 왼쪽 떨어진 칸.
const OUTER: readonly (readonly [number, number])[] = [
  [192.5, 0],
  [287.5, 0],
  [287.5, 42.5],
  [375, 42.5],
  [375, 147.5],
  [282.5, 147.5],
  [282.5, 240],
  [375, 240],
  [375, 345],
  [287.5, 345],
  [287.5, 395],
  [192.5, 395],
  [192.5, 342.5],
  [107.5, 342.5],
  [107.5, 42.5],
  [192.5, 42.5],
];
type Rect = readonly [number, number, number, number];
const HOLES: readonly Rect[] = [
  [192.5, 65, 270, 145],
  [192.5, 240, 270, 330],
];
const SIDE_SQUARE: Rect = [0, 145, 65, 240];

function inRect(x: number, y: number, r: Rect): boolean {
  return x > r[0] && x < r[2] && y > r[1] && y < r[3];
}

function inOuter(x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = OUTER.length - 1; i < OUTER.length; j = i++) {
    const [xi, yi] = OUTER[i];
    const [xj, yj] = OUTER[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 마크 안의 점인가 (사각형 근사). */
export function insidePixelMark(x: number, y: number): boolean {
  if (inRect(x, y, SIDE_SQUARE)) return true;
  if (HOLES.some((h) => inRect(x, y, h))) return false;
  return inOuter(x, y);
}

// 외곽선 · 구멍 · 떨어진 칸의 모든 변이 지나는 좌표. 이 격자로 자른 조각은 통째로 마크
// 안이거나 밖이라, 가운데 점 하나로 판정해도 정확하다. 점을 몇 개 찍어 보는 방식은 폭
// 2.5 짜리 띠(y 145~147.5)를 놓친다.
const XS = [0, 65, 107.5, 192.5, 270, 282.5, 287.5, 375];
const YS = [0, 42.5, 65, 145, 147.5, 240, 330, 342.5, 345, 395];
const MARK_RECTS: readonly Rect[] = XS.slice(0, -1).flatMap((x0, i) =>
  YS.slice(0, -1).flatMap((y0, j): Rect[] => {
    const x1 = XS[i + 1];
    const y1 = YS[j + 1];
    return insidePixelMark((x0 + x1) / 2, (y0 + y1) / 2) ? [[x0, y0, x1, y1]] : [];
  }),
);

function overlapsMark(x: number, y: number, size: number): boolean {
  return MARK_RECTS.some((r) => r[0] < x + size && r[2] > x && r[1] < y + size && r[3] > y);
}

export interface PixelCell {
  row: number;
  col: number;
  x: number;
  y: number;
  /** 채움 순서 (0 = 가장 먼저). */
  rank: number;
  /** 빛 띠가 지나가는 축 위의 위치 (왼쪽 위 0 → 오른쪽 아래 1). */
  diag: number;
}

function buildCells(): PixelCell[] {
  const picked: Omit<PixelCell, 'rank'>[] = [];
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const x = col * CELL;
      const y = row * CELL;
      if (overlapsMark(x, y, CELL)) {
        picked.push({
          row,
          col,
          x,
          y,
          diag: ((col + 0.5) / COLS) * 0.65 + ((row + 0.5) / ROWS) * 0.35,
        });
      }
    }
  }
  // 아래 줄부터 쌓되 줄마다 조금씩 섞는다 — 고정 시드라 매번 같은 모양으로 차오른다.
  let seed = 7;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const keyed = picked.map((c) => ({ c, key: ROWS - 1 - c.row + rand() * 2.6 }));
  keyed.sort((a, b) => a.key - b.key);
  return keyed.map(({ c }, rank) => ({ ...c, rank }));
}

const CELLS: readonly PixelCell[] = buildCells();

/** 테스트용 — 마크에 걸친 칸 전부. */
export function pixelMarkCells(): readonly PixelCell[] {
  return CELLS;
}

function pathOf(cells: readonly PixelCell[]): string {
  return cells.map((c) => `M${c.x} ${c.y}h${CELL}v${CELL}h${-CELL}z`).join('');
}

/** 연결 중 빛 띠 — 14프레임(80ms × 14 ≈ 1.1초 주기). 앞뒤 몇 프레임은 띠가 마크 밖이라 쉼이 된다. */
export const PIXEL_MARK_BAND_FRAMES: readonly string[] = Array.from({ length: 14 }, (_, i) => {
  const center = -0.25 + (i * 1.5) / 13;
  return pathOf(CELLS.filter((c) => Math.abs(c.diag - center) < 0.12));
});

/** 보안 확인 중 채움 — 10프레임(800ms). 마지막은 전체 사각형이라 원본 마크와 똑같아진다. */
export const PIXEL_MARK_FILL_FRAMES: readonly string[] = Array.from({ length: 10 }, (_, k) => {
  if (k === 9) return PIXEL_MARK_FULL;
  const upto = Math.ceil(((k + 1) * CELLS.length) / 10);
  return pathOf(CELLS.filter((c) => c.rank < upto));
});
