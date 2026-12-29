import { create } from 'zustand';

/**
 * 비밀방 미디어 **평문 바이트**의 RAM 전용 · 방 수명 캐시.
 *
 * ⚠️ 왜 생겼나 (2026-08-18): 비밀방 미디어는 뷰어를 닫을 때마다 임시 파일이 지워졌고,
 * 다시 누르면 CDN 재다운로드 + 재복호가 처음부터 돌았다 — 사용자 제보: "미디어 받고
 * 나갔다가 다시 누르면 다시 다운받으면서 다시 로딩되는데".
 *
 * ## 무엇을 바꾸고 무엇을 바꾸지 않았나
 *
 * 바꾼 것: 복호된 바이트를 **RAM 에** 방 수명만큼 들고 있는다. 다시 열면 네트워크도
 * 복호도 없이 임시 파일만 다시 쓴다(로컬 쓰기 한 번).
 *
 * **바꾸지 않은 것: 디스크 노출 창.** 평문 임시 파일은 여전히 뷰어 수명만큼만
 * 존재하고 언마운트 즉시 지워진다. 그것을 방 수명으로 늘리는 쪽이 구현은 더 쉬웠지만,
 * 그러면 K_author 회수가 디스크의 평문 사본 앞에서 약해진다 — 그 창은 건드리지 않는다.
 *
 * ## 수명
 *
 * `useSecretMediaCache` 와 같은 규율을 따른다:
 *  - 제거·교체·전체 삭제 시 **즉시 0으로 덮는다**(`bytes.fill(0)`).
 *  - 방 폭파/나가기(`secret-room-purge`) → `clearConversation`
 *  - 모듈 분리 · 로그아웃 → `clearAll`
 *  - 절대 직렬화하지 않는다(비영속 zustand 슬라이스).
 */
export interface SecretPlaintextEntry {
  conversationId: string;
  bytes: Uint8Array;
  contentType: string;
}

export interface SecretPlaintextCacheState {
  entries: Map<string, SecretPlaintextEntry>;
  version: number;
  put(messageIdHex: string, entry: SecretPlaintextEntry): void;
  get(messageIdHex: string): SecretPlaintextEntry | undefined;
  remove(messageIdHex: string): void;
  clearConversation(conversationId: string): void;
  clearAll(): void;
}

/** 평문을 버리기 전에 반드시 거쳐야 하는 유일한 문. */
function zeroize(entry: SecretPlaintextEntry | undefined): void {
  if (entry !== undefined) entry.bytes.fill(0);
}

export const useSecretPlaintextCache = create<SecretPlaintextCacheState>()((set, get) => ({
  entries: new Map(),
  version: 0,

  put(messageIdHex, entry) {
    if (messageIdHex === '') return;
    set((state) => {
      const next = new Map(state.entries);
      zeroize(next.get(messageIdHex)); // 교체 전에 옛 평문부터 지운다
      next.set(messageIdHex, entry);
      return { entries: next, version: state.version + 1 };
    });
  },

  get(messageIdHex) {
    return get().entries.get(messageIdHex);
  },

  remove(messageIdHex) {
    set((state) => {
      const prior = state.entries.get(messageIdHex);
      if (prior === undefined) return state;
      zeroize(prior);
      const next = new Map(state.entries);
      next.delete(messageIdHex);
      return { entries: next, version: state.version + 1 };
    });
  },

  clearConversation(conversationId) {
    set((state) => {
      const next = new Map(state.entries);
      let removed = 0;
      for (const [key, entry] of state.entries) {
        if (entry.conversationId !== conversationId) continue;
        zeroize(entry);
        next.delete(key);
        removed += 1;
      }
      return removed === 0 ? state : { entries: next, version: state.version + 1 };
    });
  },

  clearAll() {
    set((state) => {
      if (state.entries.size === 0) return state;
      for (const entry of state.entries.values()) zeroize(entry);
      return { entries: new Map(), version: state.version + 1 };
    });
  },
}));
