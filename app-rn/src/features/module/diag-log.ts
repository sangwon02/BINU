import { ApiRequestError } from '@/api/client';

/**
 * ⚠️ TEST-ONLY diagnostic logging for the peer-key / `module_off_users` bug.
 *
 * The failing paths (peer ROOM_OPEN #2, per-sender-key fetch, heartbeat) are
 * silently swallowed in production, so the "상대 메시지만 계속 [Encrypted
 * message]" symptom is invisible. These helpers surface, in the Metro console:
 *   - whether `fetchWrap(peer)` gets a 403 (server module_off block) vs 404
 *     (no per-sender row) vs a transport error,
 *   - whether the client is actually emitting `module_heartbeat` (which is the
 *     ONLY thing that clears the server block), and
 *   - when/why `module_off` is sent (module flapping re-adds the block).
 *
 * Grep Metro for `[binu-diag]`. Fenced by `__DEV__`; never emits in a release
 * build. This file exists only on the local test branch — do not ship it.
 */

/** HTTP status of an ApiRequestError, or null for a non-HTTP (transport) error. */
export function httpStatusOf(error: unknown): number | null {
  return error instanceof ApiRequestError ? error.status : null;
}

/**
 * Tagged dev-only diagnostic line (no-op in release).
 *
 * 테스트에서도 침묵한다. 이 로그를 부르는 곳 중에는 **디바운스 타이머**가 있어
 * (`ble-module-session.scheduleModuleOff`) 스위트가 끝난 뒤에 발화하는데, 그러면 jest 가
 * "Cannot log after tests are done" 으로 **전체를 실패 처리**한다(테스트는 다 통과했는데
 * 종료 코드만 1 이 되는 형태라 원인 찾기가 특히 어렵다). 진단용 로그를 살리자고 CI 를
 * 빨갛게 둘 이유는 없다 — 타이머 자체의 수명은 별개 문제다.
 */
export function diag(tag: string, ...args: unknown[]): void {
  if (process.env.JEST_WORKER_ID !== undefined) return;
  if (__DEV__) {
    console.warn(`[binu-diag] ${tag}`, ...args);
  }
}
