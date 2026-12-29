import {
  CAT_FLOOR,
  CAT_FRAMES,
  CAT_HEIGHT,
  CAT_WIDTH,
  catPalette,
  CAT_FUR,
  CAT_IRIS,
  CAT_PATTERN_IDS,
  renderCatFrame,
  type CatFrameId,
  type CatLook,
} from '../cat/cat-sprite';
import { CAT_EARS, CAT_FACES, CAT_HEAD, CAT_PARTS } from '../cat/cat-sprite-data';

import golden from './fixtures/cat-golden.json';

/** 골든은 시안(catart/export_cat_ts.py)이 Python compose 로 그린 칸 색. 시안의 모프 → 앱 조합. */
const MORPH_LOOK: Record<string, CatLook> = {
  'grey-tabby': { fur: 0, pattern: 'tabby-white', iris: 0 },
  tuxedo: { fur: 3, pattern: 'tuxedo', iris: 1 },
};

describe('cat-sprite', () => {
  const morphs = golden as Record<string, Record<string, (string | null)[][]>>;

  it.each(
    Object.entries(morphs).flatMap(([morph, frames]) =>
      Object.keys(frames).map((key) => [morph, key] as const),
    ),
  )('%s %s 가 시안과 칸 단위로 같다', (morph, key) => {
    const [frame, flip] = key.split('/');
    expect(renderCatFrame(frame as CatFrameId, MORPH_LOOK[morph], flip === 'flip')).toEqual(
      morphs[morph][key],
    );
  });

  it('모든 프레임이 32 x 22 이고 발이 바닥 줄에 닿는다', () => {
    for (const frame of CAT_FRAMES) {
      const g = renderCatFrame(frame, MORPH_LOOK['grey-tabby']);
      expect([g.length, g[0].length]).toEqual([CAT_HEIGHT, CAT_WIDTH]);
      if (!frame.startsWith('hop_') || frame === 'hop_squash' || frame === 'hop_land')
        expect(g[CAT_FLOOR].some(Boolean)).toBe(true);
    }
  });

  it('스프라이트의 모든 글자가 모든 조합의 팔레트에 있다', () => {
    const letters = new Set(
      [
        ...CAT_HEAD,
        ...Object.values(CAT_PARTS).flat(),
        ...[...Object.values(CAT_FACES), ...Object.values(CAT_EARS)].flat().map(([, , ch]) => ch),
      ]
        .join('')
        .replace(/\./g, ''),
    );
    CAT_FUR.forEach((_, fur) =>
      CAT_PATTERN_IDS.forEach((pattern) => {
        const pal = catPalette({ fur, pattern, iris: CAT_IRIS.length - 1 });
        letters.forEach((ch) => expect([ch, pal[ch]]).toEqual([ch, expect.any(String)]));
      }),
    );
  });

  it('같은 조합 · 프레임은 캐시된 격자를 돌려주고, flip 은 따로다', () => {
    const look = MORPH_LOOK.tuxedo;
    expect(renderCatFrame('wave_A', { ...look })).toBe(renderCatFrame('wave_A', look));
    expect(renderCatFrame('wave_A', look, true)).not.toEqual(renderCatFrame('wave_A', look));
  });
});
