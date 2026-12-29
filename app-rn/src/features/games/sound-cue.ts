import { RUSH, SWARM } from './arcade-engines';
import { BUG, RUN, SHIP, type GameState } from './engines';
import type { GameSoundId } from './game-sound';

/**
 * 한 걸음 사이에 낼 소리 — 엔진은 소리를 모른다(순수 · 공정한 판). 앞뒤 상태만 보고 정한다.
 * 한 걸음에 소리는 하나만(겹치면 끊겨 둘 다 안 들린다): 끝 > 다침 > 맞힘 > 점프 · 총알 순으로 중요하다.
 * 끝났을 때의 소리(이김 · 짐)는 부르는 쪽이 따로 정한다 — 여기선 'over' 만.
 */
export function soundCue(prev: GameState, next: GameState): GameSoundId | null {
  if (next.over && !prev.over) return 'over';
  if (next.kind === 'rush' && prev.kind === 'rush') {
    if (next.lives < prev.lives) return 'hurt';
    if (next.score > prev.score) return 'pop';
    const every = next.boost > 0 ? RUSH.boostEvery : RUSH.fireEvery;
    return next.step % every === 0 ? 'shot' : null;
  }
  if (next.kind === 'swarm' && prev.kind === 'swarm') {
    if (next.lives < prev.lives) return 'hurt';
    if (next.score > prev.score) return 'pop';
    return next.step % SWARM.fireEvery === 0 ? 'shot' : null;
  }
  if (next.kind === 'tower' && prev.kind === 'tower') {
    if (next.lives < prev.lives) return 'hurt';
    if (next.level > prev.level) return 'clear';
    // 여기는 진짜로 먹는다 — 별을 먹을 때만 '띠링'.
    if (next.score > prev.score) return 'star';
    return prev.vy === 0 && next.vy < 0 ? 'jump' : null;
  }
  if (next.kind === 'run' && prev.kind === 'run') {
    // 점수 소리는 없다 — Run 은 거리 · Ship 은 지나간 블록이라 먹은 게 없다. 100점마다 · 블록마다
    // '띠링'을 냈더니 "코인도 안 먹었는데 왜 코인 소리가 나냐"(2026-11-02).
    const onGround = prev.player.y >= RUN.ground - prev.player.h;
    return onGround && next.player.y < prev.player.y ? 'jump' : null;
  }
  if (next.kind === 'ship' && prev.kind === 'ship') {
    // 날갯짓 = 누른 걸음(누르면 속도가 정확히 `SHIP.flap` 이 된다 — 연타도 한 번씩).
    return next.vy === SHIP.flap ? 'flap' : null;
  }
  if (next.kind === 'bug' && prev.kind === 'bug') {
    if (next.score > prev.score) return 'pop';
    // 총알이 나간 걸음 — 엔진이 `fireEvery` 걸음마다 쏜다(맞혀서 바로 사라져도 쏜 건 쏜 것).
    return next.step % BUG.fireEvery === 0 ? 'shot' : null;
  }
  return null;
}
