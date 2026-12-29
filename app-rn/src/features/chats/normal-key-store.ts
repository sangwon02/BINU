import { create } from 'zustand';

/**
 * 일반채팅 E2E 방키 저장소 — 대화당 **단일 공유 방키**(발신자 무관 동일 32B AES 키).
 *
 * 비밀채팅의 `useModuleStore.senderRoomKeys`(하드웨어 모듈 게이팅 + per-sender K_A/K_B)와
 * **의도적으로 분리**한다:
 *   • 일반채팅은 "항상 열람 가능"이어야 하므로 module_off / context-gate 와이프가 이 키를
 *     건드리면 안 된다. 별도 store 라 그 신호들과 무관.
 *   • 키가 발신자별이 아니라 대화당 하나 → 맵 키는 `conversationId` 뿐(senderKeyId 아님).
 *
 * CLAUDE.md §5 규율 상속: 32B 평문 키는 **비영속 메모리 슬라이스**에만 살고, 교체·삭제
 * 시점에 반드시 `.fill(0)` 제로화한다 — 절대 persist/직렬화하지 않는다.
 */
export interface NormalKeyState {
  /** conversationId → 32B 공유 방키. 메모리 전용, wipe 시 zeroize. */
  roomKeys: Map<string, Uint8Array>;

  /** 방키 주입(입장 시 unwrap 결과). 같은 방의 기존 키는 제로화 후 교체. */
  putRoomKey(conversationId: string, key: Uint8Array): void;
  /** 방키 조회 — 없으면 null(= locked, 렌더가 자동 잠금 처리). */
  getRoomKey(conversationId: string): Uint8Array | null;
  /** 방 단위 키 제거 — zeroize 후 삭제(방 나가기 등). */
  wipeRoomKey(conversationId: string): void;
  /** 전체 키 제거 — 로그아웃. 전부 zeroize. */
  wipeAllRoomKeys(): void;
}

export const useNormalKeyStore = create<NormalKeyState>()((set, get) => ({
  roomKeys: new Map<string, Uint8Array>(),

  putRoomKey: (conversationId, key) =>
    set((state) => {
      const next = new Map(state.roomKeys);
      next.get(conversationId)?.fill(0); // zeroize a replaced slot before dropping it
      next.set(conversationId, key);
      return { roomKeys: next };
    }),

  getRoomKey: (conversationId) => get().roomKeys.get(conversationId) ?? null,

  wipeRoomKey: (conversationId) =>
    set((state) => {
      const existing = state.roomKeys.get(conversationId);
      if (existing === undefined) return state;
      existing.fill(0);
      const next = new Map(state.roomKeys);
      next.delete(conversationId);
      return { roomKeys: next };
    }),

  wipeAllRoomKeys: () =>
    set((state) => {
      state.roomKeys.forEach((key) => key.fill(0));
      return { roomKeys: new Map<string, Uint8Array>() };
    }),
}));
