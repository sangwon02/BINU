/**
 * 마스티콘 만들기 판 — 10×10 칸, 한 칸 = 시안 1픽셀.
 *
 * 기본 마스티콘 9종은 데이터가 40칸(라임 32칸) 격자지만 시안 1픽셀을 4칸(라임 2칸)으로 늘려
 * 저장한 것이라, 시안 픽셀로 세면 가로 7~9 × 세로 7~9 다. 10×10 이면 9종이 다 들어가고 칸이
 * 손가락으로 누를 만큼 크다(박람회에서 손가락으로 만든다). 반 픽셀 디테일(크림 눈 · 노랑 다리)만
 * 가장 가까운 칸으로 붙는다 — `maker-presets.ts`.
 *
 * 판은 행 문자열(`#` 칠함 · `.` 빔)로 다룬다 — 기본 마스티콘 그림과 같은 표기라 제출 · PNG ·
 * 미리보기가 한 형식을 쓴다.
 */

export const MAKER_COLS = 10;
export const MAKER_ROWS = 10;

/** 판 — 행 문자열 `MAKER_ROWS` 개, 각 `MAKER_COLS` 글자. */
export type MakerCells = readonly string[];

export function emptyCells(): MakerCells {
  return Array.from({ length: MAKER_ROWS }, () => '.'.repeat(MAKER_COLS));
}

export function isFilled(cells: MakerCells, row: number, col: number): boolean {
  return cells[row]?.[col] === '#';
}

export function isBlank(cells: MakerCells): boolean {
  return cells.every((r) => !r.includes('#'));
}

/**
 * 한 칸(좌우대칭이면 맞은편 칸도)을 칠하거나 지운다. 바뀐 게 없으면 같은 배열을 돌려준다 —
 * 드래그가 같은 칸 위를 지날 때 다시 그리지 않게.
 */
export function paintCell(
  cells: MakerCells,
  row: number,
  col: number,
  fill: boolean,
  mirror: boolean,
): MakerCells {
  if (row < 0 || row >= MAKER_ROWS || col < 0 || col >= MAKER_COLS) return cells;
  const ch = fill ? '#' : '.';
  const cols = mirror ? [col, MAKER_COLS - 1 - col] : [col];
  const line = cells[row] ?? '';
  let next = line;
  for (const c of cols) {
    if (next[c] !== ch) next = next.slice(0, c) + ch + next.slice(c + 1);
  }
  if (next === line) return cells;
  return cells.map((r, i) => (i === row ? next : r));
}

/** 칠한 칸의 테두리 상자. 빈 판이면 null. */
export function filledBounds(
  cells: MakerCells,
): { top: number; left: number; bottom: number; right: number } | null {
  let top = -1;
  let bottom = -1;
  let left = MAKER_COLS;
  let right = -1;
  cells.forEach((r, y) => {
    const first = r.indexOf('#');
    if (first < 0) return;
    if (top < 0) top = y;
    bottom = y;
    left = Math.min(left, first);
    right = Math.max(right, r.lastIndexOf('#'));
  });
  if (top < 0) return null;
  return { top, left, bottom, right };
}

/** 제출 · 저장용 — 판이 행 문자열 형식을 지키는지(서버에 보낼 때 다시 확인). */
export function isValidCells(value: readonly string[]): boolean {
  return (
    value.length === MAKER_ROWS && value.every((r) => r.length === MAKER_COLS && /^[.#]+$/.test(r))
  );
}

/** 되돌리기 / 앞으로 — 손가락을 한 번 대고 뗄 때까지가 한 단계. */
export interface MakerHistory {
  past: readonly MakerCells[];
  present: MakerCells;
  future: readonly MakerCells[];
}

/** 너무 길게 쌓이지 않게 — 박람회에서 한 사람이 쓰는 정도면 충분하다. */
const HISTORY_LIMIT = 100;

export function historyOf(cells: MakerCells): MakerHistory {
  return { past: [], present: cells, future: [] };
}

/** 새 판을 한 단계로 기록한다. 같은 판이면 기록하지 않는다. */
export function commit(h: MakerHistory, next: MakerCells): MakerHistory {
  if (sameCells(h.present, next)) return h;
  return { past: [...h.past, h.present].slice(-HISTORY_LIMIT), present: next, future: [] };
}

export function undo(h: MakerHistory): MakerHistory {
  const prev = h.past[h.past.length - 1];
  if (!prev) return h;
  return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future] };
}

export function redo(h: MakerHistory): MakerHistory {
  const next = h.future[0];
  if (!next) return h;
  return { past: [...h.past, h.present], present: next, future: h.future.slice(1) };
}

export function sameCells(a: MakerCells, b: MakerCells): boolean {
  return a.length === b.length && a.every((r, i) => r === b[i]);
}
