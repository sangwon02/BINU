import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

/**
 * 방별 알림 mute 설정 — 로컬 전용(서버 정책과 무관) zustand 스토어.
 * `module-connection-log.ts` 와 같은 SecureStore JSON 단건 persist 패턴:
 * 값이 작고(방 id 목록) 쓰기 빈도가 낮아 lazy hydrate + best-effort persist 로
 * 충분하다. 알림 게이트(`useChatNotifications`)와 설정 UI 양쪽에서 읽는다.
 */

const STORAGE_KEY = 'binu.notifications.muted-rooms';
/** 알림 전체 끄기(2026-11-09) — 방별 목록과 따로 둔다(옛 저장본 모양을 바꾸지 않게). */
const ALL_OFF_KEY = 'binu.notifications.all-off';

interface NotificationMuteState {
  /** mute 된 conversationId 집합 (Record 형태 — zustand shallow diff 친화적). */
  muted: Record<string, true>;
  /**
   * 알림 전체 끄기 (2026-11-09 · 설정 › 알림). 켜져 있으면 모든 방이 꺼진 것으로 친다 —
   * 인앱 배너 · OS 알림 · 받을 때 소리 · 위젯 편지가 모두 멈추고, 서버 푸시 토큰도 내린다
   * (`usePushTokenRegistration`). 방별 `muted` 목록은 건드리지 않아 다시 켜면 그대로 돌아온다.
   */
  allOff: boolean;
  hydrated: boolean;
  hydrate(): Promise<void>;
  setMuted(conversationId: string, mute: boolean): void;
  setAllOff(off: boolean): void;
  /**
   * 로그아웃·계정 전환 wipe — 메모리와 SecureStore 저장본을 함께 비운다. 방 id 는 계정을
   * 가리지 않고 겹치므로(일반 1:1 = 상대 username) 남기면 다음 계정이 이전 계정이 꺼 둔
   * 방의 알림을 못 받는다.
   */
  clearAll(): Promise<void>;
}

/**
 * `clearAll` 이 올리는 세대 번호. 그 전에 시작된 hydrate 가 늦게 끝나면 이전 계정의
 * 저장본을 다시 덮어쓸 수 있어, 세대가 바뀌었으면 그 결과를 버린다.
 */
let storageGeneration = 0;

async function persist(muted: Record<string, true>): Promise<void> {
  try {
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(Object.keys(muted)));
  } catch {
    // Best-effort — 실패해도 이번 세션의 mute 동작 자체는 유지된다.
  }
}

/** 진행 중인 hydrate — 여러 곳(알림 훅 · 푸시 등록)이 동시에 불러도 한 번만 읽고 같이 기다린다. */
let hydrating: Promise<void> | null = null;

async function readAllOff(): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(ALL_OFF_KEY)) === '1';
  } catch {
    return false;
  }
}

export const useNotificationMuteStore = create<NotificationMuteState>((set, get) => ({
  muted: {},
  allOff: false,
  hydrated: false,
  hydrate: () => {
    if (get().hydrated) return Promise.resolve();
    if (hydrating) return hydrating;
    const generation = storageGeneration;
    hydrating = (async () => {
      // 방별 목록을 먼저 읽는다(예전 순서 그대로) — 전체 끄기 값은 그다음.
      let muted: Record<string, true> = {};
      try {
        const raw = await SecureStore.getItemAsync(STORAGE_KEY);
        const ids = raw ? (JSON.parse(raw) as unknown) : [];
        if (Array.isArray(ids)) {
          for (const id of ids) if (typeof id === 'string' && id.length > 0) muted[id] = true;
        }
      } catch {
        muted = {};
      }
      const allOff = await readAllOff();
      // 읽는 사이 wipe 됐다 — 이미 비운 상태를 옛 저장본으로 덮지 않는다.
      if (generation !== storageGeneration) return;
      set({ muted, allOff, hydrated: true });
    })().finally(() => {
      hydrating = null;
    });
    return hydrating;
  },
  setMuted: (conversationId, mute) => {
    const next = { ...get().muted };
    if (mute) next[conversationId] = true;
    else delete next[conversationId];
    set({ muted: next });
    void persist(next);
  },
  setAllOff: (off) => {
    set({ allOff: off });
    void SecureStore.setItemAsync(ALL_OFF_KEY, off ? '1' : '0').catch(() => undefined);
  },
  clearAll: async () => {
    storageGeneration += 1;
    set({ muted: {}, allOff: false, hydrated: true });
    await Promise.all([
      SecureStore.deleteItemAsync(STORAGE_KEY),
      SecureStore.deleteItemAsync(ALL_OFF_KEY).catch(() => undefined),
    ]);
  },
}));

/** 알림 게이트에서 쓰는 non-hook 헬퍼 (WS 핸들러는 React 밖에서 돈다). */
export function isConversationMuted(conversationId: string): boolean {
  const state = useNotificationMuteStore.getState();
  return state.allOff || state.muted[conversationId] === true;
}

/** 알림 전체가 꺼져 있나 (non-hook — 알림 핸들러 · 푸시 등록 · 일정 예약이 React 밖에서 본다). */
export function areAllNotificationsOff(): boolean {
  return useNotificationMuteStore.getState().allOff;
}
