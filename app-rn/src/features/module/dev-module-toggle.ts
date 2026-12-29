import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

/**
 * DEV-ONLY toggle for the {@link SoftwareModuleSession} — a BLE-free stand-in
 * that talks to the REAL server (device-key register, per-sender-key fetch,
 * module_off/heartbeat WS) so two emulators can reproduce the 1:1/group secret
 * flows (and the peer-key / module_off lifecycle) without physical hardware.
 *
 * ⚠️ TEST ONLY. This must NEVER be active in a release build:
 *  - {@link isSoftwareModuleEnabled} gates on `__DEV__`, so a production bundle
 *    (where `__DEV__ === false`) can never select the software path even if the
 *    flag were somehow set.
 *  - 저장/복원도 `__DEV__` 에서만 수행 — 릴리스는 읽지도 쓰지도 않는다.
 * Do not ship this file's behavior on any shared branch.
 *
 * 재시작 유지(persist): 원래 메모리 전용이었지만, 에뮬 테스트에서 앱을 재시작할
 * 때마다 토글이 꺼져 "BLE 스캔 실패 → module_off → peer 403 → 방 키 언랩 실패"
 * 루틴이 반복됐다. dev 빌드 한정으로 SecureStore 에 저장해 재시작 후에도
 * 소프트웨어 모듈이 유지되게 한다.
 */

const STORAGE_KEY = 'binu.dev.software-module';

interface DevModuleToggleState {
  softwareModule: boolean;
  setSoftwareModule(enabled: boolean): void;
}

export const useDevModuleToggle = create<DevModuleToggleState>((set) => ({
  softwareModule: false,
  setSoftwareModule: (enabled) => {
    set({ softwareModule: enabled });
    if (__DEV__) {
      void SecureStore.setItemAsync(STORAGE_KEY, enabled ? '1' : '0').catch(() => undefined);
    }
  },
}));

// Dev 빌드에서만 저장값 복원 — import 시점 fire-and-forget. 릴리스(__DEV__
// false)는 이 블록이 통째로 죽어 있어 토글이 항상 기본 OFF 다.
if (__DEV__) {
  void SecureStore.getItemAsync(STORAGE_KEY)
    .then((raw) => {
      if (raw === '1') useDevModuleToggle.setState({ softwareModule: true });
    })
    .catch(() => undefined);
}

/**
 * True only when running a DEV build AND the tester flipped the toggle. The
 * `__DEV__` guard is the hard fence — release bundles can never take this path.
 */
export function isSoftwareModuleEnabled(): boolean {
  return __DEV__ === true && useDevModuleToggle.getState().softwareModule;
}
