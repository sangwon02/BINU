/**
 * `shared/game/invader_vectors.json` 생성기 — 기준 구현(`shared/game/invader-game.ts`)을 돌려
 * 판마다 매 턴의 상태를 적는다. Android(Kotlin JUnit) · iOS(XCTest) · JS(jest)가 이 파일로
 * 같은 규칙인지 확인한다.
 *
 *   node modules/binu-widget/tools/gen-invader-vectors.mjs
 *
 * ⚠️ 벡터는 규칙의 계약이다. 테스트가 깨졌다고 다시 만들어 덮지 않는다 — 규칙을 **일부러**
 * 바꾼 PR 에서만 다시 만들고, 그 PR 은 세 구현을 함께 고친다(골든
 * 벡터 원칙과 같다).
 */

import { Buffer } from 'node:buffer';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const gameDir = join(here, '..', 'shared', 'game');
const source = readFileSync(join(gameDir, 'invader-game.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const game = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

const ACTIONS = ['left', 'right', 'fire'];

/** 판마다 행동을 정해진 씨앗으로 뽑는다 — 생성기 자체도 재현 가능해야 한다. */
function scriptFor(seed, length) {
  let x = seed;
  const out = [];
  for (let i = 0; i < length; i += 1) {
    x = game.xorshift32(x);
    out.push(ACTIONS[x % ACTIONS.length]);
  }
  return out;
}

function chase(state) {
  return state.enemyCol < state.player ? 'left' : state.enemyCol > state.player ? 'right' : 'fire';
}

/** 버그를 쫓아가 쏘는 "잘하는" 사람 — 몇 단계를 올라가 빨라지는 구간까지 덮는다(빨라지면 죽기도 한다). */
function chaser(seed, length) {
  let state = game.newGame(seed);
  const actions = [];
  for (let i = 0; i < length; i += 1) {
    const action = chase(state);
    actions.push(action);
    state = game.step(state, action);
  }
  return actions;
}

/** 손을 놓고(◀ 만) 판이 끝날 때까지의 행동 — 몇 턴 걸리는지는 박자표(`halfStepsThisTurn`)대로 돌려 센다. */
function idleUntilOver(start) {
  let state = start;
  const actions = [];
  while (!state.over) {
    actions.push('left');
    state = game.step(state, 'left');
  }
  return actions;
}

/** `target` 점까지 쫓아간다 — 그 전에 판이 끝나면(빨라진 버그를 못 따라가면) null. */
function chaseTo(seed, target) {
  let state = game.newGame(seed);
  const actions = [];
  while (state.score < target) {
    if (state.over) return null;
    const action = chase(state);
    actions.push(action);
    state = game.step(state, action);
  }
  return { state, actions };
}

/** `target` 점까지 쫓아가 잡은 뒤 손을 놓는다 — 그 단계 박자로 바닥까지 내려와 끝나는 것까지 덮는다. */
function chaseThenIdle(seed, target) {
  const reached = chaseTo(seed, target);
  if (!reached) return null;
  return [...reached.actions, ...idleUntilOver(reached.state), 'left'];
}

/** 조건에 맞는 첫 씨앗(1, 2, 3 …) — 생성기는 언제나 같은 씨앗을 고른다. */
function firstSeed(fits) {
  for (let seed = 1; seed < 100000; seed += 1) if (fits(seed)) return seed;
  throw new Error('no seed fits');
}

/** 행동을 돌린 판의 상태들. */
function replay(seed, actions) {
  let state = game.newGame(seed);
  return actions.map((action) => (state = game.step(state, action)));
}

/** 가장 빠른 단계(n = MAX_N, 매 턴 한 줄)까지 쫓아가 잡는 씨앗 — 0 … 5단계를 모두 지나고 바닥까지. */
const capPoints = (game.MAX_N - game.BASE_N) * game.STAGE_POINTS;
const capSeed = firstSeed((seed) => chaseTo(seed, capPoints) !== null);

/**
 * 바닥 바로 위(7)에서 두 걸음 턴을 맞는 씨앗 — BOTTOM 을 넘지 않고 BOTTOM 에 멈추는지 덮는다.
 * 3단계(15점, 1 · 2 · 1 · 2)에서 손을 놓는 판 가운데 고른다.
 */
const overshootPoints = 3 * game.STAGE_POINTS;
const overshootSeed = firstSeed((seed) => {
  const actions = chaseThenIdle(seed, overshootPoints);
  if (!actions) return false;
  const states = replay(seed, actions);
  const end = states.findIndex((s) => s.over);
  return (
    end > 0 &&
    states[end - 1].enemyRow === game.BOTTOM - 1 &&
    game.halfStepsThisTurn(states[end].turn, states[end].score) === 2
  );
});

const cases = [
  { name: 'zero-seed-becomes-one', seed: 0, actions: ['fire', 'left', 'left', 'left'] },
  {
    name: 'walls',
    seed: 7,
    actions: ['left', 'left', 'left', 'right', 'right', 'right', 'right', 'right'],
  },
  { name: 'idle-until-over', seed: 42, actions: [...idleUntilOver(game.newGame(42)), 'left'] },
  {
    name: 'restart-after-over',
    seed: 42,
    actions: [...idleUntilOver(game.newGame(42)), 'right', 'fire', 'start'],
  },
  { name: 'random-a', seed: 20261022, actions: scriptFor(20261022, 40) },
  { name: 'random-b', seed: 3735928559, actions: scriptFor(3735928559, 40) },
  { name: 'chaser-speeds-up', seed: 123456789, actions: chaser(123456789, 80) },
  { name: 'fast-idle-until-over', seed: 987654321, actions: chaseThenIdle(987654321, 10) },
  {
    name: 'fast-overshoot-stops-at-bottom',
    seed: overshootSeed,
    actions: chaseThenIdle(overshootSeed, overshootPoints),
  },
  { name: 'ladder-to-max-speed', seed: capSeed, actions: chaseThenIdle(capSeed, capPoints) },
];
for (const c of cases) if (!c.actions) throw new Error(`${c.name}: 쫓아가다 판이 끝났다`);

const vectors = cases.map(({ name, seed, actions }) => {
  let state = game.newGame(seed);
  const initial = state;
  const steps = actions.map((action) => {
    state = game.step(state, action);
    return { action, state };
  });
  return { name, seed, initial, steps };
});

// version 2 — 버그가 반 줄씩 내려온다(`stepsPerRow`, `enemyRow` 는 걸음 단위).
// version 3 — 박자가 `halfStepsThisTurn`(10점 전 4턴에 3걸음 · 10점부터 2턴에 3걸음).
// version 4 — 단계(5점마다)가 오를수록 빨라진다: 4턴에 n = min(3 + 단계, 8) 걸음.
const out = {
  version: 4,
  note: 'Generated by modules/binu-widget/tools/gen-invader-vectors.mjs — do not edit by hand.',
  cols: game.COLS,
  rows: game.ROWS,
  stepsPerRow: game.STEPS_PER_ROW,
  vectors,
};
writeFileSync(join(gameDir, 'invader_vectors.json'), `${JSON.stringify(out, null, 1)}\n`);
console.log(
  `wrote ${vectors.length} vectors (${vectors.reduce((n, v) => n + v.steps.length, 0)} steps)`,
);
