import { create } from 'zustand';

import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';

/**
 * 가리기를 켠 방에서 모듈 없이(떼어진 채로) 보냈을 때 **내 화면에만** 띄우는 안내 한 줄 (2026-11-03 · 사용자 결정).
 *
 * 내 화면에는 내 글이 늘 보여서, 상대에게는 가려져 있다는 걸 알 길이 없다. 그래서 그 방 대화 **맨 아래**에
 * 한 줄만 둔다(메시지가 더 와도 늘 맨 아래 · `ModuleGateNoticeLine`). 모듈이 붙으면 거두고, 다시 떨어진 채로
 * 보내면 그때 다시 띄운다. 서버로 보내지 않는 기기 안 표시이고, 앱을 다시 켜면 사라진다.
 */
interface ModuleGateNoticeState {
  /** 안내를 띄울 방 id. */
  rooms: Record<string, true>;
}

export const useModuleGateNoticeStore = create<ModuleGateNoticeState>(() => ({ rooms: {} }));

let subscribed = false;

function ensureSubscribed(): void {
  if (subscribed) return;
  subscribed = true;
  // 모듈이 붙으면(준비됨) 안내를 모두 거둔다.
  useSecretModuleStore.subscribe((state, prev) => {
    if (state.phase === 'ready' && prev.phase !== 'ready') {
      useModuleGateNoticeStore.setState({ rooms: {} });
    }
  });
}

/** 가린 방에 보낸 직후 부른다. 내 모듈이 붙어 있으면 아무것도 안 한다. */
export function noteGatedSendWithoutModule(conversationId: string): void {
  ensureSubscribed();
  if (conversationId === '') return;
  if (useSecretModuleStore.getState().phase === 'ready') return;
  if (useModuleGateNoticeStore.getState().rooms[conversationId] === true) return;
  useModuleGateNoticeStore.setState((s) => ({ rooms: { ...s.rooms, [conversationId]: true } }));
}

/** 테스트 격리용 — 프로덕션에서 호출하지 않는다. */
export function __resetModuleGateNotice(): void {
  useModuleGateNoticeStore.setState({ rooms: {} });
}
