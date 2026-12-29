import { DEFAULT_CAT } from '@/features/pixel-character/cat/cat-sprite';
import { CHAR, type ColorRun } from '@/features/pixel-character/motion/scene-frame';

import { POKE_STAGE_HEIGHT, POKE_STAGE_WIDTH, pokeStageFrame } from '../poke-stage-frame';

// 고양이 (2026-11-15) — 걸어가 앞발로 찌른다. 사람은 그대로.
const CAT = { ...CHAR.a, cat: DEFAULT_CAT };
const TUX = { ...CHAR.b, cat: { fur: 3, pattern: 'tuxedo', iris: 1 } as const };
const inside = (frame: ColorRun[]) =>
  frame.every(({ rects }) =>
    rects.every(
      ([x, y, w, h]) =>
        x >= 0 &&
        y >= 0 &&
        w > 0 &&
        h > 0 &&
        x + w <= POKE_STAGE_WIDTH &&
        y + h <= POKE_STAGE_HEIGHT,
    ),
  );

it.each(['peer', 'me'] as const)('%s 고양이가 걸어가 찌르고 돌아온다', (by) => {
  const seen = new Set<string>();
  for (const t of [0, 0.3, 0.6, 0.7, 0.9, 1.2, 2, 2.5]) {
    const input = { now: t, poke: { by, t }, talking: null };
    const human = pokeStageFrame({ ...input, look: { peer: CHAR.a, me: CHAR.b } });
    for (const look of [
      { peer: CAT, me: TUX },
      { peer: CAT, me: CHAR.b },
      { peer: CHAR.a, me: TUX },
    ]) {
      const frame = pokeStageFrame({ ...input, look });
      expect(JSON.stringify(frame)).not.toBe(JSON.stringify(human));
      expect(inside(frame)).toBe(true);
      seen.add(JSON.stringify(frame));
    }
  }
  expect(seen.size).toBeGreaterThan(15);
});

it('고양이도 쉴 때와 말할 때 그림이 다르다', () => {
  // 0.2초 = 입을 연 박자
  const at = (talking: 'peer' | null) =>
    JSON.stringify(pokeStageFrame({ look: { peer: CAT, me: TUX }, now: 0.2, poke: null, talking }));
  expect(at('peer')).not.toBe(at(null));
});
