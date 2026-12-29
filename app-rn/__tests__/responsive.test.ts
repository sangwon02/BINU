import { createResponsive, DESIGN_FRAME } from '@/theme/responsive';

describe('createResponsive', () => {
  it('keeps mockup values unchanged on the design frame', () => {
    const r = createResponsive(DESIGN_FRAME.width, DESIGN_FRAME.height);
    expect(r.scale(25)).toBe(25);
    expect(r.verticalScale(241)).toBe(241);
    expect(r.moderateScale(18)).toBe(18);
  });

  it('shrinks proportionally on a narrower Android screen (S22 Ultra 384dp)', () => {
    const r = createResponsive(384, 824);
    expect(r.scale(20)).toBe(19.5);
    expect(r.verticalScale(40)).toBe(38.5);
  });

  it('applies only part of the width ratio with moderateScale', () => {
    const r = createResponsive(DESIGN_FRAME.width * 1.2, DESIGN_FRAME.height);
    expect(r.scale(20)).toBe(24);
    expect(r.moderateScale(20)).toBe(22);
    expect(r.moderateScale(20, 0)).toBe(20);
  });

  it('clamps extreme screens so text does not blow up or collapse', () => {
    expect(createResponsive(DESIGN_FRAME.width * 3, DESIGN_FRAME.height).scale(20)).toBe(25);
    expect(createResponsive(DESIGN_FRAME.width / 3, DESIGN_FRAME.height).scale(20)).toBe(16);
  });
});
