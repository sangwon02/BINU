import { STICKER_ART, STICKER_ART_GRID } from '@/features/stickers/sticker-art';
import { applyPose, rowsPath } from '@/features/stickers/sticker-art-pose';

const nervous = STICKER_ART['pink/nervous']!;

describe('sticker-art — 그림을 칸으로', () => {
  it('12장 모두 80×80, 배경은 투명(테두리에 검은 칸이 없다)', () => {
    expect(Object.keys(STICKER_ART)).toHaveLength(12);
    for (const art of Object.values(STICKER_ART)) {
      expect(art.body).toHaveLength(STICKER_ART_GRID);
      for (const row of art.body) expect(row).toHaveLength(STICKER_ART_GRID);
      // 바깥과 이어진 검정은 모두 투명(.)이어야 한다 — 첫 줄 · 마지막 줄에 'k' 가 없다.
      expect(art.body[0]).not.toContain('k');
      expect(art.body[STICKER_ART_GRID - 1]).not.toContain('k');
    }
  });
});

describe('applyPose', () => {
  it('포즈가 없으면 원래 그림', () => {
    const f = applyPose(nervous, undefined);
    expect(f.fill.join('')).toBe(nervous.body.join('').replace(/k/g, '.'));
    expect(f.parts).toHaveLength(nervous.parts.length);
  });

  it('장식을 옮기고 숨긴다', () => {
    const f = applyPose(nervous, { parts: { 0: { dy: 2 }, 1: { hidden: true } } });
    expect(f.parts).toHaveLength(nervous.parts.length - 1);
    expect(f.parts[0]!.y).toBe(nervous.parts[0]!.y + 2);
  });

  it('눈 감기 — 검은 칸이 줄고, 아래쪽 선만 남는다', () => {
    const count = (rows: readonly string[]) => rows.join('').split('#').length - 1;
    const open = applyPose(nervous, undefined);
    const closed = applyPose(nervous, { holes: { 0: 'closed', 1: 'closed' } });
    expect(count(closed.dark)).toBeLessThan(count(open.dark));
    expect(count(closed.dark)).toBeGreaterThan(0);
  });

  it('사각형 안의 몸을 옮기면 원래 자리는 비고 새 자리에 선다', () => {
    const art = STICKER_ART['octopus/hello']!;
    const moved = applyPose(art, { moves: [{ x: 0, y: 56, w: 26, h: 24, dy: -5 }] });
    expect(moved.fill.join('')).not.toBe(applyPose(art, undefined).fill.join(''));
  });

  it('칸 줄을 SVG path 로 — 이어진 칸은 사각형 하나', () => {
    expect(rowsPath(['.##.'])).toBe('M1,0h2v1h-2z');
    expect(rowsPath(['#'], 3, 4)).toBe('M3,4h1v1h-1z');
  });
});
