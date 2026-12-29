import { createHash } from 'crypto';

import {
  BLUSH,
  CLOTH,
  compose,
  EYE_IDS,
  EYES,
  GRID_HEIGHT,
  GRID_WIDTH,
  HAIR,
  HAIR_IDS,
  HAIRC,
  IRISC,
  OUTFIT_IDS,
  PRESETS,
  SKIN,
  TILE,
  type PixelLook,
} from '../pixel-art';
import { BLUSH_LABELS, EYE_LABELS, HAIR_LABELS, OUTFIT_LABELS } from '../pixel-labels';
import { DEFAULT_RECIPE } from '../pixel-recipe';

import golden from './pixel-art-golden.json';

/** 골든 해시는 시안의 JS 를 실제로 돌려 만든 격자에서 나왔다. 그림이 달라지면 여기서 걸린다. */
function hashOf(look: PixelLook, closed: boolean): string {
  return createHash('sha256')
    .update(JSON.stringify(compose(look, closed)))
    .digest('hex');
}

function goldenCases(): [string, PixelLook, boolean][] {
  const base = { ...DEFAULT_RECIPE };
  const cases: [string, PixelLook, boolean][] = [];
  const both = (key: string, look: PixelLook) => {
    cases.push([`${key}/open`, look, false], [`${key}/closed`, look, true]);
  };
  const open = (key: string, look: PixelLook) => cases.push([`${key}/open`, look, false]);
  HAIR_IDS.forEach((hair) => both(`hair/${hair}`, { ...base, hair }));
  EYE_IDS.forEach((eye) => both(`eye/${eye}`, { ...base, eye }));
  OUTFIT_IDS.forEach((outfit) => both(`outfit/${outfit}`, { ...base, outfit }));
  PRESETS.forEach((preset, i) => both(`preset/${i}`, preset));
  SKIN.forEach((_, skin) => open(`skin/${skin}`, { ...base, skin }));
  HAIRC.forEach((_, hairC) => open(`hairC/${hairC}`, { ...base, hairC }));
  CLOTH.forEach((_, cloth) => open(`cloth/${cloth}`, { ...base, cloth }));
  // 기본 눈(단추)은 눈동자 색을 안 써서 색이 보이는 눈으로 확인한다.
  IRISC.forEach((_, iris) => open(`iris/${iris}`, { ...base, eye: 'soft', iris }));
  BLUSH.forEach((_, blush) => open(`blush/${blush}`, { ...base, blush }));
  return cases;
}

describe('pixel-art', () => {
  const expected: Record<string, string> = golden;

  it('골든 목록이 모든 옵션을 덮는다', () => {
    expect(
      goldenCases()
        .map(([key]) => key)
        .sort(),
    ).toEqual(Object.keys(expected).sort());
  });

  it.each(goldenCases())('%s 가 시안과 칸 단위로 같다', (key, look, closed) => {
    expect(hashOf(look, closed)).toBe(expected[key]);
  });

  it('격자 크기가 시안과 같다', () => {
    const grid = compose(DEFAULT_RECIPE);
    expect(grid).toHaveLength(GRID_HEIGHT);
    expect(grid.every((row) => row.length === GRID_WIDTH)).toBe(true);
  });

  // compose 는 바탕색을 읽지 않아 골든 해시가 잡지 못한다. 시안 값을 그대로 적어 둔다.
  it('바탕색과 추천 조합의 바탕이 시안과 같다', () => {
    expect(TILE).toEqual(['#b5b0d6', '#dcf563', '#c98f73', '#9fd7c4', '#f3ead7', '#f4b6c8']);
    expect(PRESETS.map((preset) => preset.tile)).toEqual([4, 0, 4, 5, 3, 1, 2, 0]);
  });

  it('저장되는 id 는 ASCII 이고 화면 이름은 모두 있다', () => {
    const ascii = /^[a-z0-9-]+$/;
    for (const [ids, labels] of [
      [HAIR_IDS, HAIR_LABELS],
      [EYE_IDS, EYE_LABELS],
      [OUTFIT_IDS, OUTFIT_LABELS],
    ] as const) {
      for (const id of ids) {
        expect(id).toMatch(ascii);
        expect(labels[id as keyof typeof labels]).toEqual({
          en: expect.any(String),
          ko: expect.stringMatching(/[가-힣]/),
        });
      }
    }
    expect(BLUSH_LABELS).toHaveLength(BLUSH.length);
    expect(Object.keys(HAIR)).toEqual(['feminine', 'masculine', 'unisex']);
  });

  describe('추가한 눈매', () => {
    const added = ['big', 'droopy', 'cat', 'smile', 'lashes'] as const;
    const openCells = (id: (typeof added)[number]) =>
      EYES[id].open.flatMap(([y, row]) =>
        [...row].flatMap((ch, x) => (ch === '.' ? [] : [{ x, y, ch }])),
      );

    it('기존 다섯 뒤에만 붙어서 저장된 조합의 순서가 그대로다', () => {
      expect(EYE_IDS).toEqual(['soft', 'sharp', 'sleepy', 'button', 'small', ...added]);
    });

    it('한글 이름이 약속한 대로다', () => {
      expect(added.map((id) => EYE_LABELS[id].ko)).toEqual([
        '큰 눈',
        '처진 눈',
        '고양이 눈',
        '웃는 눈',
        '속눈썹 눈',
      ]);
    });

    it.each(added)('%s 는 기존 눈과 같은 줄 형식과 색 문자를 쓴다', (id) => {
      const eye = EYES[id];
      for (const row of [eye.brow[1], eye.closed, ...eye.open.map(([, r]) => r)]) {
        expect(row).toHaveLength(12);
      }
      expect(eye.brow[1]).toMatch(/^[.B]+$/);
      expect(eye.closed).toMatch(/^[.lk]*[lk][.lk]*$/);
      for (const { x, y, ch } of openCells(id)) {
        expect('lkWeid').toContain(ch);
        expect([x >= 6 && x <= 10, y >= 7 && y <= 9]).toEqual([true, true]);
      }
    });

    it.each(added)('%s 의 눈동자 표시가 그림과 맞는다', (id) => {
      const usesIris = openCells(id).some(({ ch }) => ch === 'e' || ch === 'i');
      expect(usesIris).toBe(EYES[id].iris);
    });

    it.each(added)('%s 의 뜬 눈과 감은 눈이 다르게 그려진다', (id) => {
      const look = { ...DEFAULT_RECIPE, eye: id };
      expect(compose(look, false)).not.toEqual(compose(look, true));
    });
  });
});
