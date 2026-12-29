/**
 * 이번 화면에 그릴 차례인가 (2026-11-13).
 *
 * 걸음은 초당 25번이라 초당 60장이면 이미 매끄럽다. 화면 틈의 이동 평균이 `minDrawMs` 보다 짧은 빠른
 * 화면(90 · 120Hz)에서는 화면마다 그리면 JS 와 UI 스레드 일이 늘기만 하므로 한 장 걸러 그린다(120Hz 는
 * 초당 60장, 90Hz 는 45장). 걸음이 찼다고 바로 그리지는 않는다 — 그러면 그리는 틈이 8ms · 16ms 로 섞여
 * 떨린다. 건너뛰는 기준은 화면 틈의 1.5배라, JS 콜백이 몇 ms 늦게 와도 틈이 다시 섞이지 않는다.
 * 60Hz 화면(틈 16.7ms)은 평균이 `minDrawMs` 보다 길어, JS 가 조금 늦어도 한 장도 빼지 않는다.
 */
export function createDrawPace(minDrawMs: number) {
  let avgDt = 1000 / 60;
  let lastDraw = -Infinity;
  /** `dt` 는 직전 화면에서 흐른 시간(ms) — 첫 화면은 null. */
  return (now: number, dt: number | null): boolean => {
    if (dt !== null) avgDt += (Math.min(dt, 50) - avgDt) / 8;
    if (avgDt < minDrawMs && now - lastDraw < avgDt * 1.5) return false;
    lastDraw = now;
    return true;
  };
}
