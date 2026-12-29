import { AppState } from 'react-native';

import {
  initKAuthorBackgroundFlush,
  useKeyFlushReturns,
} from '@/features/module/option-b/k-author-background-flush';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';

it('keeps flushing every 30 s in the background and tells open rooms on return', () => {
  jest.useFakeTimers();
  let change: (next: string) => void = () => undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _e: string,
    fn: (next: string) => void,
  ) => {
    change = fn;
    return { remove: jest.fn() };
  }) as never);
  const flushAll = jest.spyOn(useKAuthorSessionStore.getState(), 'flushAll');
  const stop = initKAuthorBackgroundFlush();
  change('background');
  jest.advanceTimersByTime(29_000);
  change('active'); // 잠깐 나갔다 왔다 — 비우지 않았으니 방도 다시 얻지 않는다
  expect(flushAll).not.toHaveBeenCalled();
  expect(useKeyFlushReturns.getState().count).toBe(0);
  change('background');
  jest.advanceTimersByTime(60_000);
  expect(flushAll).toHaveBeenCalledTimes(2);
  expect(useKeyFlushReturns.getState().count).toBe(0); // 뒤에서는 아직
  change('active');
  expect(useKeyFlushReturns.getState().count).toBe(1);
  jest.advanceTimersByTime(60_000);
  expect(flushAll).toHaveBeenCalledTimes(2);
  stop();
  jest.useRealTimers();
});
