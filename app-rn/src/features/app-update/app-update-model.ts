/**
 * 새 버전 안내 (2026-12-01) — 서버 `/app/version` 의 숫자와 이 앱 버전을 비교한다.
 * min 보다 낮으면 닫을 수 없는 안내, latest 보다 낮으면 "나중에" 가 있는 안내.
 */

export interface VersionInfo {
  latest: string | null;
  min: string | null;
}

export type UpdateNeed = 'none' | 'optional' | 'required';

/** "1.0.10" > "1.0.9" — 점으로 나눈 숫자끼리. 빈 자리는 0. */
export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const y = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function updateNeed(current: string | null, info: VersionInfo | null): UpdateNeed {
  if (current === null || info === null) return 'none';
  if (info.min !== null && compareVersions(current, info.min) < 0) return 'required';
  if (info.latest !== null && compareVersions(current, info.latest) < 0) return 'optional';
  return 'none';
}
