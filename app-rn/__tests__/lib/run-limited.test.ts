/**
 * 단톡 fan-out 을 멤버 몇 명씩 동시에 (2026-10-22) — 한 통에 서버 왕복이 멤버 수만큼 줄줄이 일어나
 * 활발한 단톡에서 "보내는 중" 이 길던 것.
 */

import { forEachLimited } from '@/lib/run-limited';

describe('forEachLimited', () => {
  it('동시에 limit 개까지만 돌리고, 전부 처리한 뒤 돌아온다', async () => {
    let running = 0;
    let peak = 0;
    const done: number[] = [];
    await forEachLimited([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      done.push(n);
      running -= 1;
    });
    expect(peak).toBe(3);
    expect([...done].sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('앞에서부터 차례로 시작한다 · 빈 목록은 바로 끝난다', async () => {
    const started: number[] = [];
    await forEachLimited(['a', 'b', 'c'], 2, async (_x, i) => {
      started.push(i);
    });
    expect(started).toEqual([0, 1, 2]);
    await expect(forEachLimited([], 4, async () => undefined)).resolves.toBeUndefined();
  });
});
