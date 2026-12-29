import { useSyncExternalStore } from 'react';

import { createRecentIdStore } from '@/lib/recent-ids';

/**
 * 내가 이미 도전한 도전장(cid) — 받은 도전은 **한 번**만 한다("누가 이겼나 한 번 겨루기"). 카드의
 * [도전하기] 를 결과를 보낸 뒤에는 숨긴다. 폰에만 둔다(최근 200개) — 서버는 게임을 모른다.
 */
const store = createRecentIdStore({ mmkvId: 'binu.games', key: 'answered', limit: 200 });

let answered: readonly string[] = store.load();
const listeners = new Set<() => void>();

export function markAnswered(cid: string): void {
  if (answered.includes(cid)) return;
  answered = [cid, ...answered].slice(0, 200);
  store.save(answered);
  listeners.forEach((l) => l());
}

export function useAnswered(cid: string): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => answered.includes(cid),
  );
}
