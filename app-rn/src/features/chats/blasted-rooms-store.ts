import { create } from 'zustand';

/**
 * **폭파된 방 표식(tombstone).**
 *
 * ## 왜 필요한가
 *
 * 방장이 방을 폭파하면 상대 기기는 `room_blast` 를 받아 로컬을 전부 지운다
 * (`app-blast-handler` → `purgeSecretRoomLocal`). 그런데 **화면은 그대로 둔다** —
 * 상대가 그 방을 열어 놓고 있었다면, 방이 텅 빈 채로 남아 있고 아무 안내도 없다.
 * 뭔가 보내려고 하면 그제야 "상대를 확인하지 못했어요" 같은 오류가 뜬다.
 *
 * 앱 전역 핸들러는 화면을 옮길 수 없다 — `_layout` 에 마운트돼 있어 어느 방이 열려
 * 있는지 모르고, expo-router 를 그 자리에서 부르는 것도 규율에 어긋난다. 그래서
 * **표식만 남기고 방 화면이 스스로 나간다.** 방이 자기 id 를 아는 유일한 주체다.
 *
 * ## 왜 스토어인가 (콜백이 아니라)
 *
 * 신호는 방 화면이 **열려 있지 않을 때도** 온다. 그때 표식을 남겨 두면, 그 방으로
 * 들어가려는 순간에도 즉시 되나올 수 있다. 콜백 등록 방식이면 그 창을 놓친다.
 *
 * ## 왜 메모리에만 두는가
 *
 * 디스크에 남기면 **방 id 가 암호화 안 된 곳에 남는 첫 사례**가 된다
 * (`system-notice-store` 와 같은 판단). 앱을 다시 켜면 표식이 사라지지만, 그때는
 * 로컬 데이터가 이미 지워져 있어 방이 목록에 서지 않으므로 들어갈 일이 없다.
 */

/** 한 번에 기억할 최대 개수. 넘으면 오래된 것부터 버린다. */
const MAX_TOMBSTONES = 50;

interface BlastedRoomsState {
  /** 폭파된 방 id → 표식이 생긴 시각(ms). 순서 유지를 위해 Map 을 쓴다. */
  rooms: Map<string, number>;
  /** 표식을 남긴다. 같은 방을 여러 번 받아도 무해하다(멱등). */
  mark: (roomId: string, at?: number) => void;
  /** 이 방이 폭파됐는가. */
  isBlasted: (roomId: string) => boolean;
  /**
   * 표식을 지운다 — 방 화면이 **나간 뒤** 부른다.
   *
   * 안 지우면 같은 상대와 방을 새로 만들었을 때(비밀 1:1 은 방 id 가 방장·상대에서
   * 결정적으로 파생되므로 **같은 id 가 다시 나온다**) 새 방이 열리자마자 다시
   * 튕겨 나간다.
   */
  clear: (roomId: string) => void;
  /** 테스트 격리용. */
  reset: () => void;
}

export const useBlastedRoomsStore = create<BlastedRoomsState>((set, get) => ({
  rooms: new Map(),

  mark: (roomId, at) => {
    if (roomId === '') return;
    const next = new Map(get().rooms);
    next.set(roomId, at ?? Date.now());
    while (next.size > MAX_TOMBSTONES) {
      const oldest = next.keys().next();
      if (oldest.done === true) break;
      next.delete(oldest.value);
    }
    set({ rooms: next });
  },

  isBlasted: (roomId) => get().rooms.has(roomId),

  clear: (roomId) => {
    if (!get().rooms.has(roomId)) return;
    const next = new Map(get().rooms);
    next.delete(roomId);
    set({ rooms: next });
  },

  reset: () => set({ rooms: new Map() }),
}));
