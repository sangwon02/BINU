import { z } from 'zod';

import { ApiRequestError, apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';

/**
 * 주변 찾기 임시 코드 (2026-10-30) — 서버 `POST /nearby/code` · `POST /nearby/resolve`.
 *
 * 아이폰은 블루투스 광고의 Local Name 자리가 약 8바이트라 13자 username 이 잘려 나갔고, 받는 쪽은 그
 * 이름으로 사람을 못 찾았다(아이폰 사용자가 아무에게도 안 보였다). 그래서 아이폰은 서버가 주는 짧은
 * 코드(`~` + 7자 = 8바이트)를 알리고, 받는 쪽은 그 코드를 서버에 물어 username 으로 바꾼다.
 * username 이 근처에 그대로 흐르지 않아 추적도 어려워진다. 안드로이드는 예전처럼 username 을 알린다.
 */

const codeResponseSchema = z.object({ code: z.string(), expires_in_sec: z.number() });
const resolveResponseSchema = z.object({ users: z.record(z.string(), z.string()) });

/** 한 번에 풀 수 있는 코드 수 — 서버 `MAX_RESOLVE`. */
export const NEARBY_RESOLVE_MAX = 30;

/**
 * 코드 요청 · 풀기 요청의 시간 제한(ms) (2026-10-31). 아이폰은 기본 60초, 안드로이드는 제한이 없어 망이
 * 반쯤 끊기면 코드 요청(아이폰) · 풀기(둘 다)가 그동안 붙잡혔다.
 */
export const NEARBY_REQUEST_TIMEOUT_MS = 5_000;

export interface NearbyCode {
  code: string;
  /** 이 시각(ms)까지 유효하다. */
  expiresAt: number;
}

/**
 * 코드 요청 결과 (2026-10-31). 예전에는 실패를 모두 null 로 삼켜, 잠깐 난 실패(망 · 시간 초과 ·
 * 서버 재시작)도 옛 서버처럼 다뤄 그 화면 내내 다시 묻지 않았다 — 아이폰이 남에게 안 보인 채로 굳었다.
 *   - `code` — 받았다.
 *   - `unsupported` — 이 서버에는 `/nearby/code` 가 없다(404 · 405 · 옛 서버). 다시 묻지 않는다.
 *   - `transient` — 잠깐 실패. 부르는 쪽이 조금 뒤 다시 묻는다.
 */
export type NearbyCodeResult =
  | ({ kind: 'code' } & NearbyCode)
  | { kind: 'unsupported' }
  | { kind: 'transient' };

/** 내 임시 코드. 던지지 않는다 — 실패는 `unsupported` · `transient` 로 가른다. */
export async function fetchNearbyCode(now: () => number = Date.now): Promise<NearbyCodeResult> {
  try {
    const res = await apiClient.request(endpoints.nearbyCode, {
      method: 'POST',
      schema: codeResponseSchema,
      timeoutMs: NEARBY_REQUEST_TIMEOUT_MS,
    });
    return { kind: 'code', code: res.code, expiresAt: now() + res.expires_in_sec * 1000 };
  } catch (error) {
    return isUnsupported(error) ? { kind: 'unsupported' } : { kind: 'transient' };
  }
}

function isUnsupported(error: unknown): boolean {
  return error instanceof ApiRequestError && (error.status === 404 || error.status === 405);
}

export interface NearbyResolveResult {
  /** 풀린 코드 → username. 서버가 빼고 준 코드(지남 · 모름 · 나 자신 · 나를 차단한 사람)는 없다. */
  users: Record<string, string>;
  /** 서버가 답했다 — 결과에 없는 코드는 "못 푸는 코드" 로 기억해도 된다. false 면 잠시 뒤 다시 묻는다. */
  ok: boolean;
  /** 이 서버에는 `/nearby/resolve` 가 없다(404 · 405 · 옛 서버) — 다시 물을 필요가 없다. */
  unsupported: boolean;
}

/** 들은 코드 → username. 실패해도 던지지 않는다. */
export async function resolveNearbyCodes(codes: readonly string[]): Promise<NearbyResolveResult> {
  if (codes.length === 0) return { users: {}, ok: true, unsupported: false };
  try {
    const res = await apiClient.request(endpoints.nearbyResolve, {
      method: 'POST',
      body: { codes: codes.slice(0, NEARBY_RESOLVE_MAX) },
      schema: resolveResponseSchema,
      // 안 돌아오는 요청이 같은 코드 묶음을 붙잡지 않게 — 끊기면 `ok: false` 로 잠시 뒤 다시 묻는다.
      timeoutMs: NEARBY_REQUEST_TIMEOUT_MS,
    });
    return { users: res.users, ok: true, unsupported: false };
  } catch (error) {
    const unsupported = isUnsupported(error);
    return { users: {}, ok: unsupported, unsupported };
  }
}
