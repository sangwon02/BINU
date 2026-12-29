import * as SecureStore from 'expo-secure-store';
import { useEffect } from 'react';
import { create } from 'zustand';

import { getStoredTrustedIdentityPub } from './module-identity-pub-store';

/**
 * 이 폰에서 실제 모듈을 한 번이라도 등록했는가 (2026-11-12).
 *
 * '모듈 없으면 가리기' 스위치는 실제 모듈을 처음 등록한 뒤부터 쓸 수 있다(사용자 결정). 그 전에는
 * 스위치가 보이기만 하고 눌리지 않는다.
 *
 * - 실제 모듈이 이 폰의 신뢰 앵커로 박힐 때(첫 연결 · 등록 · 인수 성공) 적는다 —
 *   `setStoredTrustedIdentityPub` 이 부른다.
 * - 한 번 적으면 모듈을 초기화하거나 연결을 끊어도 남는다. 다른 계정 로그인 · 계정 없음으로
 *   이 기기 데이터를 통째로 지울 때만 지운다(`runLocalDataWipe`).
 * - 이 기능 전부터 모듈을 쓰던 사람은 앵커가 남아 있으면 등록한 것으로 친다(읽을 때 · 초기화 직전).
 */

const SS_KEY = 'binu.module.registration-history.v1';

interface ModuleRegistrationHistoryState {
  registered: boolean;
  hydrated: boolean;
}

export const useModuleRegistrationHistory = create<ModuleRegistrationHistoryState>(() => ({
  registered: false,
  hydrated: false,
}));

// 지울 때마다 올린다 — 지우기 전에 시작한 읽기 · 쓰기가 늦게 끝나 옛 값을 되살리지 않게.
let generation = 0;
let hydrating: Promise<void> | null = null;

async function persist(): Promise<void> {
  await SecureStore.setItemAsync(SS_KEY, '1', {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
}

/** 실제 모듈을 등록했다고 적는다. 저장이 실패해도 모듈 흐름은 막지 않는다. */
export async function markModuleRegistered(): Promise<void> {
  const g = generation;
  useModuleRegistrationHistory.setState({ registered: true });
  try {
    await persist();
  } catch (err) {
    console.warn('[module-registration-history] persist failed', err);
  }
  // 저장하는 사이 이 기기 데이터가 지워졌으면 방금 쓴 것도 지운다.
  if (g !== generation) await SecureStore.deleteItemAsync(SS_KEY).catch(() => undefined);
}

/** 이 기능 전부터 쓰던 사람 — 앵커가 남아 있으면 등록한 것으로 적는다. */
export async function backfillModuleRegistrationFromAnchor(): Promise<void> {
  try {
    if ((await getStoredTrustedIdentityPub()) !== null) await markModuleRegistered();
  } catch {
    // 앵커를 못 읽어도 그냥 넘어간다.
  }
}

/** 저장값을 읽는다. 여러 번 불러도 한 번만 읽는다. */
export function hydrateModuleRegistrationHistory(): Promise<void> {
  if (useModuleRegistrationHistory.getState().hydrated) return Promise.resolve();
  if (hydrating) return hydrating;
  const g = generation;
  hydrating = (async () => {
    let saved: boolean;
    try {
      saved = (await SecureStore.getItemAsync(SS_KEY)) === '1';
      if (!saved) saved = (await getStoredTrustedIdentityPub()) !== null;
    } catch {
      // 읽기가 잠깐 실패했다 — 확정하지 않고 다음에 화면을 열 때 다시 읽는다.
      return;
    }
    if (g !== generation) return;
    // 읽는 사이 등록이 끝났으면 그 true 를 덮지 않는다.
    const registered = saved || useModuleRegistrationHistory.getState().registered;
    useModuleRegistrationHistory.setState({ registered, hydrated: true });
    if (saved) await persist().catch(() => undefined);
  })().finally(() => {
    hydrating = null;
  });
  return hydrating;
}

/** 이 기기 데이터 전체 삭제(다른 계정 로그인 · 계정 없음) 때 부른다. */
export async function clearModuleRegistrationHistory(): Promise<void> {
  generation += 1;
  hydrating = null;
  useModuleRegistrationHistory.setState({ registered: false, hydrated: false });
  await SecureStore.deleteItemAsync(SS_KEY);
}

/**
 * '모듈 없으면 가리기' 스위치를 쓸 수 있는가 — 실제 모듈을 한 번이라도 등록했으면. 화면에서는 이미 켜 둔 스위치도 끌 수 있게 `!usable && !value` 일 때만 막는다.
 */
export function useModuleGateSwitchUsable(): boolean {
  const registered = useModuleRegistrationHistory((s) => s.registered);
  useEffect(() => {
    void hydrateModuleRegistrationHistory();
  }, []);
  return registered;
}

export const __testing = {
  reset(): void {
    generation += 1;
    hydrating = null;
    useModuleRegistrationHistory.setState({ registered: false, hydrated: false });
  },
};
