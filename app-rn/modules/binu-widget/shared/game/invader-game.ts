/**
 * 마스티콘 "버그 막기" — 위젯 미니게임의 **기준 구현**(reference).
 *
 * 위젯 화면은 플랫폼마다 따로 그린다(Android `InvaderGame.kt` · iOS 는 Swift 로 옮긴다). 규칙이
 * 어긋나지 않게, 이 파일이 정한 동작을 `invader_vectors.json` 골든 벡터로 굳혀 두고 세 구현이
 * 모두 그 벡터를 통과해야 한다 (`__tests__/features/widget/invader-game.test.ts` · Kotlin JUnit).
 *
 * ## 규칙
 *
 * - 칸: 가로 `COLS`(5) × 버그가 내려오는 줄 `ROWS`(4). 그 아래 한 줄이 마스티콘 자리다.
 * - 버그의 높이(`enemyRow`)는 **반 줄 단위**다 — 한 줄을 `STEPS_PER_ROW`(2) 걸음에 내려온다.
 *   0 이 맨 윗줄, 홀수는 두 줄 사이(위 칸에 윗반쪽 · 아래 칸에 아랫반쪽), `BOTTOM`(= ROWS ×
 *   STEPS_PER_ROW = 8)이 마스티콘 줄이다.
 * - 탭 한 번 = 한 턴. 행동은 ◀ `left` · ▶ `right` · 발사 `fire` · 새 게임 `start`.
 * - 발사했는데 버그가 같은 열이면 명중 — 높이와 상관없다. 점수 +1, 새 버그가 맨 윗줄(0) 아무 열에
 *   나타난다. 명중한 턴에는 버그가 내려오지 않는다.
 * - 그 밖의 턴에는 버그가 `halfStepsThisTurn(turn, score)` 걸음(반 줄) 내려온다 — 단계가 오를수록 빠르다.
 *   단계 `stage = floor(score / STAGE_POINTS)`(5점마다 한 단계), 빠르기 `n = min(BASE_N + stage, MAX_N)` 는
 *   "`RATE_TURNS`(4)턴에 n 걸음" 이다. 턴마다는 `floor(turn·n/4) − floor((turn−1)·n/4)` — 언제나 n/4 의
 *   내림이나 올림이라 고르게 나뉘고, 단계가 바뀌는 턴에도 튀지 않는다. `turn` 은 이번 턴까지 센 값(1, 2,
 *   3 …)이고 새로 저장하는 것은 없다:
 *
 *   | 단계 | 점수   | n | 턴 1 · 2 · 3 · 4 | 평균(걸음/턴) | 맨 위 → 바닥 |
 *   | ---- | ------ | - | ---------------- | ------------- | ------------ |
 *   | 0    | 0–4    | 3 | 0 · 1 · 1 · 1    | 0.75          | 10–11턴      |
 *   | 1    | 5–9    | 4 | 1 · 1 · 1 · 1    | 1             | 8턴          |
 *   | 2    | 10–14  | 5 | 1 · 1 · 1 · 2    | 1.25          | 6–7턴        |
 *   | 3    | 15–19  | 6 | 1 · 2 · 1 · 2    | 1.5           | 5–6턴        |
 *   | 4    | 20–24  | 7 | 1 · 2 · 2 · 2    | 1.75          | 5턴          |
 *   | 5 ~  | 25 ~   | 8 | 2 · 2 · 2 · 2    | 2             | 4턴          |
 *
 *   한 턴에 많아야 두 걸음(한 줄, `MAX_N`)이다. 박자는 맨 위 상수 넷으로 고친다.
 * - 버그가 마스티콘 줄(`BOTTOM`)까지 내려오면 게임 끝. 끝난 뒤의 `fire` · `start` 는 새 게임이다.
 *
 * ## 난수
 *
 * 새 버그의 열은 xorshift32 로 정한다 — 세 언어 모두 32비트 정수 연산만으로 똑같이 옮길 수 있다.
 * 상태에 다음 난수 씨앗(`rng`)을 들고 다니므로 같은 씨앗 · 같은 행동이면 언제나 같은 판이 된다.
 */

export const COLS = 5;
export const ROWS = 4;
/** 버그가 한 줄을 몇 걸음에 내려오나 — 2 면 반 줄씩. 늘리면 더 천천히 · 더 잘게 내려온다. */
export const STEPS_PER_ROW = 2;
/** 버그가 마스티콘 줄에 닿는 높이(걸음) — 여기까지 내려오면 게임 끝. */
export const BOTTOM = ROWS * STEPS_PER_ROW;

export const INVADER_ACTION = {
  left: 'left',
  right: 'right',
  fire: 'fire',
  start: 'start',
} as const;
export type InvaderAction = (typeof INVADER_ACTION)[keyof typeof INVADER_ACTION];

export const INVADER_EVENT = {
  start: 'start',
  move: 'move',
  miss: 'miss',
  hit: 'hit',
  over: 'over',
} as const;
export type InvaderEvent = (typeof INVADER_EVENT)[keyof typeof INVADER_EVENT];

export interface InvaderState {
  /** 마스티콘이 있는 열(0 … COLS-1). */
  player: number;
  /** 버그의 열. */
  enemyCol: number;
  /**
   * 버그의 높이 — 이름은 저장된 판과 맞추느라 그대로지만 **걸음(반 줄) 단위**다(0 … BOTTOM).
   * 줄로는 `enemyRow / STEPS_PER_ROW` 이고, BOTTOM 이면 마스티콘 줄까지 내려온 것(게임 끝).
   */
  enemyRow: number;
  score: number;
  best: number;
  /** 이번 판에서 지난 턴 수 — 버그가 내려오는 박자를 센다. */
  turn: number;
  /** 다음 xorshift32 씨앗(부호 없는 32비트). */
  rng: number;
  over: boolean;
  /** 방금 턴에 일어난 일 — 화면이 폭발 · 총알 · 문구를 고른다. */
  event: InvaderEvent;
}

/** xorshift32 한 걸음. 0 은 영원히 0 이라 씨앗으로 쓰지 않는다(`newGame` 이 1 로 바꾼다). */
export function xorshift32(x: number): number {
  let v = x >>> 0;
  v ^= v << 13;
  v >>>= 0;
  v ^= v >>> 17;
  v ^= v << 5;
  return v >>> 0;
}

function spawn(rng: number): { rng: number; col: number } {
  const next = xorshift32(rng);
  return { rng: next, col: next % COLS };
}

/** 몇 점마다 한 단계 오르나. */
export const STAGE_POINTS = 5;
/** 0단계 빠르기 — `RATE_TURNS` 턴에 이만큼 걸음(3 이면 4턴에 3걸음, 평균 0.75). */
export const BASE_N = 3;
/** 가장 빠를 때 — `RATE_TURNS` 턴에 이만큼(8 이면 매 턴 두 걸음 = 한 줄). */
export const MAX_N = 8;
/** 빠르기 n 을 몇 턴 동안의 걸음 수로 세나. */
export const RATE_TURNS = 4;

/** 단계 — 0, 1, 2 …(`STAGE_POINTS` 점마다). */
export function stageOf(score: number): number {
  return Math.floor(score / STAGE_POINTS);
}

/** 빠르기 n — `RATE_TURNS` 턴 동안 내려오는 걸음 수. 단계마다 하나씩, `MAX_N` 까지. */
export function rateN(score: number): number {
  return Math.min(BASE_N + stageOf(score), MAX_N);
}

/** 이번 턴(`turn` ≥ 1, 이번 턴까지 센 값)에 버그가 내려오는 걸음(반 줄) 수 — 위 박자표. */
export function halfStepsThisTurn(turn: number, score: number): number {
  const n = rateN(score);
  return Math.floor((turn * n) / RATE_TURNS) - Math.floor(((turn - 1) * n) / RATE_TURNS);
}

export function newGame(seed: number, best = 0): InvaderState {
  const first = spawn(seed >>> 0 === 0 ? 1 : seed >>> 0);
  return {
    player: Math.floor(COLS / 2),
    enemyCol: first.col,
    enemyRow: 0,
    score: 0,
    best,
    turn: 0,
    rng: first.rng,
    over: false,
    event: INVADER_EVENT.start,
  };
}

export function step(state: InvaderState, action: InvaderAction): InvaderState {
  if (action === INVADER_ACTION.start) return newGame(state.rng, state.best);
  if (state.over) {
    return action === INVADER_ACTION.fire ? newGame(state.rng, state.best) : state;
  }

  const s: InvaderState = { ...state, turn: state.turn + 1 };
  if (action === INVADER_ACTION.left) {
    s.player = Math.max(0, s.player - 1);
    s.event = INVADER_EVENT.move;
  } else if (action === INVADER_ACTION.right) {
    s.player = Math.min(COLS - 1, s.player + 1);
    s.event = INVADER_EVENT.move;
  } else {
    if (s.enemyCol === s.player) {
      s.score += 1;
      s.best = Math.max(s.best, s.score);
      const next = spawn(s.rng);
      s.rng = next.rng;
      s.enemyCol = next.col;
      s.enemyRow = 0;
      s.event = INVADER_EVENT.hit;
      return s;
    }
    s.event = INVADER_EVENT.miss;
  }

  s.enemyRow += halfStepsThisTurn(s.turn, s.score);
  if (s.enemyRow >= BOTTOM) {
    s.enemyRow = BOTTOM;
    s.over = true;
    s.event = INVADER_EVENT.over;
  }
  return s;
}
