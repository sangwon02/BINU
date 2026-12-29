/**
 * 게임 버벅임 고침 (2026-11-13) — 그리기 틈 · 점수 글자 경로 · 하는 동안 마스티콘 시계 멈춤.
 * 규칙 · 시드 · 그림은 그대로다.
 */
import { act, renderHook } from '@testing-library/react-native';

import { setMasticonClockPaused, useMasticonFrame } from '@/features/chats/veil-masticon';
import { MASTICON_ART } from '@/features/chats/veil-masticon-art';
import { pixelTextPath } from '@/features/games/components/pixel-text';
import { createDrawPace } from '@/features/games/draw-pace';

/** `hz` 화면에서 `ms` 동안 그린 시각들. `late` 번째 화면은 한 장 늦게 온다. */
function drawTimes(hz: number, ms: number, late: number[] = []): number[] {
  const due = createDrawPace(12);
  const out: number[] = [];
  let now = 0;
  let last: number | null = null;
  for (let i = 0; now < ms; i += 1) {
    now += (1000 / hz) * (late.includes(i) ? 2 : 1);
    if (due(now, last === null ? null : now - last)) out.push(now);
    last = now;
  }
  return out;
}
const gaps = (times: number[]) => times.slice(1).map((t, i) => t - times[i]!);

describe('draw-pace — 그리는 틈을 고르게', () => {
  it('60Hz 화면은 한 장도 빼지 않는다(JS 가 한 번 늦어도)', () => {
    expect(drawTimes(60, 2000)).toHaveLength(Math.round((2000 / 1000) * 60));
    const withLate = drawTimes(60, 2000, [30, 31, 60]);
    // 늦은 장만큼만 줄고, 그 뒤로도 화면마다 그린다
    expect(gaps(withLate).filter((g) => g < 16)).toHaveLength(0);
    expect(withLate.length).toBeGreaterThanOrEqual(115);
  });

  it('120Hz 화면은 초당 60장 안팎으로, 틈이 섞이지 않는다', () => {
    const settled = gaps(drawTimes(120, 3000)).slice(20);
    expect(Math.min(...settled)).toBeCloseTo(1000 / 60, 1);
    expect(Math.max(...settled)).toBeCloseTo(1000 / 60, 1);
  });

  it('90Hz 화면도 틈이 고르다 — JS 콜백이 몇 ms 흔들려도 섞이지 않는다', () => {
    const settled = gaps(drawTimes(90, 3000)).slice(20);
    expect(Math.max(...settled) - Math.min(...settled)).toBeLessThan(0.01);
    // 콜백 시각이 0 · 3ms 로 번갈아 늦는 경우 — 한 장 걸러 그리기가 유지된다(11ms 틈이 끼지 않는다)
    const due = createDrawPace(12);
    const drawn: number[] = [];
    let last: number | null = null;
    for (let i = 0; i < 300; i += 1) {
      const now = (i * 1000) / 90 + (i % 3 === 0 ? 3 : 0);
      if (due(now, last === null ? null : now - last)) drawn.push(now);
      last = now;
    }
    expect(Math.min(...gaps(drawn).slice(20))).toBeGreaterThan(16);
  });
});

describe('pixelTextPath — 점수 글자 경로', () => {
  it('글자마다 4칸씩 옮겨 3×5 칸 블록을 찍는다', () => {
    // '1' = ['.#.', '##.', '.#.', '.#.', '###'] → 8칸, 둘째 글자는 x 가 4 만큼 뒤
    const one = pixelTextPath('1');
    expect(one.split('M').length - 1).toBe(8);
    expect(one.startsWith('M1,0h1v1h-1z')).toBe(true);
    expect(pixelTextPath('11').slice(one.length).startsWith('M5,0h1v1h-1z')).toBe(true);
    expect(pixelTextPath('a')).toBe(pixelTextPath('A'));
    expect(pixelTextPath('?')).toBe('');
  });
});

describe('마스티콘 시계 — 게임을 하는 동안 멈춘다', () => {
  it('멈추면 박자가 가지 않고, 풀면 멈춘 장에서 이어 간다', async () => {
    jest.useFakeTimers();
    try {
      const seq = MASTICON_ART.lime.sequence;
      const { result } = await renderHook(() => useMasticonFrame('lime'));
      const first = result.current;
      await act(async () => {
        setMasticonClockPaused(true);
        jest.advanceTimersByTime(1100 * 5);
      });
      expect(result.current).toBe(first);
      await act(async () => {
        setMasticonClockPaused(false);
        jest.advanceTimersByTime(1100);
      });
      // 새 파일이라 시계는 첫 장(0)에서 시작한다 — 풀고 한 박자 뒤에는 순서의 둘째 장.
      expect(first).toBe(seq[0]);
      expect(result.current).toBe(seq[1]);
    } finally {
      setMasticonClockPaused(false);
      jest.useRealTimers();
    }
  });
});
