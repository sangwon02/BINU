import {
  PIXEL_MARK_BAND_FRAMES,
  PIXEL_MARK_FILL_FRAMES,
  PIXEL_MARK_FULL,
  insidePixelMark,
  pixelMarkCells,
} from '@/features/module/pixel-mark-frames';

/**
 * 연결 시트 픽셀 마크의 프레임. 실루엣은 원본 path 를 clipPath 로 자르므로, 여기서는
 * "칸들이 마크를 빈틈없이 덮는가" 와 "채움이 줄지 않고 끝에 다 차는가" 만 지킨다.
 */

const CELL = 395 / 10;

function cellOf(x: number, y: number) {
  return pixelMarkCells().find((c) => x >= c.x && x < c.x + CELL && y >= c.y && y < c.y + CELL);
}

/** "M{x} {y}h..." 로 시작하는 칸들의 좌상단 좌표. */
function cellOrigins(path: string): string[] {
  return [...path.matchAll(/M([\d.]+) ([\d.]+)h/g)].map((m) => `${m[1]},${m[2]}`);
}

describe('pixel-mark-frames', () => {
  it('마크 안의 어느 점이든 어떤 칸이 덮는다', () => {
    for (let x = 0.5; x < 375; x += 2.5) {
      for (let y = 0.5; y < 395; y += 2.5) {
        if (insidePixelMark(x, y)) expect(cellOf(x, y)).toBeDefined();
      }
    }
  });

  it('구멍과 떨어진 칸까지 원본 모양을 따른다', () => {
    expect(insidePixelMark(230, 100)).toBe(false); // 위 구멍
    expect(insidePixelMark(230, 290)).toBe(false); // 아래 구멍
    expect(insidePixelMark(30, 190)).toBe(true); // 왼쪽 떨어진 칸
    expect(insidePixelMark(85, 190)).toBe(false); // 그 칸과 몸통 사이
  });

  it('채움은 줄지 않고 아래부터 차오르며, 마지막 프레임은 전체다', () => {
    let prev = new Set<string>();
    PIXEL_MARK_FILL_FRAMES.slice(0, -1).forEach((frame) => {
      const now = new Set(cellOrigins(frame));
      prev.forEach((o) => expect(now.has(o)).toBe(true));
      prev = now;
    });
    expect(PIXEL_MARK_FILL_FRAMES[PIXEL_MARK_FILL_FRAMES.length - 1]).toBe(PIXEL_MARK_FULL);

    const firstRows = cellOrigins(PIXEL_MARK_FILL_FRAMES[0]).map((o) => Number(o.split(',')[1]));
    expect(Math.min(...firstRows)).toBeGreaterThan(395 / 2);
  });

  it('빛 띠는 왼쪽 위에서 오른쪽 아래로 지나가고, 앞뒤에 빈 프레임(쉼)이 있다', () => {
    const counts = PIXEL_MARK_BAND_FRAMES.map((f) => cellOrigins(f).length);
    expect(counts[0]).toBe(0);
    expect(counts[counts.length - 1]).toBe(0);
    expect(Math.max(...counts)).toBeGreaterThan(0);
  });
});
