import { create } from 'zustand';

import { norm } from './executor/normalize';
import { isOpen, type Suggestion, type SuggestionStatus } from './suggestion';

/**
 * 라임이 제안 스토어 — 분석기가 넣고 라임이 화면이 읽는다. 저장(DB)은 서비스가 이 스토어를 따라 한다.
 *
 * 규칙(설계 v1.8 1절 · 구현 계획 9-5):
 *   - 같은 id 는 한 번만 — 단, 거둬진(`withdrawn`) 것은 다시 열 수 있다(18시 → 19시 → 다시 18시).
 *   - 같은 약속(`planKey`)의 같은 종류 · 같은 시각 · 같은 장소 제안을 이미 닫았거나 저장했으면 다시 내지 않는다.
 *   - 같은 약속에 새 제안이 오면(시간이 바뀌었거나 겹침이 생김) 그 약속의 열린 제안은 거둔다(`withdrawn`).
 *   - 방마다 최근 것부터, 최대 `ROOM_LIMIT` 개만 들고 있는다.
 */

export const ROOM_LIMIT = 50;

interface AssistantState {
  byRoom: Record<string, Suggestion[]>;
  /** 넣었으면 true(화면에 보여 줄 것), 규칙으로 걸렀으면 false. */
  add(s: Suggestion): boolean;
  setStatus(roomId: string, id: string, status: SuggestionStatus): Suggestion | null;
  /** 약속이 취소됨 — 그 약속의 열린 제안을 거둔다. 바뀐 제안들을 돌려준다. */
  withdrawPlan(roomId: string, planKey: string): Suggestion[];
  /** 메시지가 지워짐 — 그 메시지를 근거로 한 제안을 뺀다. */
  removeByMessage(roomId: string, messageId: string): void;
  hydrateRoom(roomId: string, list: Suggestion[]): void;
  clearRoom(roomId: string): void;
  clearAll(): void;
}

const sameSlot = (a: Suggestion, b: Suggestion) =>
  a.planKey !== null &&
  a.planKey === b.planKey &&
  a.kind === b.kind &&
  (a.startAt ?? null) === (b.startAt ?? null) &&
  norm(a.place ?? '') === norm(b.place ?? '');

export const useAssistantStore = create<AssistantState>((set, get) => ({
  byRoom: {},

  add(s) {
    const all = get().byRoom[s.roomId] ?? [];
    const prior = all.find((x) => x.id === s.id);
    if (prior && prior.status !== 'withdrawn') return false;
    const list = prior ? all.filter((x) => x !== prior) : all;
    if (list.some((x) => sameSlot(x, s) && (x.status === 'dismissed' || x.status === 'accepted')))
      return false;
    const next = list.map((x) =>
      s.planKey !== null && x.planKey === s.planKey && isOpen(x)
        ? { ...x, status: 'withdrawn' as const }
        : x,
    );
    set({ byRoom: { ...get().byRoom, [s.roomId]: [s, ...next].slice(0, ROOM_LIMIT) } });
    return true;
  },

  setStatus(roomId, id, status) {
    let changed: Suggestion | null = null;
    const list = (get().byRoom[roomId] ?? []).map((x) => {
      if (x.id !== id) return x;
      changed = { ...x, status };
      return changed;
    });
    if (changed) set({ byRoom: { ...get().byRoom, [roomId]: list } });
    return changed;
  },

  withdrawPlan(roomId, planKey) {
    const changed: Suggestion[] = [];
    const list = (get().byRoom[roomId] ?? []).map((x) => {
      if (x.planKey !== planKey || !isOpen(x)) return x;
      const w = { ...x, status: 'withdrawn' as const };
      changed.push(w);
      return w;
    });
    if (changed.length > 0) set({ byRoom: { ...get().byRoom, [roomId]: list } });
    return changed;
  },

  removeByMessage(roomId, messageId) {
    const list = get().byRoom[roomId] ?? [];
    if (!list.some((x) => x.messageId === messageId)) return;
    set({ byRoom: { ...get().byRoom, [roomId]: list.filter((x) => x.messageId !== messageId) } });
  },

  hydrateRoom(roomId, list) {
    set({
      byRoom: {
        ...get().byRoom,
        [roomId]: [...list].sort((a, b) => b.createdAt - a.createdAt).slice(0, ROOM_LIMIT),
      },
    });
  },

  clearRoom(roomId) {
    const { [roomId]: _gone, ...rest } = get().byRoom;
    set({ byRoom: rest });
  },

  clearAll() {
    set({ byRoom: {} });
  },
}));

/** 방의 열린 제안 — 최근 것부터. 라임이 머리 위 “!” 개수 · 말풍선 차례. */
export function openSuggestions(
  state: Pick<AssistantState, 'byRoom'>,
  roomId: string,
): Suggestion[] {
  return (state.byRoom[roomId] ?? []).filter(isOpen);
}
