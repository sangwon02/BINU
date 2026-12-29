import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import { clearPin, hasPin, setPin } from './secret-pin-lock';

/**
 * 어떤 방에 비밀번호가 걸려 있는지 — **목록/진입에서 동기로 알아야 하는 값**.
 *
 * PIN 해시 자체는 `secret-pin-lock` 이 SecureStore 에 방별로 들고 있다. 그런데 그건
 * 비동기 조회라, 방을 탭한 **순간** 잠금 여부를 판정할 수 없다(먼저 방을 열어 버리고
 * 뒤늦게 잠그면 그 사이 대화가 보인다). 그래서 "잠긴 방 id 목록" 만 따로 캐시한다.
 *
 * 해시는 여기 없다 — 이 스토어는 잠겼는지 여부만 안다. 검증은 그대로
 * `secret-pin-lock.verifyPin` 이 한다.
 */

const INDEX_KEY = 'binu.chats.locked-rooms';

interface RoomLockState {
  /** 잠긴 conversationId 집합. */
  locked: Record<string, true>;
  hydrated: boolean;
  hydrate(): Promise<void>;
  /** PIN 설정/해제 후 인덱스를 맞춘다. */
  setLocked(conversationId: string, locked: boolean): void;
}

async function persist(locked: Record<string, true>): Promise<void> {
  try {
    await SecureStore.setItemAsync(INDEX_KEY, JSON.stringify(Object.keys(locked)));
  } catch {
    // Best-effort — 실패해도 PIN 자체(해시)는 남아 있어 잠금이 풀리지는 않는다.
    // 다음 방 진입에서 hasPin() 이 진실을 말해 준다.
  }
}

/** 저장된 잠금 목록 JSON → 방 id 배열. 손상된 값은 빈 목록으로 본다. */
function parseLockedIds(raw: string | null): string[] {
  if (!raw) return [];
  const ids = JSON.parse(raw) as unknown;
  if (!Array.isArray(ids)) return [];
  return ids.filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/**
 * `clearAllRoomLocks` 가 올리는 세대 번호. 그 전에 시작된 hydrate 가 늦게 끝나면 이전
 * 계정의 잠금 목록을 다시 덮어쓸 수 있어, 세대가 바뀌었으면 그 결과를 버린다.
 */
let storageGeneration = 0;

export const useRoomLockStore = create<RoomLockState>((set, get) => ({
  locked: {},
  hydrated: false,
  hydrate: async () => {
    if (get().hydrated) return;
    const generation = storageGeneration;
    try {
      const raw = await SecureStore.getItemAsync(INDEX_KEY);
      // 읽는 사이 wipe 됐다 — 이미 비운 상태를 옛 저장본으로 덮지 않는다.
      if (generation !== storageGeneration) return;
      const locked: Record<string, true> = {};
      for (const id of parseLockedIds(raw)) locked[id] = true;
      set({ locked, hydrated: true });
    } catch {
      if (generation !== storageGeneration) return;
      set({ hydrated: true });
    }
  },
  setLocked: (conversationId, locked) => {
    const next = { ...get().locked };
    if (locked) next[conversationId] = true;
    else delete next[conversationId];
    set({ locked: next });
    void persist(next);
  },
}));

/** React 밖에서 쓰는 판정 (라우팅 결정 등). */
export function isRoomLocked(conversationId: string): boolean {
  return useRoomLockStore.getState().locked[conversationId] === true;
}

/**
 * PIN 설정 — 해시 저장과 인덱스 갱신을 한 번에. 둘 중 하나만 하면 "잠갔는데 목록은
 * 모르는" (또는 그 반대) 어긋남이 생긴다.
 */
export async function lockRoom(conversationId: string, pin: string): Promise<void> {
  await setPin(conversationId, pin);
  useRoomLockStore.getState().setLocked(conversationId, true);
}

/** PIN 해제 — 해시 삭제 + 인덱스 갱신. */
export async function unlockRoom(conversationId: string): Promise<void> {
  await clearPin(conversationId);
  useRoomLockStore.getState().setLocked(conversationId, false);
}

/**
 * 로그아웃·계정 전환 wipe — 잠긴 방들의 PIN 해시와 잠금 목록을 함께 지운다.
 *
 * 방 id 는 계정을 가리지 않고 겹친다(일반 1:1 = 상대 username). 남기면 다음 계정이 같은
 * 상대와의 방을 열 때 **이전 계정이 건 PIN 에 막힌다.** 잠금 목록이 아직 hydrate 되지
 * 않았을 수 있어(앱을 새로 켜고 바로 로그인) 메모리와 디스크 양쪽의 목록을 합쳐 지운다.
 */
export async function clearAllRoomLocks(): Promise<void> {
  storageGeneration += 1;
  const inMemory = Object.keys(useRoomLockStore.getState().locked);
  useRoomLockStore.setState({ locked: {}, hydrated: true });
  let stored: string[] = [];
  try {
    stored = parseLockedIds(await SecureStore.getItemAsync(INDEX_KEY));
  } catch {
    // 목록을 못 읽어도 메모리에 있던 방들은 지운다.
  }
  for (const conversationId of new Set([...inMemory, ...stored])) {
    try {
      await clearPin(conversationId);
    } catch {
      // 한 방의 실패가 나머지 방의 PIN 삭제를 막지 않게 한다.
    }
  }
  await SecureStore.deleteItemAsync(INDEX_KEY);
}

/**
 * SecureStore 의 실제 상태로 인덱스를 정정한다. 인덱스는 편의 캐시일 뿐이라, 방에
 * 들어가는 시점에 진실(hasPin)과 맞춰 두면 persist 가 실패했던 경우도 자연히 복구된다.
 */
export async function reconcileRoomLock(conversationId: string): Promise<boolean> {
  const real = await hasPin(conversationId);
  useRoomLockStore.getState().setLocked(conversationId, real);
  return real;
}
