import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

/** 앞에 있나 — 막 켜질 때의 'unknown' 은 앞으로 본다(뒤 · 비활성만 아니면). */
export function isAppForeground(state: string | null | undefined): boolean {
  return state !== 'background' && state !== 'inactive';
}

/** 앱이 앞에 있는가 — `AppState` 를 구독한다. */
export function useAppForeground(): boolean {
  const [foreground, setForeground] = useState(() => isAppForeground(AppState.currentState));
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => setForeground(isAppForeground(next)));
    return () => sub.remove();
  }, []);
  return foreground;
}
