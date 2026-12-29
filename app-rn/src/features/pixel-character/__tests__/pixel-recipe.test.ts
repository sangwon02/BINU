import {
  BLUSH,
  CLOTH,
  compose,
  EYE_IDS,
  HAIR_IDS,
  HAIRC,
  IRISC,
  OUTFIT_IDS,
  SKIN,
  TILE,
} from '../pixel-art';
import { DEFAULT_CAT } from '../cat/cat-sprite';
import {
  DEFAULT_RECIPE,
  randomCat,
  randomRecipe,
  sanitizeCat,
  sanitizeRecipe,
  type PixelRecipe,
} from '../pixel-recipe';

const VALID: PixelRecipe = {
  skin: 4,
  hair: 'mohawk',
  hairC: 7,
  eye: 'sleepy',
  iris: 6,
  outfit: 'track-suit',
  cloth: 0,
  tile: 5,
  blush: 0,
};

describe('DEFAULT_RECIPE', () => {
  it('시안의 시작 상태(PRESETS[1] + 블러셔 1)다', () => {
    expect(DEFAULT_RECIPE).toEqual({
      skin: 1,
      hair: 'bob',
      hairC: 1,
      eye: 'button',
      iris: 0,
      outfit: 'tee-overall',
      cloth: 1,
      tile: 0,
      blush: 1,
    });
  });
});

describe('sanitizeRecipe', () => {
  it('올바른 조합은 그대로 둔다(0 도 값이다)', () => {
    expect(sanitizeRecipe(VALID)).toEqual(VALID);
  });

  it.each([[null], [undefined], ['recipe'], [42], [true], [[]]])(
    '객체가 아닌 값 %p 는 시작 상태가 된다',
    (input) => {
      expect(sanitizeRecipe(input)).toEqual(DEFAULT_RECIPE);
    },
  );

  it('틀린 칸만 칸별로 되돌리고 나머지는 지킨다', () => {
    expect(sanitizeRecipe({ ...VALID, hair: 'future-hair', tile: 99 })).toEqual({
      ...VALID,
      hair: DEFAULT_RECIPE.hair,
      tile: DEFAULT_RECIPE.tile,
    });
  });

  it.each(['constructor', '__proto__', 'toString', '단발', '', 7, null])(
    '알 수 없는 id %p 는 되돌린다',
    (bad) => {
      const out = sanitizeRecipe({ ...VALID, hair: bad, eye: bad, outfit: bad });
      expect(out.hair).toBe(DEFAULT_RECIPE.hair);
      expect(out.eye).toBe(DEFAULT_RECIPE.eye);
      expect(out.outfit).toBe(DEFAULT_RECIPE.outfit);
    },
  );

  it.each([-1, 1.5, NaN, Infinity, '1', null, 1000])('범위 밖 번호 %p 는 되돌린다', (bad) => {
    const out = sanitizeRecipe({
      ...VALID,
      skin: bad,
      hairC: bad,
      iris: bad,
      cloth: bad,
      tile: bad,
      blush: bad,
    });
    expect(out).toEqual({
      ...VALID,
      skin: DEFAULT_RECIPE.skin,
      hairC: DEFAULT_RECIPE.hairC,
      iris: DEFAULT_RECIPE.iris,
      cloth: DEFAULT_RECIPE.cloth,
      tile: DEFAULT_RECIPE.tile,
      blush: DEFAULT_RECIPE.blush,
    });
  });

  it.each(['big', 'droopy', 'cat', 'smile', 'lashes'])('새 눈매 %s 는 그대로 지킨다', (eye) => {
    expect(sanitizeRecipe({ ...VALID, eye })).toEqual({ ...VALID, eye });
  });

  it('없는 칸을 채우고 모르는 칸은 버린다', () => {
    const out = sanitizeRecipe({ hair: 'afro', locked: true });
    expect(out).toEqual({ ...DEFAULT_RECIPE, hair: 'afro' });
    expect(out).not.toHaveProperty('locked');
  });

  it('고친 조합은 언제나 그릴 수 있다', () => {
    expect(() => compose(sanitizeRecipe({ hair: 1, skin: 'x', blush: -3 }))).not.toThrow();
  });
});

describe('randomRecipe', () => {
  it('난수 0 이면 모든 칸의 첫 옵션', () => {
    expect(randomRecipe(() => 0)).toEqual({
      skin: 0,
      blush: 0,
      hair: HAIR_IDS[0],
      hairC: 0,
      outfit: OUTFIT_IDS[0],
      cloth: 0,
      eye: EYE_IDS[0],
      iris: 0,
      tile: 0,
    });
  });

  it('1 에 가까운 난수면 모든 칸의 마지막 옵션', () => {
    expect(randomRecipe(() => 0.999999)).toEqual({
      skin: SKIN.length - 1,
      blush: BLUSH.length - 1,
      hair: HAIR_IDS[HAIR_IDS.length - 1],
      hairC: HAIRC.length - 1,
      outfit: OUTFIT_IDS[OUTFIT_IDS.length - 1],
      cloth: CLOTH.length - 1,
      eye: EYE_IDS[EYE_IDS.length - 1],
      iris: IRISC.length - 1,
      tile: TILE.length - 1,
    });
  });

  it('시안과 같은 순서로 난수를 쓴다', () => {
    const seen: number[] = [];
    const steps = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];
    const out = randomRecipe(() => {
      const value = steps[seen.length];
      seen.push(value);
      return value;
    });
    expect(seen).toHaveLength(9);
    expect(out.skin).toBe(0);
    expect(out.blush).toBe(Math.floor(0.1 * BLUSH.length));
    expect(out.hair).toBe(HAIR_IDS[Math.floor(0.2 * HAIR_IDS.length)]);
    expect(out.hairC).toBe(Math.floor(0.3 * HAIRC.length));
    expect(out.outfit).toBe(OUTFIT_IDS[Math.floor(0.4 * OUTFIT_IDS.length)]);
    expect(out.cloth).toBe(Math.floor(0.5 * CLOTH.length));
    expect(out.eye).toBe(EYE_IDS[Math.floor(0.6 * EYE_IDS.length)]);
    expect(out.iris).toBe(Math.floor(0.7 * IRISC.length));
    expect(out.tile).toBe(Math.floor(0.8 * TILE.length));
  });

  it('새 눈매도 뽑기에 들어 있다', () => {
    // 눈은 여섯 번째로 뽑는다. 앞의 칸은 첫 옵션으로 고정한다.
    const pick = (i: number) => {
      const seq = [0, 0, 0, 0, 0, 0, (i + 0.5) / EYE_IDS.length, 0, 0];
      let n = 0;
      return randomRecipe(() => seq[n++]).eye;
    };
    expect(EYE_IDS.map((_, i) => pick(i))).toEqual(EYE_IDS);
    expect(EYE_IDS).toEqual(expect.arrayContaining(['big', 'droopy', 'cat', 'smile', 'lashes']));
  });

  it('뽑은 조합은 sanitize 를 그대로 통과한다', () => {
    for (let i = 0; i < 200; i += 1) {
      const out = randomRecipe();
      expect(sanitizeRecipe(out)).toEqual(out);
    }
  });
});

describe('고양이 칸 (recipe.cat)', () => {
  it('객체가 아니면 사람, 틀린 칸만 기본값, 예전 eye 칸은 버린다', () => {
    expect(sanitizeCat(undefined)).toBeUndefined();
    expect(sanitizeCat('cat')).toBeUndefined();
    expect(sanitizeCat({ fur: 99, pattern: 'calico', eye: 'round', iris: 2 })).toEqual({
      ...DEFAULT_CAT,
      iris: 2,
    });
  });

  it('sanitizeRecipe 가 고양이 칸을 지키고, 사람 칸도 그대로 둔다', () => {
    const r = sanitizeRecipe({ ...DEFAULT_RECIPE, cat: { fur: 2, pattern: 'tabby', iris: 4 } });
    expect(r.cat).toEqual({ fur: 2, pattern: 'tabby', iris: 4 });
    expect(r.hair).toBe(DEFAULT_RECIPE.hair);
    expect(sanitizeRecipe(DEFAULT_RECIPE).cat).toBeUndefined();
  });

  it('randomCat 은 늘 고칠 것 없는 값을 낸다', () => {
    for (let i = 0; i < 50; i += 1) {
      const c = randomCat();
      expect(sanitizeCat(c)).toEqual(c);
    }
  });
});
