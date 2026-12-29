/**
 * Option B · 모듈 identity_pub · 서버 · 등록/조회 REST 클라이언트 (Phase 2).
 *
 * 정본 · 서버 계약: `server/binu_server/api/routers/normal_e2ee/module_identity.py`.
 *
 * ## 동기
 *
 * K_author 원거리 릴레이 (KAUTHOR_ACCEPT) 서명 검증은 저자 폰의 X3DH identity_pub
 * 이 아닌 저자 **모듈** 의 Ed25519 identity_pub 을 요구한다. 두 키는 완전히 다르므로
 * 별도 파이프라인이 필요:
 *
 * - `registerModuleIdentityPub` · 자기 모듈 pub 을 서버 upsert (부트스트랩 시 · 캐시 miss 시).
 * - `fetchModuleIdentityPub`    · 상대 모듈 pub 조회 (K_author 원격 획득 시).
 *
 * ## Fail-closed
 *
 * - 404 · 상대가 · 모듈 pub 을 · 아직 · 서버에 · 안 올림 (앱 첫 부팅 · 등록 실패 등) ·
 *   호출자는 · 사용자 · 안내 · "peer 모듈 미등록" · surface.
 * - 5xx · 네트워크 오류 · 호출자 · retry.
 */

import { apiClient, ApiRequestError } from '@/api/client';
import { base64ToBytes, bytesToBase64 } from '@/crypto/normal/prekeys';

/** 서버 REST 경로. */
export const MODULE_IDENTITY_ENDPOINTS = {
  register: '/module_identity/register',
  get: (userId: string) => `/module_identity/${encodeURIComponent(userId)}`,
} as const;

/**
 * 자기 모듈 identity_pub · 서버 upsert. Bearer JWT · user_id 결정 · body 는 pub 만.
 * 멱등: 같은 값 재호출 · 서버가 · uploaded_at 만 갱신.
 */
export async function registerModuleIdentityPub(pub: Uint8Array): Promise<void> {
  // skipUnauthorizedHandler · 부트 시점 JWT race 로 401 을 흔하게 맞는 등록 경로.
  // 전역 signOut 이 크립토 스토어를 wipe 해버려 신규 회원가입 첫 채팅이 silent
  // 실패하던 회귀 방지 (2026-08-02). 로그인 완료 후 module-identity-registration
  // 이 자연 재호출 · 서버 upsert 는 idempotent.
  await apiClient.request<{ status: string; user_id: string }>(MODULE_IDENTITY_ENDPOINTS.register, {
    method: 'POST',
    skipUnauthorizedHandler: true,
    body: {
      module_identity_pub_base64: bytesToBase64(pub),
    },
  });
}

/**
 * 상대 모듈 pub 캐시.
 *
 * 이 값은 상대가 모듈을 바꾸지 않는 한 변하지 않는데, 잠금 방을 드나들 때마다
 * K_author 재획득 경로가 **매번** 조회했다. 그 HTTP 왕복이 재획득 앞에 직렬로
 * 붙어 "다시 들어와도 바로 안 풀린다" 에 그대로 더해졌다.
 *
 * 상대가 모듈을 갈면 캐시가 낡는다 — 그때는 서명 검증이 실패하므로, 실패한
 * 호출자가 `refresh` 로 다시 부르면 된다 (sweepRestore 가 그렇게 한다). 낡은
 * 값으로 조용히 굳지 않는다.
 */
const modulePubCache = new Map<string, Uint8Array>();

/** 로그아웃 · 계정 전환 시. 남겨 두면 다음 유저가 남의 캐시를 본다. */
export function clearModuleIdentityCache(): void {
  modulePubCache.clear();
}

/**
 * 상대 모듈 identity_pub 조회. 404 · null · 반환 (peer · 아직 · 등록 안 함).
 * 5xx · throw · 호출자 · retry.
 *
 * `refresh` 를 주면 캐시를 무시하고 서버를 다시 본다 (서명 검증 실패 후 재시도).
 */
export async function fetchModuleIdentityPub(
  userId: string,
  options?: { refresh?: boolean },
): Promise<Uint8Array | null> {
  if (options?.refresh === true) modulePubCache.delete(userId);
  else {
    const hit = modulePubCache.get(userId);
    if (hit !== undefined) return hit;
  }
  try {
    const resp = await apiClient.request<{
      user_id: string;
      module_identity_pub_base64: string;
    }>(MODULE_IDENTITY_ENDPOINTS.get(userId));
    const pub = base64ToBytes(resp.module_identity_pub_base64);
    modulePubCache.set(userId, pub);
    return pub;
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

/**
 * **내** 계정 이름으로 서버에 올라간 모듈 identity_pub. 없으면(404) null.
 *
 * 이 계정이 모듈을 가진 적이 있는지 묻는 용도다 (`use-secret-module-bootstrap.ts` 의 모듈
 * 스캔 게이트). 로그아웃은 폰의 TOFU 앵커를 지우지만 이 서버 기록은 남으므로, 같은 계정이
 * 다시 로그인하면 이것으로 "모듈을 다시 찾아야 하는 사용자" 임을 알고, 찾은 모듈이 정말
 * 이 계정의 모듈인지도 이 값과 대조한다.
 *
 * - 401 은 전역 로그아웃을 일으키지 않는다 — 부트 시점 JWT race 로 맞을 수 있는 경로다.
 * - 캐시하지 않는다 — 모듈 등록·교체로 바뀐다. 상대 조회용 캐시와도 섞지 않는다.
 * - 네트워크 오류·5xx 는 throw · 호출자가 나중에 다시 묻는다.
 */
export async function fetchOwnModuleIdentityPub(selfUserId: string): Promise<Uint8Array | null> {
  try {
    const resp = await apiClient.request<{
      user_id: string;
      module_identity_pub_base64: string;
    }>(MODULE_IDENTITY_ENDPOINTS.get(selfUserId), { skipUnauthorizedHandler: true });
    return base64ToBytes(resp.module_identity_pub_base64);
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) return null;
    throw err;
  }
}
