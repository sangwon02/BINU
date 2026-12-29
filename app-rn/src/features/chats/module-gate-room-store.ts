import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

/**
 * "모듈 없으면 가리기" 설정 — **기기 로컬 전용** zustand 스토어 (일반 채팅 모듈 보호 · 2026-11-03).
 *
 * 켠 방에서는 **내가 보내는 글만** 보호 표시로 싸서 보낸다 — 받는 쪽은 내 모듈이 붙어 있을 때만 본다.
 * 상대 글은 상대 설정을 따른다(각자 설정 · 사용자 결정). 그래서 서버에 둘 이유가 없고, 옛 앱과 섞여도
 * 서버 변경 없이 그대로 동작한다.
 *
 * 값은 둘이다(사용자 결정):
 * - `allOn` — 설정 화면의 전체 스위치 = 기본값. 켜면 방 설정에서 따로 정하지 않은 모든 일반 채팅방(앞으로
 *   생길 방 포함)이 켜지고, 끄면 꺼진다. 기본은 꺼짐 — 예전처럼 다 보인다.
 * - `overrides` — 방 설정에서 정한 값. 전체 스위치보다 우선하고, 전체 스위치를 켰다 꺼도 그대로 남는다
 *   (2026-11-03 사용자 결정: 따로 켜 둔 방은 계속 가림).
 *
 * `tap-to-reveal-store` 와 같은 패턴이다: SecureStore 에 한 건, lazy hydrate, best-effort persist.
 */

const STORAGE_KEY = 'binu.chats.module-gate-rooms';

interface Saved {
  allOn: boolean;
  overrides: Record<string, boolean>;
}

interface ModuleGateRoomState extends Saved {
  hydrated: boolean;
  hydrate(): Promise<void>;
  /** 이 방만 켜고 끈다(방 설정) — 전체 스위치보다 우선한다. */
  setRoom(conversationId: string, on: boolean): void;
  /** 기본값(설정 화면 전체 스위치). 방 설정에서 정한 방은 그대로 둔다. */
  setAll(on: boolean): void;
  /** 이 방의 값을 버린다 — 방을 나갈 때. 방 id 가 재사용되므로(1:1 = 상대 username) 남기면 안 된다. */
  clearRoom(conversationId: string): void;
  /** 로그아웃 · 계정 전환 wipe — 메모리와 저장본을 함께 비운다. */
  clearAll(): Promise<void>;
}

/** 이 방에 가리기가 켜져 있나 — 방 값이 있으면 그것, 없으면 전체 스위치. */
export function moduleGateOn(state: Saved, conversationId: string): boolean {
  return state.overrides[conversationId] ?? state.allOn;
}

let storageGeneration = 0;

/** 설정이 실제로 바뀐 방 — 보내는 쪽 신호(`module-gate-outbox`)가 받는다. */
export interface ModuleGateChange {
  room: string;
  on: boolean;
}

interface ModuleGateEffects {
  /** 전체 스위치를 바꿨을 때 따져 볼 방(내가 아는 일반 채팅방). */
  knownRooms: () => string[];
  onChange: (changes: ModuleGateChange[]) => void;
}

let effects: ModuleGateEffects | null = null;

/**
 * 설정이 바뀌면 알릴 곳 — 앱 전역 훅(`useModuleGateOutbox`)이 건다. 스토어가 다른 스토어 · 네트워크를 몰라도
 * 되게 밖에서 넣는다. 저장본 읽기 · 로그아웃 wipe 는 사용자가 바꾼 게 아니라 알리지 않는다.
 */
export function configureModuleGateEffects(next: ModuleGateEffects | null): void {
  effects = next;
}

async function persist(saved: Saved): Promise<void> {
  try {
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // Best-effort — 실패해도 이번 세션의 설정 자체는 유지된다.
  }
}

function parseSaved(raw: string | null): Saved {
  const empty: Saved = { allOn: false, overrides: {} };
  if (!raw) return empty;
  const json = JSON.parse(raw) as unknown;
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return empty;
  const record = json as { allOn?: unknown; overrides?: unknown };
  const overrides: Record<string, boolean> = {};
  if (typeof record.overrides === 'object' && record.overrides !== null) {
    for (const [id, on] of Object.entries(record.overrides as Record<string, unknown>)) {
      if (id.length > 0 && typeof on === 'boolean') overrides[id] = on;
    }
  }
  return { allOn: record.allOn === true, overrides };
}

export const useModuleGateRoomStore = create<ModuleGateRoomState>((set, get) => ({
  allOn: false,
  overrides: {},
  hydrated: false,
  hydrate: async () => {
    if (get().hydrated) return;
    const generation = storageGeneration;
    try {
      const saved = parseSaved(await SecureStore.getItemAsync(STORAGE_KEY));
      // 읽는 사이 wipe 됐다 — 이미 비운 상태를 옛 저장본으로 덮지 않는다.
      if (generation !== storageGeneration) return;
      set({ ...saved, hydrated: true });
    } catch {
      if (generation !== storageGeneration) return;
      set({ hydrated: true });
    }
  },
  setRoom: (conversationId, on) => {
    if (conversationId === '') return;
    // 전체 스위치 값을 모르면 '같은 값이면 안 적는다' 판단이 틀린다 — 읽고 나서 적는다.
    if (!get().hydrated) {
      void get()
        .hydrate()
        .then(() => get().setRoom(conversationId, on));
      return;
    }
    const before = moduleGateOn(get(), conversationId);
    // 전체 스위치와 같은 값이어도 적어 둔다 — 방에서 정한 값은 전체 스위치를 바꿔도 남아야 한다.
    const overrides = { ...get().overrides, [conversationId]: on };
    set({ overrides });
    if (before !== on) effects?.onChange([{ room: conversationId, on }]);
    void persist({ allOn: get().allOn, overrides });
  },
  setAll: (on) => {
    // 방에서 정한 값을 모르면 덮어 버린다 — 읽고 나서 바꾼다.
    if (!get().hydrated) {
      void get()
        .hydrate()
        .then(() => get().setAll(on));
      return;
    }
    const prev = get();
    set({ allOn: on });
    void persist({ allOn: on, overrides: get().overrides });
    if (prev.allOn === on || effects === null) return;
    // 방에서 따로 정하지 않은 방만 실제로 바뀐다.
    const changes = [...new Set(effects.knownRooms())]
      .filter((room) => prev.overrides[room] === undefined)
      .map((room) => ({ room, on }));
    if (changes.length > 0) effects.onChange(changes);
  },
  clearRoom: (conversationId) => {
    if (get().overrides[conversationId] === undefined) return;
    const overrides = { ...get().overrides };
    delete overrides[conversationId];
    set({ overrides });
    void persist({ allOn: get().allOn, overrides });
  },
  clearAll: async () => {
    storageGeneration += 1;
    set({ allOn: false, overrides: {}, hydrated: true });
    await SecureStore.deleteItemAsync(STORAGE_KEY);
  },
}));

/** 보낼 때 묻는다 — 저장본을 아직 안 읽었으면 읽고 답한다. */
export async function isModuleGateRoom(conversationId: string): Promise<boolean> {
  if (conversationId === '') return false;
  const store = useModuleGateRoomStore.getState();
  if (!store.hydrated) await store.hydrate();
  return moduleGateOn(useModuleGateRoomStore.getState(), conversationId);
}
