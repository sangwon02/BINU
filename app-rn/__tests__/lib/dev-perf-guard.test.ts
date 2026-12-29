/**
 * 개발 빌드 전용 — React 컴포넌트 성능 기록(`​` 이름)만 버린다 (2026-10-22 · 25분에 65만~110만
 * 건이 쌓여 앱 메모리가 2~3.5GB 가 되던 것).
 */

import { installDevPerfGuard } from '@/lib/dev-perf-guard';

describe('installDevPerfGuard', () => {
  it('React 의 컴포넌트 기록은 버리고, 직접 남기는 측정은 그대로 넘긴다', () => {
    const measure = jest.fn((..._args: unknown[]) => 'entry');
    const perf = { measure };
    expect(installDevPerfGuard(perf, true)).toBe(true);
    expect(perf.measure('​View', { start: 1 })).toBeUndefined();
    expect(perf.measure('open-room', { start: 1 })).toBe('entry');
    expect(measure).toHaveBeenCalledTimes(1);
    expect(measure).toHaveBeenCalledWith('open-room', { start: 1 });
  });

  it('릴리스 빌드에서는 아무것도 바꾸지 않는다 · 두 번 씌우지 않는다', () => {
    const measure = jest.fn((..._args: unknown[]) => undefined);
    const perf = { measure };
    expect(installDevPerfGuard(perf, false)).toBe(false);
    expect(perf.measure).toBe(measure);
    installDevPerfGuard(perf, true);
    const wrapped = perf.measure;
    installDevPerfGuard(perf, true);
    expect(perf.measure).toBe(wrapped);
  });
});
