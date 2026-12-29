import { ApiRequestError, apiClient, type ApiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { readJwtTimes } from '@/api/jwt-claims';
import { authRefreshResponseSchema } from '@/api/schemas/auth';
import { AUTH_STATUS, type AuthStore } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

/**
 * 액세스 토큰 갱신 (2026-10-27).
 *
 * 서버 토큰 수명이 7일이던 때 갱신 경로가 없었다. 그래서 앱을 매일 쓰는 사람도 로그인한 지
 * 7일이 지나면 첫 요청이 401(Token expired) → 로그아웃이었다. 켜 둔 앱에서는 죽은 토큰이
 * 한동안 안 드러나다가 위젯으로 방을 열거나 한 시간마다 도는 prekey 점검이 요청을 보내는 순간
 * 튕겨서, 사용자에게는 "위젯을 누르면 로그아웃된다" 로 보였다. 같은 날 서버 기본 수명도
 * 30일로 늘렸다(`JWT_EXPIRE_MIN`).
 *
 * 로그인된 껍데기가 뜰 때 · 앱이 앞으로 나올 때 토큰 나이를 보고 `POST /auth/refresh` 로 같은
 * 로그인의 새 토큰을 받아 끼운다(`replaceToken`). 판단은 토큰의 `iat` · `exp` 로 한다.
 *
 * - 하루 이상 지났거나 남은 수명이 토큰 자기 수명(`exp − iat`)의 절반 미만이면 갱신한다.
 *   갱신은 하루에 한 번 정도고, 갱신할 때마다 만료가 다시 30일 뒤로 밀린다 — 한 달 안에 한
 *   번이라도 켜는 사람은 만료에 닿지 않는다. 배포 전에 받은 7일짜리 토큰도 하루가 지나면
 *   30일짜리로 바뀐다.
 * - 시도는 한 시간에 한 번까지다(메모리 기준). 실패해도 한 시간 뒤 다시 본다.
 * - 구 서버(404/405) · 네트워크 오류는 조용히 넘어간다 — 옛 토큰은 그대로 유효하다.
 * - 401 은 여기서 따로 처리하지 않는다. apiClient 가 전역 핸들러로 보내 평소처럼 로그아웃
 *   (안내창 포함)된다 — 만료된 토큰은 갱신할 수 없다.
 * - 토큰을 읽지 못하면(형식이 다르면) 갱신하지 않는다. 나이를 모르니 예전 동작 그대로다.
 */

/** 발급 뒤 이만큼 지나면 갱신한다. 수명(30일 · 구 토큰 7일)보다 한참 짧아 만료가 늘 멀다. */
export const REFRESH_AFTER_AGE_MS = 24 * 60 * 60 * 1000;
/**
 * 남은 수명이 토큰 자기 수명(`exp − iat`)의 이 비율보다 짧으면 갱신한다.
 *
 * 서버 수명을 하루보다 짧게 줄여 시험할 때(`JWT_EXPIRE_MIN`) 하루 기준만으로는 갱신하기 전에
 * 만료되기 때문이다. 수명이 이틀 이상인 토큰(운영 30일 · 구 7일)에서는 하루 기준이 먼저 걸려
 * 결과가 바뀌지 않는다. 예전엔 "6일 미만" 고정값이었는데 7일 수명에서만 "하루 지남" 과 같은
 * 뜻이라, 수명을 바꾸면 의미가 어긋나(수명 6일 이하면 앞으로 나올 때마다 갱신) 비율로 바꿨다.
 */
export const REFRESH_WHEN_REMAINING_BELOW_FRACTION = 0.5;
/** 시도 간격 하한. 앞으로 나올 때마다 부르므로 이게 없으면 실패할 때 매번 요청한다. */
export const MIN_ATTEMPT_INTERVAL_MS = 60 * 60 * 1000;
/** 갱신 요청 시간 제한. 망이 반쯤 끊겨도 다음 시도를 막지 않게. */
const REFRESH_TIMEOUT_MS = 15_000;

/** 이 토큰을 지금 갱신해야 하는가. 읽을 수 없는 토큰은 false. */
export function shouldRefreshToken(token: string, nowMs: number): boolean {
  const times = readJwtTimes(token);
  if (times === null) return false;
  if (nowMs - times.issuedAtMs >= REFRESH_AFTER_AGE_MS) return true;
  const lifetimeMs = times.expiresAtMs - times.issuedAtMs;
  return times.expiresAtMs - nowMs < lifetimeMs * REFRESH_WHEN_REMAINING_BELOW_FRACTION;
}

export interface SessionRefreshDeps {
  store: AuthStore;
  client: ApiClient;
  now: () => number;
}

export interface SessionRefresher {
  /** 필요하면 갱신한다. 던지지 않는다. 진행 중인 갱신이 있으면 그걸 함께 기다린다. */
  maybeRefresh(): Promise<void>;
}

/** "갱신을 모르는 서버"(404/405) 또는 망 오류(시간 초과 · fetch 실패) — 조용히 넘어간다. */
function isQuietFailure(err: unknown): boolean {
  if (err instanceof ApiRequestError) {
    return err.status === 0 || err.status === 404 || err.status === 405;
  }
  // RN 의 fetch 는 망이 끊기면 TypeError('Network request failed') 를 던진다.
  return err instanceof TypeError;
}

export function createSessionRefresher(deps: SessionRefreshDeps): SessionRefresher {
  let inFlight: Promise<void> | null = null;
  let lastAttemptAt: number | null = null;

  async function run(usedToken: string): Promise<void> {
    try {
      const res = await deps.client.request(endpoints.authRefresh, {
        method: 'POST',
        schema: authRefreshResponseSchema,
        timeoutMs: REFRESH_TIMEOUT_MS,
      });
      // 요청에 쓴 토큰이 아직 지금 토큰일 때만 바꾼다 — 그 사이 로그아웃 · 다른 계정 로그인이면
      // `replaceToken` 이 버린다.
      await deps.store.getState().replaceToken(usedToken, res.access_token);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) return; // 전역 핸들러가 처리했다.
      if (isQuietFailure(err)) return;
      console.warn('[auth] 토큰 갱신 실패 · 옛 토큰으로 계속', err);
    }
  }

  return {
    maybeRefresh() {
      if (inFlight !== null) return inFlight;
      const state = deps.store.getState();
      if (state.status !== AUTH_STATUS.authenticated || state.signingOut || !state.token) {
        return Promise.resolve();
      }
      const now = deps.now();
      if (lastAttemptAt !== null && now - lastAttemptAt < MIN_ATTEMPT_INTERVAL_MS) {
        return Promise.resolve();
      }
      if (!shouldRefreshToken(state.token, now)) return Promise.resolve();
      lastAttemptAt = now;
      const attempt = run(state.token).finally(() => {
        inFlight = null;
      });
      inFlight = attempt;
      return attempt;
    },
  };
}

let defaultRefresher: SessionRefresher | null = null;

/** 앱 전역 갱신기 — 로그인된 껍데기(`app/(app)/_layout.tsx`)가 부른다. */
export function maybeRefreshSession(): Promise<void> {
  defaultRefresher ??= createSessionRefresher({
    store: useAuthStore,
    client: apiClient,
    now: () => Date.now(),
  });
  return defaultRefresher.maybeRefresh();
}
