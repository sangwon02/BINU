import { create } from 'zustand';

import { clearDraftHandoffs } from '../send/draft-handoff';

/**
 * 방마다 이미 알린 것(걸린 것의 열쇠) — 메모리만. 같은 방의 같은 카드는 그 뒤로 안내만 하고 진동하지 않는다
 * (제안서 §5). 감지 기록은 저장하지 않으므로 앱을 다시 켜거나 로그아웃하면 처음부터다.
 */

interface PolicySessionState {
  /** 방 열쇠(`chatRowKey`) → 알린 열쇠들. */
  seen: Record<string, readonly string[]>;
  markSeen(roomKey: string, keys: readonly string[]): void;
  seenSet(roomKey: string): ReadonlySet<string>;
  reset(): void;
}

const NONE: ReadonlySet<string> = new Set();

export const usePolicySessionStore = create<PolicySessionState>((set, get) => ({
  seen: {},
  markSeen: (roomKey, keys) => {
    const before = get().seen[roomKey] ?? [];
    const added = keys.filter((k) => !before.includes(k));
    if (added.length === 0) return;
    set((s) => ({ seen: { ...s.seen, [roomKey]: [...before, ...added] } }));
  },
  seenSet: (roomKey) => {
    const keys = get().seen[roomKey];
    return keys === undefined ? NONE : new Set(keys);
  },
  reset: () => set({ seen: {} }),
}));

/** 로그아웃 · 전체 삭제 — 알린 목록과 넘기던 초안을 비운다. */
export function resetPolicyRuntime(): void {
  usePolicySessionStore.getState().reset();
  clearDraftHandoffs();
}
