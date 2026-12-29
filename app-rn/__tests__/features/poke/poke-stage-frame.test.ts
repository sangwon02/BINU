import { CHAR } from '@/features/pixel-character/motion/scene-frame';
import {
  POKE_LEFT_X,
  POKE_RIGHT_X,
  POKE_STAGE_HEIGHT,
  POKE_STAGE_WIDTH,
  pokeStageFrame,
} from '@/features/poke/poke-stage-frame';

const look = { peer: CHAR.a, me: CHAR.b };

function xs(runs: ReturnType<typeof pokeStageFrame>, color: string) {
  return runs.filter((r) => r.color === color).flatMap((r) => r.rects.map(([x]) => x));
}

/** 콕 채팅 무대 — 두 캐릭터가 제자리에 서 있고, 콕이 들어오면 찌른 쪽이 걸어간다. */
describe('pokeStageFrame', () => {
  it('stays inside the stage', () => {
    const runs = pokeStageFrame({ look, now: 0.3, poke: null, talking: null });
    for (const { rects } of runs)
      for (const [x, y, w, h] of rects) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(x + w).toBeLessThanOrEqual(POKE_STAGE_WIDTH);
        expect(y + h).toBeLessThanOrEqual(POKE_STAGE_HEIGHT);
      }
  });

  it('peer stands left and me right when idle', () => {
    const runs = pokeStageFrame({ look, now: 0.3, poke: null, talking: null });
    const peerShirt = xs(runs, '#cdb796');
    const myShirt = xs(runs, '#2b3350');
    expect(Math.max(...peerShirt)).toBeLessThan(POKE_RIGHT_X);
    expect(Math.min(...myShirt)).toBeGreaterThan(POKE_LEFT_X + 40);
  });

  it('the poker walks toward the other side mid-poke', () => {
    const idle = pokeStageFrame({ look, now: 0, poke: null, talking: null });
    const mid = pokeStageFrame({ look, now: 0, poke: { by: 'me', t: 1 }, talking: null });
    expect(Math.min(...xs(mid, '#2b3350'))).toBeLessThan(Math.min(...xs(idle, '#2b3350')) - 50);
    // 끝나면 제자리.
    const after = pokeStageFrame({ look, now: 0, poke: { by: 'me', t: 9 }, talking: null });
    expect(Math.min(...xs(after, '#2b3350'))).toBe(Math.min(...xs(idle, '#2b3350')));
  });
});
