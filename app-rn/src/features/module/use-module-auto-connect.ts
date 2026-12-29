import { useEffect, useRef } from 'react';

import { useAuthStore } from '@/store/auth-store';
import { useModuleStore } from '@/store/module-store';

import { getModuleBinding } from './ble/module-binding';
import { TIMEOUTS } from './ble/ble-constants';
import { isSoftwareModuleEnabled } from './dev-module-toggle';
import { getModuleSession } from './module-session-provider';
import { MODULE_STATUS } from './types';

/**
 * Keep looking for the security module while the host screen is mounted
 * (settings 보안 모듈 row). Whenever the session is OFF or ERROR it kicks
 * `session.connect()` — on a real build that is the BLE scan → GATT → mutual
 * auth pipeline — and on failure re-scans after the Kotlin rescan backoff
 * (5s, `BleModuleSessionRepository`). Stops ticking on unmount; an established
 * session is left alone (never disconnects on leave).
 *
 * `enabled=false` pauses the loop — e.g. after the user DECLINES enrollment,
 * so the scan doesn't immediately drag them back into the approval dialog.
 *
 * `onlyIfBound` (used by the GLOBAL mount in AppLayout) restricts the loop to a
 * module that is ALREADY paired: a real module with no binding is left alone so
 * FIRST-TIME enrollment can only be initiated from the settings page (never
 * dragging the approval dialog onto an arbitrary screen). The settings page mounts the loop WITHOUT this flag, so
 * first pairing works there.
 */
export function useModuleAutoConnect(
  enabled: boolean = true,
  options: { onlyIfBound?: boolean } = {},
): void {
  const { onlyIfBound = false } = options;
  const username = useAuthStore((s) => s.username);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!username || !enabled) return;
    let disposed = false;

    const tick = () => {
      if (disposed || inFlight.current) return;
      const status = useModuleStore.getState().status;
      if (status !== MODULE_STATUS.off && status !== MODULE_STATUS.error) return;
      inFlight.current = true;
      void (async () => {
        try {
          // Global (onlyIfBound) loop: never start FIRST pairing off the settings
          // page — skip a real module with no binding yet. DEV 소프트웨어 모듈은
          // 페어링 개념이 없으므로 (persist 복원 직후 포함) 항상 붙인다 — 안
          // 그러면 재시작 후 방 진입 전까지 heartbeat 가 안 나가 peer 에게
          // 계속 잠겨 보인다.
          if (onlyIfBound && !isSoftwareModuleEnabled() && (await getModuleBinding()) === null) {
            return;
          }
          await getModuleSession(username).connect();
        } catch {
          // connect() reports failures through the store; never throw into React.
        } finally {
          inFlight.current = false;
        }
      })();
    };

    tick(); // start searching immediately on entry
    const timer = setInterval(tick, TIMEOUTS.rescanBackoff);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [username, enabled, onlyIfBound]);
}
