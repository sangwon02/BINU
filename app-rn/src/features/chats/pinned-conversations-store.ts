import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

/**
 * 채팅방 상단 고정 — 로컬 전용(내 기기에서만 의미 있는 정렬 취향) zustand 스토어.
 *
 * `notification-mute-store` 와 같은 SecureStore JSON 단건 persist 패턴: 값이 작고
 * (방 id 목록) 쓰기 빈도가 낮아 lazy hydrate + best-effort persist 로 충분하다.
 *
 * 서버에 두지 않는 이유: 고정은 "이 기기에서 이 방을 위에 두고 본다" 는 표시라
 * 다른 참여자에게 노출될 이유가 없고, 비밀방까지 서버에 방 id 목록을 남기면
 * 무저장 규율과 어긋난다.
 *
 * ## 키 축 (2026-08-08)
 *
 * 키는 bare conversationId 가 아니라 **`ChatRow.rowKey`(`종류:id`)** 다. 일반 1:1 과
 * 비밀 1:1 이 같은 상대 username 을 id 로 공유해서, bare id 로 고정하면 한쪽만 고정해도
 * 두 행이 같이 고정으로 그려졌다(로드맵 2026-08-07 §4 중복 키 건의 연장). 이 스토어는
 * 받은 문자열을 그대로 쓸 뿐이고, 축은 호출부(chats 탭 + chats-home-view)가 지킨다.
 * ⚠️ 축 전환으로 이전에 bare id 로 저장된 고정은 한 번 풀린다(로컬 취향 값이라 수용).
 */

const STORAGE_KEY = 'binu.chats.pinned-rooms';

interface PinnedConversationsState {
  /** 고정된 conversationId 집합. 값은 고정한 순서(작을수록 먼저 고정). */
  pinned: Record<string, number>;
  hydrated: boolean;
  hydrate(): Promise<void>;
  toggle(conversationId: string): void;
  isPinned(conversationId: string): boolean;
  /**
   * 로그아웃·계정 전환 wipe — 메모리와 SecureStore 저장본을 함께 비운다. 방 id 는 계정을
   * 가리지 않고 겹치므로(일반 1:1 = 상대 username) 남기면 다음 계정에 이전 계정의 고정이
   * 그대로 보인다.
   */
  clearAll(): Promise<void>;
}

/**
 * `clearAll` 이 올리는 세대 번호. 그 전에 시작된 hydrate 가 늦게 끝나면 이전 계정의
 * 저장본을 다시 덮어쓸 수 있어, 세대가 바뀌었으면 그 결과를 버린다.
 */
let storageGeneration = 0;

async function persist(pinned: Record<string, number>): Promise<void> {
  try {
    // 고정한 순서를 보존해야 "나중에 고정한 방이 위" 규칙이 재시작 후에도 유지된다.
    const ordered = Object.keys(pinned).sort((a, b) => (pinned[a] ?? 0) - (pinned[b] ?? 0));
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(ordered));
  } catch {
    // Best-effort — 실패해도 이번 세션의 고정 자체는 동작한다.
  }
}

export const usePinnedConversationsStore = create<PinnedConversationsState>((set, get) => ({
  pinned: {},
  hydrated: false,
  hydrate: async () => {
    if (get().hydrated) return;
    const generation = storageGeneration;
    try {
      const raw = await SecureStore.getItemAsync(STORAGE_KEY);
      // 읽는 사이 wipe 됐다 — 이미 비운 상태를 옛 저장본으로 덮지 않는다.
      if (generation !== storageGeneration) return;
      const ids = raw ? (JSON.parse(raw) as unknown) : [];
      const pinned: Record<string, number> = {};
      if (Array.isArray(ids)) {
        ids.forEach((id, index) => {
          if (typeof id === 'string' && id.length > 0) pinned[id] = index;
        });
      }
      set({ pinned, hydrated: true });
    } catch {
      if (generation !== storageGeneration) return;
      set({ hydrated: true });
    }
  },
  toggle: (conversationId) => {
    const next = { ...get().pinned };
    if (conversationId in next) {
      delete next[conversationId];
    } else {
      // 가장 최근에 고정한 방이 고정 그룹의 맨 위로 온다.
      const max = Object.values(next).reduce((acc, v) => (v > acc ? v : acc), -1);
      next[conversationId] = max + 1;
    }
    set({ pinned: next });
    void persist(next);
  },
  isPinned: (conversationId) => conversationId in get().pinned,
  clearAll: async () => {
    storageGeneration += 1;
    set({ pinned: {}, hydrated: true });
    await SecureStore.deleteItemAsync(STORAGE_KEY);
  },
}));
