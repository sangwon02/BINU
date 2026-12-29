import { gridToPaths, lookKey, snapCell } from '../pixel-paths';
import { DEFAULT_RECIPE } from '../pixel-recipe';

describe('gridToPaths', () => {
  it('같은 줄에서 이어진 같은 색은 사각형 하나로 합치고, 색마다 Path 하나다', () => {
    const paths = gridToPaths([
      ['#a', '#a', null, '#b'],
      ['#a', null, null, '#a'],
    ]);
    expect(paths).toEqual([
      { color: '#a', d: 'M0 0h2v1h-2zM0 1h1v1h-1zM3 1h1v1h-1z' },
      { color: '#b', d: 'M3 0h1v1h-1z' },
    ]);
  });
});

describe('snapCell', () => {
  it('기기 픽셀의 배수로 내린다', () => {
    expect(snapCell(6.04, 2.625)).toBeCloseTo(15 / 2.625, 10);
    expect(snapCell(3.3, 2)).toBe(3);
  });

  it('아주 작아도 0 이 되지 않는다', () => {
    expect(snapCell(0, 3)).toBeCloseTo(1 / 3, 10);
  });
});

describe('lookKey', () => {
  it('blush 가 없으면 기본 블러셔(1)와 같다', () => {
    const { blush: _blush, ...withoutBlush } = DEFAULT_RECIPE;
    expect(lookKey(withoutBlush)).toBe(lookKey({ ...withoutBlush, blush: 1 }));
  });

  it('사람 키는 예전과 같고, 고양이는 털 · 무늬 · 눈 색이 다르면 다른 키다 (2026-11-15)', () => {
    const human = lookKey(DEFAULT_RECIPE);
    expect(human).toBe('1|bob|1|button|0|tee-overall|1|0|1');
    const cat = { fur: 0, pattern: 'tabby-white' as const, iris: 0 };
    expect(lookKey({ ...DEFAULT_RECIPE, cat })).toBe(`${human}|cat:0:tabby-white:0`);
    const keys = [
      cat,
      { ...cat, fur: 1 },
      { ...cat, pattern: 'solid' as const },
      { ...cat, iris: 2 },
    ].map((c) => lookKey({ ...DEFAULT_RECIPE, cat: c }));
    expect(new Set([human, ...keys]).size).toBe(5);
  });
});
