import { dsColor, dsColumnWidth, dsGrid, dsType } from '@/theme/design-system';
import { figmaNeutral, redesignColors } from '@/theme/redesign';

describe('design system tokens', () => {
  it('keeps the neutral scale identical to the values read from Figma', () => {
    const { n0: _white, ...rest } = dsColor.neutral;
    expect(rest).toEqual(figmaNeutral);
  });

  it('uses the redesign lime as Primary 300', () => {
    expect(dsColor.primary.p300).toBe(redesignColors.lime);
  });

  it('gives Korean and English the same scale slots', () => {
    expect(Object.keys(dsType.en)).toEqual(Object.keys(dsType.ko));
  });

  it('applies 140% line height and -2% tracking at 14px and below', () => {
    expect(dsType.ko.display38).toMatchObject({
      fontSize: 38,
      lineHeight: 38 * 1.4,
      letterSpacing: 0,
    });
    expect(dsType.ko.bodyRegular14.letterSpacing).toBeCloseTo(-0.28);
    expect(dsType.ko.captionRegular10.letterSpacing).toBeCloseTo(-0.2);
  });

  it('fills the frame width exactly with columns, margins and gutters', () => {
    const w = dsGrid.frame.width;
    for (const n of [2, 3] as const) {
      const col = dsColumnWidth(n, w);
      expect(col * n + dsGrid.gutter * (n - 1) + dsGrid.margin * 2).toBeCloseTo(w);
    }
    expect(dsColumnWidth(2, 402)).toBe(175);
  });
});
