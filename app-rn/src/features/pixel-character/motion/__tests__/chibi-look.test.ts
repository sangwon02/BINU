import { CLOTH, HAIR_IDS, HAIRC, OUTFIT_IDS, SKIN } from '../../pixel-art';
import { DEFAULT_RECIPE, sanitizeRecipe, type PixelRecipe } from '../../pixel-recipe';
import { chibiLookFromRecipe, defaultRecipeFor } from '../chibi-look';
import { CHAR } from '../scene-frame';

describe('chibiLookFromRecipe', () => {
  it('고양이 조합이면 cat 을 실어 보내고, 사람 조합에는 없다 (2026-11-15)', () => {
    const cat = { fur: 3, pattern: 'tuxedo', iris: 1 } as const;
    expect(chibiLookFromRecipe({ ...DEFAULT_RECIPE, cat }).cat).toEqual(cat);
    expect('cat' in chibiLookFromRecipe(DEFAULT_RECIPE)).toBe(false);
  });

  it('고른 피부색과 머리색을 그대로 쓴다', () => {
    for (let skin = 0; skin < SKIN.length; skin += 1) {
      for (let hairC = 0; hairC < HAIRC.length; hairC += 1) {
        const look = chibiLookFromRecipe({ ...DEFAULT_RECIPE, skin, hairC });
        expect(look.skin).toBe(SKIN[skin]);
        expect(look.hair).toBe(HAIRC[hairC]);
      }
    }
  });

  it('시안의 긴 머리와 짧은 머리 사각형을 재사용한다', () => {
    const long = chibiLookFromRecipe({ ...DEFAULT_RECIPE, hair: 'long-straight' });
    const short = chibiLookFromRecipe({ ...DEFAULT_RECIPE, hair: 'dandy' });
    expect(long.back).toBe(CHAR.a.back);
    expect(long.front).toBe(CHAR.a.front);
    expect(short.back).toBe(CHAR.b.back);
    expect(short.front).toBe(CHAR.b.front);
  });

  it('모든 머리 옵션이 유효한 사각형 실루엣에 연결된다', () => {
    for (const hair of HAIR_IDS) {
      const look = chibiLookFromRecipe({ ...DEFAULT_RECIPE, hair });
      for (const [y0, y1, x0, x1] of [...look.back, ...look.front]) {
        expect(y0).toBeGreaterThanOrEqual(0);
        expect(y1).toBeGreaterThanOrEqual(y0);
        expect(y1).toBeLessThan(17);
        expect(x0).toBeGreaterThanOrEqual(-2);
        expect(x1).toBeGreaterThanOrEqual(x0);
        expect(x1).toBeLessThan(20);
      }
    }
    const bald = chibiLookFromRecipe({ ...DEFAULT_RECIPE, hair: 'shaved' });
    const buzz = chibiLookFromRecipe({ ...DEFAULT_RECIPE, hair: 'buzz-cut' });
    const tied = chibiLookFromRecipe({ ...DEFAULT_RECIPE, hair: 'updo' });
    expect([...bald.back, ...bald.front]).toHaveLength(0);
    expect(buzz.front.length).toBeGreaterThan(0);
    expect(tied.front.some(([y0]) => y0 === 0)).toBe(true);
    expect(tied.front).not.toEqual(buzz.front);
  });

  it.each([
    ['tee-denim', '#3f5f96', '#f2f0ea'],
    ['hoodie-jogger', '#3a3a42', '#f2f0ea'],
    ['stripe-knit-slacks', '#34343c', '#1d1d22'],
    ['tee-overall', CLOTH[3], '#2a2a2e'],
    ['coach-wide', '#cdb796', '#1d1d22'],
    ['blazer-shirt-slacks', CLOTH[3], '#1d1d22'],
    ['varsity-black-jeans', '#23232a', '#f2f0ea'],
    ['belted-long-coat', '#23232a', '#3a2a22'],
    ['cardigan-shorts', SKIN[4], '#2a2a2e'],
    ['track-suit', CLOTH[3], '#f2f0ea'],
  ] as const)('%s 는 커스터마이저의 고정 바지색과 신발색을 쓴다', (outfit, leg, shoe) => {
    const look = chibiLookFromRecipe({ ...DEFAULT_RECIPE, outfit, cloth: 3, skin: 4 });
    expect(look.leg(15)).toBe(leg);
    expect(look.shoe).toBe(shoe);
  });

  it('모든 옷에 고른 메인 색이 남는다', () => {
    for (const outfit of OUTFIT_IDS) {
      for (let cloth = 0; cloth < CLOTH.length; cloth += 1) {
        const look = chibiLookFromRecipe({ ...DEFAULT_RECIPE, outfit, cloth });
        const colors = [];
        for (let y = 6; y <= 16; y += 1) {
          colors.push(look.sleeve(y), look.leg(y));
          for (let x = 6; x <= 11; x += 1) colors.push(look.torso(x, y));
        }
        expect(colors).toContain(CLOTH[cloth]);
      }
    }
  });

  it('짧은 소매와 반바지는 선택한 피부색을 쓴다', () => {
    for (const outfit of ['tee-denim', 'tee-overall'] as const) {
      expect(chibiLookFromRecipe({ ...DEFAULT_RECIPE, outfit, skin: 4 }).sleeve(12)).toBe(SKIN[4]);
    }
    const shorts = chibiLookFromRecipe({ ...DEFAULT_RECIPE, outfit: 'cardigan-shorts', skin: 4 });
    expect(shorts.leg(14)).toBe('#9a9478');
    expect(shorts.leg(15)).toBe(SKIN[4]);
    expect(shorts.leg(16)).toBe('#f2f0ea');
  });
});

describe('defaultRecipeFor', () => {
  it('공백과 대소문자, 정규화가 같은 이름은 같은 조합이다', () => {
    expect(defaultRecipeFor('  JuNe\n')).toEqual(defaultRecipeFor('june'));
    expect(defaultRecipeFor('\u0065\u0301')).toEqual(defaultRecipeFor('é'));
  });

  it.each([
    [
      'yunsoo',
      {
        skin: 0,
        hair: 'leaf-cut',
        hairC: 1,
        eye: 'soft',
        iris: 0,
        outfit: 'tee-denim',
        cloth: 3,
        tile: 5,
        blush: 0,
      },
    ],
    [
      'june',
      {
        skin: 4,
        hair: 'two-block-up',
        hairC: 3,
        eye: 'button',
        iris: 7,
        outfit: 'track-suit',
        cloth: 3,
        tile: 2,
        blush: 1,
      },
    ],
    [
      'u123456789abc',
      {
        skin: 0,
        hair: 'hush-cut',
        hairC: 1,
        eye: 'small',
        iris: 2,
        outfit: 'coach-wide',
        cloth: 2,
        tile: 3,
        blush: 1,
      },
    ],
    [
      '상원',
      {
        skin: 0,
        hair: 'ponytail',
        hairC: 5,
        eye: 'sharp',
        iris: 7,
        outfit: 'blazer-shirt-slacks',
        cloth: 1,
        tile: 2,
        blush: 0,
      },
    ],
  ] satisfies [string, PixelRecipe][])('고정 v1 풀의 %s 조합은 바뀌지 않는다', (name, expected) => {
    // Node crypto의 SHA-256으로 따로 계산한 값이라 옵션 추가로 재배정되면 실패한다.
    expect(defaultRecipeFor(name)).toEqual(expected);
  });

  it('기기 상태나 호출 순서에 의존하지 않고 유효한 레시피를 돌려준다', () => {
    const first = defaultRecipeFor('june');
    for (let i = 0; i < 100; i += 1) {
      const recipe = defaultRecipeFor(`u${i}`);
      expect(sanitizeRecipe(recipe)).toEqual(recipe);
      expect(chibiLookFromRecipe(recipe).skin).toBe(SKIN[recipe.skin]);
    }
    first.skin = 99;
    expect(defaultRecipeFor('june').skin).not.toBe(99);
  });
});
