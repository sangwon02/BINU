import { useCallback } from 'react';
import { create } from 'zustand';

/**
 * 방별 입력창 임시 저장 — 보내지 않은 글을 방을 나갔다 들어와도 이어 쓰게 한다 (2026-10-17).
 *
 * 예전엔 입력 글이 스레드 화면의 `useState('')` 라, 방을 나가면(화면 unmount) 그대로 사라졌다.
 *
 * ## 메모리에만 둔다
 *
 * 앱이 켜져 있는 동안만 기억한다. 비밀방의 쓰던 글은 평문이라 기기에 쓰면 "평문 디스크
 * 저장 금지" 규칙에 걸린다. 방 종류마다 저장 위치를 나누면 규칙이 갈라지므로 전부 메모리다.
 *
 * ## 키에 방 종류를 넣는다
 *
 * 일반 1:1 과 비밀 1:1 은 경로에 따라 같은 상대 id 를 방 id 처럼 쓸 때가 있다
 * (`chat-notifications.ts` 의 `isActiveConversation` 주석). id 만 키로 쓰면 일반방에 쓰던
 * 글이 비밀방 입력창에 뜰 수 있다.
 *
 * ## 같이 지우는 곳
 *
 * 방 id 는 다시 쓰인다(일반 1:1 은 상대 이름, 비밀 1:1 은 H(방장,상대)). 그래서 나가기 ·
 * 폭파 때 그 방의 글을 지우고(`clearRoom`), 로그아웃 때 전부 지운다(`clearAll`). 안 지우면
 * 같은 상대와 다시 만든 방이나, 다음에 로그인한 계정의 같은 방에 옛 글이 뜬다.
 */

export const CHAT_DRAFT_KINDS = ['normal', 'group', 'secret', 'secret-group'] as const;
export type ChatDraftKind = (typeof CHAT_DRAFT_KINDS)[number];

export function chatDraftKey(kind: ChatDraftKind, roomId: string): string {
  return `${kind}:${roomId}`;
}

interface ChatDraftState {
  /** `chatDraftKey` → 쓰던 글. 빈 글은 담지 않는다. */
  drafts: Record<string, string>;
  setDraft(key: string, text: string): void;
  /** 이 방 id 의 글을 방 종류와 상관없이 전부 지운다. */
  clearRoom(roomId: string): void;
  clearAll(): void;
}

export const useChatDraftStore = create<ChatDraftState>((set) => ({
  drafts: {},
  setDraft: (key, text) =>
    set((state) => {
      if (text === '') {
        if (!(key in state.drafts)) return state;
        const next = { ...state.drafts };
        delete next[key];
        return { drafts: next };
      }
      if (state.drafts[key] === text) return state;
      return { drafts: { ...state.drafts, [key]: text } };
    }),
  clearRoom: (roomId) =>
    set((state) => {
      const keys = CHAT_DRAFT_KINDS.map((kind) => chatDraftKey(kind, roomId)).filter(
        (key) => key in state.drafts,
      );
      if (keys.length === 0) return state;
      const next = { ...state.drafts };
      for (const key of keys) delete next[key];
      return { drafts: next };
    }),
  clearAll: () => set({ drafts: {} }),
}));

/**
 * 입력창 글과 그 setter — 스레드의 `useState('')` 자리에 그대로 쓴다.
 *
 * setter 는 키가 같으면 같은 함수라, 콜백 의존성에 빠져 있어도 엉뚱한 방에 쓰지 않는다.
 */
export function useChatDraft(key: string): readonly [string, (text: string) => void] {
  const text = useChatDraftStore((state) => state.drafts[key] ?? '');
  const setText = useCallback(
    (next: string) => useChatDraftStore.getState().setDraft(key, next),
    [key],
  );
  return [text, setText] as const;
}
