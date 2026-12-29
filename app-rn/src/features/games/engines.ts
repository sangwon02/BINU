/**
 * 채팅 게임 3종의 규칙 — 순수 함수(화면 · 시계와 무관). 25fps 고정 걸음(`STEP_MS`)으로 돈다.
 *
 * ## 공정한 도전
 *
 * 친구가 도전장의 **같은 시드**로 같은 판을 한다. 그래서 장애물 · 버그가 나오는 때와 자리는
 * **시드와 걸음 수로만** 정해진다 — 플레이어가 무엇을 하든 난수를 더 쓰지 않는다(맞힌 버그 ·
 * 지나간 블록이 다음 등장을 바꾸지 않는다). 같은 시드면 누구에게나 같은 판이다.
 *
 * ## 판
 *
 * **세로 전체 화면** 판(2026-11-02 · 처음엔 위젯 비율 182×85 였다). 판은 `FIELD.w × FIELD.h` 칸으로
 * 고정이다 — 화면 비율이 기기마다 달라도 판은 같아야 도전이 공정하다. 화면은 폭에 맞춰 늘려 그리고,
 * 남는 위아래는 검정이다. 칸 하나가 디자인 픽셀 하나다(마스티콘 몸 16칸).
 */

import { initArcade, stepArcade, type ArcadeKind, type ArcadeState } from './arcade-engines';
import { FIELD, hit, roll, type Box, type GameInput } from './engine-core';

export { FIELD, newSeed, STEP_MS } from './engine-core';
export type { Box, GameInput, GamePad } from './engine-core';

/**
 * rush · swarm · tower 가 지금 고를 수 있는 게임이다(`arcade-engines`). run · ship · bug 는 옛
 * 도전장에 답하려고 남겨 둔다 — 고르기 목록에서는 빠졌다(2026-11-06).
 */
export const GAME_KIND = {
  rush: 'rush',
  swarm: 'swarm',
  tower: 'tower',
  run: 'run',
  ship: 'ship',
  bug: 'bug',
} as const;
export type GameKind = (typeof GAME_KIND)[keyof typeof GAME_KIND];

export function isGameKind(v: unknown): v is GameKind {
  return typeof v === 'string' && Object.values(GAME_KIND).includes(v as GameKind);
}

/** 모든 게임에 공통인 상태. */
interface Base {
  rng: number;
  step: number;
  score: number;
  over: boolean;
  player: Box;
}

export interface RunState extends Base {
  kind: 'run';
  vy: number;
  speed: number;
  distance: number;
  /** 다음 기둥까지 남은 거리(칸). */
  nextGap: number;
  pillars: Box[];
}

export interface ShipState extends Base {
  kind: 'ship';
  vy: number;
  speed: number;
  /** 다음 블록까지 남은 걸음. */
  nextIn: number;
  blocks: (Box & { passed: boolean })[];
}

export interface BugState extends Base {
  kind: 'bug';
  /** 다음 버그까지 남은 걸음. */
  nextIn: number;
  bugs: Box[];
  shots: Box[];
}

export type GameState = RunState | ShipState | BugState | ArcadeState;

const isArcade = (kind: GameKind): kind is ArcadeKind =>
  kind === 'rush' || kind === 'swarm' || kind === 'tower';

const PLAYER = { w: 16, h: 16 } as const;

// ─── Run — 기둥 넘기 ─────────────────────────────────────────────────────

export const RUN = {
  ground: 196,
  gravity: 0.85,
  jump: -8.2,
  startSpeed: 2,
  maxSpeed: 4.4,
  accel: 0.0018,
} as const;

function initRun(seed: number): RunState {
  return {
    kind: 'run',
    rng: seed,
    step: 0,
    score: 0,
    over: false,
    player: { x: 12, y: RUN.ground - PLAYER.h, ...PLAYER },
    vy: 0,
    speed: RUN.startSpeed,
    distance: 0,
    nextGap: 70,
    pillars: [],
  };
}

function stepRun(s: RunState, input: GameInput): RunState {
  const onGround = s.player.y >= RUN.ground - PLAYER.h;
  let vy = s.vy;
  if (input.tap && onGround) vy = RUN.jump;
  vy += RUN.gravity;
  let y = s.player.y + vy;
  if (y >= RUN.ground - PLAYER.h) {
    y = RUN.ground - PLAYER.h;
    vy = 0;
  }
  const speed = Math.min(RUN.maxSpeed, s.speed + RUN.accel);
  const pillars = s.pillars.map((p) => ({ ...p, x: p.x - speed })).filter((p) => p.x + p.w > 0);
  let rng = s.rng;
  let nextGap = s.nextGap - speed;
  if (nextGap <= 0) {
    let w: number;
    let h: number;
    let gap: number;
    [rng, w] = roll(rng, 3, 5);
    [rng, h] = roll(rng, 6, 16);
    [rng, gap] = roll(rng, 50, 115);
    pillars.push({ x: FIELD.w, y: RUN.ground - h, w, h });
    nextGap = gap;
  }
  const player = { ...s.player, y };
  const distance = s.distance + speed;
  return {
    ...s,
    rng,
    step: s.step + 1,
    vy,
    speed,
    distance,
    nextGap,
    pillars,
    player,
    score: Math.floor(distance / 2),
    over: pillars.some((p) => hit(player, p, 2)),
  };
}

// ─── Ship — 블록 피하기 ───────────────────────────────────────────────────

export const SHIP = {
  gravity: 0.5,
  flap: -5,
  block: 7,
  startSpeed: 1.8,
  maxSpeed: 3.6,
  accel: 0.0015,
} as const;

function initShip(seed: number): ShipState {
  return {
    kind: 'ship',
    rng: seed,
    step: 0,
    score: 0,
    over: false,
    player: { x: 12, y: (FIELD.h - PLAYER.h) / 2, ...PLAYER },
    vy: 0,
    speed: SHIP.startSpeed,
    // 세로 판은 블록이 화면을 건너는 데 오래 걸린다 — 첫 블록은 일찍 띄운다.
    nextIn: 12,
    blocks: [],
  };
}

function stepShip(s: ShipState, input: GameInput): ShipState {
  let vy = input.tap ? SHIP.flap : s.vy + SHIP.gravity;
  vy = Math.max(-6, Math.min(6, vy));
  const y = s.player.y + vy;
  const speed = Math.min(SHIP.maxSpeed, s.speed + SHIP.accel);
  let score = s.score;
  const player = { ...s.player, y };
  const blocks = s.blocks
    .map((b) => {
      const moved = { ...b, x: b.x - speed };
      if (!moved.passed && moved.x + moved.w < player.x) {
        score += 1;
        return { ...moved, passed: true };
      }
      return moved;
    })
    .filter((b) => b.x + b.w > 0);
  let rng = s.rng;
  let nextIn = s.nextIn - 1;
  if (nextIn <= 0) {
    let by: number;
    let gap: number;
    [rng, by] = roll(rng, 2, FIELD.h - SHIP.block - 2);
    [rng, gap] = roll(rng, 4, 11);
    blocks.push({ x: FIELD.w, y: by, w: SHIP.block, h: SHIP.block, passed: false });
    nextIn = gap;
  }
  const out = y < -2 || y + PLAYER.h > FIELD.h + 2;
  return {
    ...s,
    rng,
    step: s.step + 1,
    vy,
    speed,
    nextIn,
    blocks,
    player,
    score,
    over: out || blocks.some((b) => hit(player, b, 2)),
  };
}

// ─── Bug — 버그 막기 ─────────────────────────────────────────────────────

export const BUG = {
  /** 점선 — 버그가 여기까지 내려오면 끝. */
  line: 186,
  playerY: 192,
  size: { w: 9, h: 5 },
  shot: { w: 1, h: 4 },
  shotSpeed: 9,
  fireEvery: 7,
  follow: 5,
} as const;

function initBug(seed: number): BugState {
  return {
    kind: 'bug',
    rng: seed,
    step: 0,
    score: 0,
    over: false,
    player: { x: (FIELD.w - PLAYER.w) / 2, y: BUG.playerY, ...PLAYER },
    nextIn: 10,
    bugs: [],
    shots: [],
  };
}

/** 버그가 내려오는 빠르기(칸/걸음) — 시간이 갈수록 빨라진다(시드 · 걸음 수만으로 정해진다). */
export function bugSpeed(step: number): number {
  return Math.min(2.2, 0.55 + step * 0.0015);
}

function stepBug(s: BugState, input: GameInput): BugState {
  // 손가락을 따라 좌우로 — 한 걸음에 `follow` 칸까지만(순간이동하지 않게).
  let x = s.player.x;
  if (input.pointerX !== null) {
    const target = Math.max(0, Math.min(FIELD.w - PLAYER.w, input.pointerX - PLAYER.w / 2));
    x += Math.max(-BUG.follow, Math.min(BUG.follow, target - x));
  }
  const player = { ...s.player, x };
  const step = s.step + 1;

  let shots = s.shots.map((b) => ({ ...b, y: b.y - BUG.shotSpeed })).filter((b) => b.y + b.h > 0);
  if (step % BUG.fireEvery === 0) {
    shots.push({ x: x + PLAYER.w / 2 - 0.5, y: player.y - BUG.shot.h, ...BUG.shot });
  }
  let bugs = s.bugs.map((b) => ({ ...b, y: b.y + bugSpeed(step) }));
  let score = s.score;
  const remaining: typeof shots = [];
  for (const shot of shots) {
    const target = bugs.findIndex((b) => hit(shot, b, 0));
    if (target >= 0) {
      bugs = bugs.filter((_, i) => i !== target);
      score += 1;
    } else {
      remaining.push(shot);
    }
  }
  shots = remaining;

  let rng = s.rng;
  let nextIn = s.nextIn - 1;
  if (nextIn <= 0) {
    let bx: number;
    let gap: number;
    [rng, bx] = roll(rng, 2, FIELD.w - BUG.size.w - 2);
    [rng, gap] = roll(rng, 18, 40);
    bugs.push({ x: bx, y: -BUG.size.h, ...BUG.size });
    // 갈수록 자주 — 시드 · 걸음 수만으로.
    nextIn = Math.max(8, gap - Math.floor(step / 120));
  }
  return {
    ...s,
    rng,
    step,
    player,
    bugs,
    shots,
    score,
    nextIn,
    over: bugs.some((b) => b.y + b.h >= BUG.line),
  };
}

// ─── 공통 ───────────────────────────────────────────────────────────────

export function initGame(kind: GameKind, seed: number): GameState {
  if (isArcade(kind)) return initArcade(kind, seed);
  if (kind === 'run') return initRun(seed);
  if (kind === 'ship') return initShip(seed);
  return initBug(seed);
}

export function stepGame(s: GameState, input: GameInput): GameState {
  if (s.over) return s;
  if (s.kind === 'run') return stepRun(s, input);
  if (s.kind === 'ship') return stepShip(s, input);
  if (s.kind === 'bug') return stepBug(s, input);
  return stepArcade(s, input);
}

/** 점수 자릿수 — Ship · Bug 는 세 자리, 나머지는 다섯 자리. */
export function scoreDigits(kind: GameKind): number {
  return kind === 'ship' || kind === 'bug' ? 3 : 5;
}
