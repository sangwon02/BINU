import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

/**
 * 방별 "눌러서 보기" 설정 — **기기 로컬 전용** zustand 스토어.
 *
 * ## 왜 서버가 아닌가
 *
 * 이 기능이 막는 건 **내 뒤에 서 있는 사람**이다. 상대가 아니라 내 어깨 너머를
 * 막는 설정이라, 대화 상대와 공유할 이유가 없고 기기마다 달라야 자연스럽다
 * (폰에서는 켜고 태블릿에서는 끄는 게 말이 된다). 서버에 방별 설정 메타데이터를
 * 남기지 않는 쪽이 우리 방향과도 맞는다.
 *
 * 그리고 실무적으로도 이쪽이 유일한 길이었다 — P2-CD 에서 1:1 의 방 축을 폐기하면서
 * 서버 정책 자원이 **일반 그룹에만** 남았다. 서버에 두면 1:1 은 영영 못 켠다
 * (`use-room-policy` 의 옛 `hasServerPolicy` 게이트가 그 자리였다).
 *
 * `notification-mute-store` · `room-lock-store` 와 같은 패턴이다: SecureStore 에
 * id 목록 한 건, lazy hydrate, best-effort persist. 값이 작고 쓰기가 드물다.
 */

const STORAGE_KEY = 'binu.chats.tap-to-reveal-rooms';

interface TapToRevealState {
  /** 눌러서 보기가 켜진 conversationId 집합 (Record — zustand shallow diff 친화적). */
  enabled: Record<string, true>;
  hydrated: boolean;
  hydrate(): Promise<void>;
  setEnabled(conversationId: string, on: boolean): void;
  /**
   * 이 방의 설정을 버린다 — 방을 나가거나 폭파할 때 부른다.
   *
   * ⚠️ 없으면 안 되는 이유: **방 id 는 재사용된다.** 일반 1:1 은 방 id 가 곧 상대
   * username 이고, 비밀 1:1 은 `H(방장, 상대)` 로 결정적으로 파생된다. 그래서 켜 뒀던
   * 방을 지우고 같은 상대와 다시 만들면 **새 방이 옛 설정을 그대로 물려받아** 처음부터
   * 켜진 채로 열린다 — "설정한 적 없는데 켜져 있다" 의 영속 버전이다.
   */
  clearRoom(conversationId: string): void;
  /**
   * 로그아웃·계정 전환 wipe — 메모리와 SecureStore 저장본을 함께 비운다. `clearRoom` 주석과
   * 같은 이유(방 id 재사용)로, 계정이 바뀌면 이전 계정의 설정이 남으면 안 된다.
   */
  clearAll(): Promise<void>;
}

/**
 * `clearAll` 이 올리는 세대 번호. 그 전에 시작된 hydrate 가 늦게 끝나면 이전 계정의
 * 저장본을 다시 덮어쓸 수 있어, 세대가 바뀌었으면 그 결과를 버린다.
 */
let storageGeneration = 0;

async function persist(enabled: Record<string, true>): Promise<void> {
  try {
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(Object.keys(enabled)));
  } catch {
    // Best-effort — 실패해도 이번 세션의 설정 자체는 유지된다.
  }
}

export const useTapToRevealStore = create<TapToRevealState>((set, get) => ({
  enabled: {},
  hydrated: false,
  hydrate: async () => {
    if (get().hydrated) return;
    const generation = storageGeneration;
    try {
      const raw = await SecureStore.getItemAsync(STORAGE_KEY);
      // 읽는 사이 wipe 됐다 — 이미 비운 상태를 옛 저장본으로 덮지 않는다.
      if (generation !== storageGeneration) return;
      const ids = raw ? (JSON.parse(raw) as unknown) : [];
      const enabled: Record<string, true> = {};
      if (Array.isArray(ids)) {
        for (const id of ids) if (typeof id === 'string' && id.length > 0) enabled[id] = true;
      }
      set({ enabled, hydrated: true });
    } catch {
      if (generation !== storageGeneration) return;
      set({ hydrated: true });
    }
  },
  setEnabled: (conversationId, on) => {
    const next = { ...get().enabled };
    if (on) next[conversationId] = true;
    else delete next[conversationId];
    set({ enabled: next });
    void persist(next);
  },
  clearRoom: (conversationId) => {
    if (get().enabled[conversationId] === undefined) return;
    const next = { ...get().enabled };
    delete next[conversationId];
    set({ enabled: next });
    void persist(next);
  },
  clearAll: async () => {
    storageGeneration += 1;
    set({ enabled: {}, hydrated: true });
    await SecureStore.deleteItemAsync(STORAGE_KEY);
  },
}));

/** React 밖에서 쓰는 판정. */
export function isTapToRevealEnabled(conversationId: string): boolean {
  return useTapToRevealStore.getState().enabled[conversationId] === true;
}
