/**
 * 개발 빌드 전용 — React 의 컴포넌트 성능 기록이 끝없이 쌓이는 것을 막는다 (2026-10-22).
 *
 * React 19 개발 모드는 컴포넌트가 그려질 때마다 `performance.measure('​<이름>', …)` 를 남기고
 * (`ReactFabric-dev.js` 의 component track), RN 은 그 기록을 버리지 않는다. 5대 QA 중 25분 만에
 * 65만~110만 건이 쌓여 앱 메모리가 2~3.5GB 가 됐고, 안드로이드 에뮬은 메모리 부족으로 앱이 강제
 * 종료됐다 — 눈에 띄게 느렸던 개발 빌드 안드로이드의 큰 몫이다. 이름이 `​` 로 시작하는 기록만
 * 버리고 나머지(직접 남기는 측정)는 그대로 둔다. 릴리스 빌드는 React 가 이 기록을 남기지 않으므로
 * 아무것도 하지 않는다.
 */

const REACT_TRACK_PREFIX = '​';

interface GuardablePerformance {
  measure: (name: string, ...rest: unknown[]) => unknown;
  __binuDevPerfGuard?: true;
}

export function installDevPerfGuard(
  perf: GuardablePerformance | undefined = globalThis.performance as unknown as
    | GuardablePerformance
    | undefined,
  dev: boolean = typeof __DEV__ !== 'undefined' && __DEV__,
): boolean {
  if (!dev || perf === undefined || typeof perf.measure !== 'function') return false;
  if (perf.__binuDevPerfGuard === true) return true;
  const measure = perf.measure.bind(perf);
  perf.measure = (name: string, ...rest: unknown[]) =>
    typeof name === 'string' && name.startsWith(REACT_TRACK_PREFIX)
      ? undefined
      : measure(name, ...rest);
  perf.__binuDevPerfGuard = true;
  return true;
}
