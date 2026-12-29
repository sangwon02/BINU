import { useEffect, useState } from 'react';

/**
 * 렌더에 쓰는 "지금" — `Date.now()` 를 렌더 중에 부르면 React Compiler 의 순수성 규칙
 * (react-hooks/purity)에 걸리고, 다시 그릴 때마다 값이 흔들린다. 상태로 들고 있다가
 * `intervalMs` 마다 한 번씩만 바꾼다. 일정 표기(오늘/내일 · 지난 일정 거르기)는 분 단위면 충분하다.
 */
export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
