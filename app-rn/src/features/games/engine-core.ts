/** 게임 규칙들이 함께 쓰는 판 · 난수 · 충돌. 화면 · 시계와 무관한 순수 함수다. */

export const STEP_MS = 40;
export const FIELD = { w: 120, h: 216 } as const;

/** 사각형(칸). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 방향 버튼(Tower). -1 · 0 · 1. */
export interface GamePad {
  dx: number;
  dy: number;
}

export interface GameInput {
  /** 이번 걸음에 화면을 눌렀다(점프 · 날갯짓). */
  tap: boolean;
  /** 손가락이 있는 가로 자리(칸) — 슈터가 따라간다. 없으면 null. */
  pointerX: number | null;
  /** 누르고 있는 방향 버튼. */
  pad?: GamePad;
}

/** xorshift32 — 위젯 버그 막기와 같은 32비트 난수. 0 은 쓰지 않는다. */
function next(rng: number): number {
  let x = rng >>> 0 || 0x9e3779b9;
  x ^= x << 13;
  x >>>= 0;
  x ^= x >>> 17;
  x ^= x << 5;
  return x >>> 0;
}

/** [lo, hi] 정수. 새 rng 와 함께. */
export function roll(rng: number, lo: number, hi: number): [number, number] {
  const r = next(rng);
  return [r, lo + (r % (hi - lo + 1))];
}

export function newSeed(): number {
  return (Math.floor(Math.random() * 0xfffffffe) + 1) >>> 0;
}

export function hit(a: Box, b: Box, inset = 1): boolean {
  return (
    a.x + inset < b.x + b.w &&
    b.x < a.x + a.w - inset &&
    a.y + inset < b.y + b.h &&
    b.y < a.y + a.h - inset
  );
}
