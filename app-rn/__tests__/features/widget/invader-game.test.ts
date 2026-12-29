import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  BASE_N,
  BOTTOM,
  COLS,
  MAX_N,
  RATE_TURNS,
  ROWS,
  STAGE_POINTS,
  STEPS_PER_ROW,
  halfStepsThisTurn,
  newGame,
  rateN,
  step,
  xorshift32,
  type InvaderAction,
  type InvaderState,
} from '../../../modules/binu-widget/shared/game/invader-game';

/**
 * 위젯 미니게임 규칙 — 기준 구현이 골든 벡터와 같은지. Android(Kotlin JUnit)도 같은 파일을 본다.
 * 깨지면 벡터를 다시 만들지 말고 무엇이 규칙을 바꿨는지부터 본다(`gen-invader-vectors.mjs` 주석).
 */

interface Vector {
  name: string;
  seed: number;
  initial: InvaderState;
  steps: { action: InvaderAction; state: InvaderState }[];
}

const file: { cols: number; rows: number; stepsPerRow: number; vectors: Vector[] } = JSON.parse(
  readFileSync(
    join(
      __dirname,
      '..',
      '..',
      '..',
      'modules',
      'binu-widget',
      'shared',
      'game',
      'invader_vectors.json',
    ),
    'utf8',
  ),
);

describe('invader game · golden vectors', () => {
  it('uses the same board size', () => {
    expect(file.cols).toBe(COLS);
    expect(file.rows).toBe(ROWS);
    expect(file.stepsPerRow).toBe(STEPS_PER_ROW);
  });

  for (const vector of file.vectors) {
    it(vector.name, () => {
      let state = newGame(vector.seed);
      expect(state).toEqual(vector.initial);
      vector.steps.forEach(({ action, state: expected }, i) => {
        state = step(state, action);
        expect({ turn: i, state }).toEqual({ turn: i, state: expected });
      });
    });
  }
});

describe('invader game · rules', () => {
  it('xorshift32 stays an unsigned 32-bit value', () => {
    let x = 1;
    for (let i = 0; i < 1000; i += 1) {
      x = xorshift32(x);
      expect(Number.isInteger(x) && x > 0 && x <= 0xffffffff).toBe(true);
    }
  });

  it('stage ladder: n = min(3 + floor(score / 5), 8) half-steps per 4 turns', () => {
    expect([STEPS_PER_ROW, STAGE_POINTS, BASE_N, MAX_N, RATE_TURNS]).toEqual([2, 5, 3, 8, 4]);
    const scores = [0, 4, 5, 9, 10, 14, 15, 20, 24, 25, 30, 1000];
    expect(scores.map(rateN)).toEqual([3, 3, 4, 4, 5, 5, 6, 7, 7, 8, 8, 8]);
    // 어느 4턴을 잘라 봐도 정확히 n 걸음 — 0.75 · 1 · 1.25 · 1.5 · 1.75 · 2 걸음/턴.
    for (let stage = 0; stage <= 7; stage += 1) {
      const score = stage * STAGE_POINTS;
      for (let from = 0; from < 40; from += 1) {
        let sum = 0;
        for (let t = from + 1; t <= from + RATE_TURNS; t += 1) sum += halfStepsThisTurn(t, score);
        expect({ stage, from, sum }).toEqual({ stage, from, sum: rateN(score) });
      }
    }
  });

  it('each turn moves the floor or ceil of n/4 — no jump, even when the stage changes mid-game', () => {
    for (let score = 0; score <= 40; score += 1) {
      const n = rateN(score);
      for (let turn = 1; turn <= 60; turn += 1) {
        expect([Math.floor(n / 4), Math.ceil(n / 4)]).toContain(halfStepsThisTurn(turn, score));
      }
    }
    // 실제 판(골든 벡터)에서도 — 명중 · 새 판이 아닌 턴의 낙하는 그 점수의 n/4 내림 · 올림이다.
    for (const vector of file.vectors) {
      let prev = vector.initial;
      for (const { state } of vector.steps) {
        if (!prev.over && (state.event === 'move' || state.event === 'miss')) {
          const n = rateN(state.score);
          expect([Math.floor(n / 4), Math.ceil(n / 4)]).toContain(state.enemyRow - prev.enemyRow);
        }
        prev = state;
      }
    }
  });

  it('the cap: from stage 5 the bug drops a full row (2 half-steps) every turn', () => {
    for (const score of [25, 40, 1000]) {
      const turns = Array.from({ length: 12 }, (_, i) => halfStepsThisTurn(i + 1, score));
      expect(turns).toEqual(Array(12).fill(2));
    }
  });

  it('the bug follows the cadence turn by turn', () => {
    const heights = (start: InvaderState, turns: number) => {
      let state = start;
      return Array.from({ length: turns }, () => {
        state = step(state, 'left');
        return state.enemyRow;
      });
    };
    expect(heights(newGame(5), 8)).toEqual([0, 1, 2, 3, 3, 4, 5, 6]);
    expect(heights({ ...newGame(5), score: 10 }, 4)).toEqual([1, 2, 3, 5]);
  });

  it('idling from the top reaches the bottom faster at every stage until the cap', () => {
    const turnsToBottom = (score: number, turn: number) => {
      let state: InvaderState = { ...newGame(5), score, turn };
      let turns = 0;
      while (!state.over) {
        state = step(state, 'left');
        turns += 1;
      }
      return turns;
    };
    const measured = Array.from({ length: 7 }, (_, stage) =>
      [...new Set([0, 1, 2, 3].map((t) => turnsToBottom(stage * STAGE_POINTS, t)))].sort(
        (x, y) => x - y,
      ),
    );
    expect(measured).toEqual([[10, 11], [8], [6, 7], [5, 6], [5], [4], [4]]);
  });

  it('the game ends only when the bug reaches the masticon line (BOTTOM steps)', () => {
    expect(BOTTOM).toBe(ROWS * STEPS_PER_ROW);
    // 0단계 첫 턴은 쉰다(0 · 1 · 1 · 1) — 바닥 바로 위(7)에서 한 턴 버티고 다음 턴에 닿는다.
    const above = step({ ...newGame(5), enemyRow: BOTTOM - 1 }, 'left');
    expect(above.enemyRow).toBe(BOTTOM - 1);
    expect(above.over).toBe(false);
    const landed = step(above, 'left');
    expect(landed.enemyRow).toBe(BOTTOM);
    expect(landed.over).toBe(true);
    expect(landed.event).toBe('over');
    // 3단계 짝수 턴은 두 걸음 — 7 에서 두 걸음이어도 BOTTOM 에 멈춘다.
    const clamped = step({ ...newGame(5), score: 15, turn: 1, enemyRow: BOTTOM - 1 }, 'left');
    expect(clamped).toMatchObject({ enemyRow: BOTTOM, over: true, event: 'over' });
  });

  it('a hit never lets the bug descend that turn', () => {
    const state = { ...newGame(5), enemyCol: 2, enemyRow: 3, turn: 1 };
    const next = step(state, 'fire');
    expect(next.event).toBe('hit');
    expect(next.enemyRow).toBe(0);
    expect(next.over).toBe(false);
  });

  it('after the game is over, the next game always starts from 0 (fire = 다시, or start)', () => {
    const over: InvaderState = {
      ...newGame(5),
      score: 12,
      best: 15,
      turn: 57,
      enemyCol: 3,
      enemyRow: BOTTOM,
      over: true,
      event: 'over',
    };
    for (const action of ['fire', 'start'] as const) {
      const next = step(over, action);
      expect(next).toMatchObject({ score: 0, turn: 0, enemyRow: 0, over: false, event: 'start' });
      expect(next.best).toBe(15);
    }
  });

  it('an over game ignores moves and restarts on fire, keeping the best score', () => {
    const over = { ...newGame(5), over: true, event: 'over' as const, best: 7, score: 3 };
    expect(step(over, 'left')).toBe(over);
    const restarted = step(over, 'fire');
    expect(restarted.over).toBe(false);
    expect(restarted.score).toBe(0);
    expect(restarted.best).toBe(7);
  });
});
