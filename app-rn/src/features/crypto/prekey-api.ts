/**
 * Prekey server-api client · Phase 1 M8 (PROTOCOL_SPEC § 13.1)
 *
 * 서버 F1 엔드포인트 계약을 REST client 로 감싼다. 이 파일은 · 저수준 HTTP 만
 * 책임 · lifecycle 정책 (48h 회전 · 100개 replenish 트리거) 은 · `prekey-lifecycle`
 * 로 분리.
 *
 * 서버 계약 (실 서버 pydantic schema · normal_e2ee.py):
 *   POST /identity/register     · { user_id, identity_pub_base64 }
 *   POST /prekeys/upload        · flat · { signed_prekey_key_id, signed_prekey_pub_base64,
 *                                          signed_prekey_signature_base64,
 *                                          signed_prekey_timestamp_ms,
 *                                          one_time_prekeys: [{ key_id, public_key_base64 }] }
 *   GET  /prekeys/{user_id}     · { user_id, identity_pub_base64,
 *                                    signed_prekey: { key_id, public_key_base64,
 *                                                     signature_base64, timestamp_ms },
 *                                    one_time_prekey: { key_id, public_key_base64 } | null }
 *   POST /prekeys/replenish     · { one_time_prekeys: [{ key_id, public_key_base64 }] }
 *   GET  /prekeys/inventory     · { user_id, one_time_count, signed_prekey_age_days }
 *
 * Bearer 토큰은 · `apiClient` 가 · 자동 주입 (auth: true 기본).
 */

import { apiClient, ApiRequestError } from '@/api/client';
import { fromBase64 } from '@/crypto/encoding';
import type {
  PrekeyBundleResponse,
  PrekeyInventoryResponse,
  PrekeyReplenishRequest,
  PrekeyReplenishResponse,
  PrekeyUploadRequest,
  PrekeyUploadResponse,
} from '@/crypto/normal/prekeys';

/** 서버 REST 계약 (실 서버) · JSON snake_case. */
export const PREKEY_ENDPOINTS = {
  identityRegister: '/identity/register',
  identityLookup: (userId: string) => `/identity/${encodeURIComponent(userId)}`,
  prekeysUpload: '/prekeys/upload',
  prekeysReplenish: '/prekeys/replenish',
  prekeysInventory: '/prekeys/inventory',
  prekeysBundle: (userId: string) => `/prekeys/${encodeURIComponent(userId)}`,
} as const;

/** POST /identity/register wire payload · § 3.3. */
export interface IdentityRegisterRequest {
  userId: string;
  identityPub: string; // base64 · 32B Ed25519
}

/**
 * `POST /identity/register` — device identity 최초 등록.
 * 서버는 · idempotent (같은 user_id 재호출 시 identity_pub 갱신 + updated_at 만 갱신).
 */
export async function registerIdentity(req: IdentityRegisterRequest): Promise<void> {
  const body = {
    user_id: req.userId,
    identity_pub_base64: req.identityPub,
  };
  // skipUnauthorizedHandler · 부트 시점 JWT 저장 race 로 401 을 자주 맞는데 전역
  // signOut 이 크립토 스토어를 wipe 해버려 첫 회원가입 후 채팅이 silent 실패했다
  // (2026-08-02). 등록은 crypto-store 의 scheduleIdentityRetry 가 backoff 로
  // 재시도하므로 401 자체는 상위로 던지되 전역 세션 정리는 우회.
  await apiClient.request(PREKEY_ENDPOINTS.identityRegister, {
    method: 'POST',
    body,
    skipUnauthorizedHandler: true,
  });
}

/** 등록 직전 조회 제한 — 이 조회 때문에 로그인이 늘어지면 안 된다. 놓쳐도 받는 쪽이 복구한다. */
const IDENTITY_LOOKUP_TIMEOUT_MS = 5_000;

/**
 * `GET /identity/{user_id}` — 서버가 지금 든 identity. 없으면(404) null, 그 밖의 실패는 throw.
 *
 * 부팅 · 로그인 중에 부르므로 `registerIdentity` 처럼 401 이 전역 로그아웃으로 번지지 않게 한다.
 */
export async function fetchRegisteredIdentityPub(userId: string): Promise<Uint8Array | null> {
  try {
    const resp = await apiClient.request<{ identity_pub_base64: string }>(
      PREKEY_ENDPOINTS.identityLookup(userId),
      { timeoutMs: IDENTITY_LOOKUP_TIMEOUT_MS, skipUnauthorizedHandler: true },
    );
    const identityPub = fromBase64(resp.identity_pub_base64);
    // 깨진 응답을 "키가 다르다" 로 읽으면 멀쩡한 체인을 지우게 된다.
    if (identityPub.length !== 32) throw new Error('malformed identity response');
    return identityPub;
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) return null;
    throw err;
  }
}

/**
 * `POST /prekeys/upload` — 가입/회전 시 signed + one-time 배치 업로드.
 * 서버 스키마는 · flat (§ PrekeyUploadReq). identity_pub 는 body 에 실지 않고
 * 서버가 JWT sub 로 user_id 를 잡고 identity 사전 등록을 요구.
 */
/**
 * 서버가 "이 SPK 서명은 등록된 identity 로 검증되지 않는다" 로 거절했는가.
 *
 * 서버(`binu_server/api/routers/normal_e2ee/prekeys.py`)는 업로드 시점에
 * `Ed25519(identity_pub, 0x05‖spk_pub)` 를 검증하고 어긋나면 400 을 준다. 이 상황은
 * 재시도로 안 풀린다 — 서버가 든 identity 와 이 기기가 서명에 쓴 identity 가 다른
 * 것이라, **identity 를 먼저 맞춰야** 한다.
 *
 * 400 전체가 아니라 이 사유만 골라낸다. 다른 400(스키마 위반 등)에까지 identity
 * 재등록을 돌리면 멀쩡한 서버 prekey 를 지우게 된다 — 재등록은 identity 가 실제로
 * 바뀌면 서버가 prekey 를 cascade 삭제하기 때문이다.
 */
export function isSignedPrekeyIdentityMismatch(err: unknown): boolean {
  return (
    err instanceof ApiRequestError &&
    err.status === 400 &&
    typeof err.detail === 'string' &&
    err.detail.includes('does not verify')
  );
}

export async function uploadPrekeys(req: PrekeyUploadRequest): Promise<PrekeyUploadResponse> {
  const body = {
    signed_prekey_key_id: req.signedPrekey.id,
    signed_prekey_pub_base64: req.signedPrekey.publicKey,
    signed_prekey_signature_base64: req.signedPrekey.signature,
    signed_prekey_timestamp_ms: req.signedPrekey.timestamp,
    one_time_prekeys: req.oneTimePrekeys.map((otp) => ({
      key_id: otp.id,
      public_key_base64: otp.publicKey,
    })),
  };
  // skipUnauthorizedHandler · registerIdentity 와 같은 이유. 부트 시점 initial
  // prekey upload · 로테이션 timer · 모두 배경 작업이라 401 은 backoff 로 재시도
  // 해야지 전역 signOut 대상이 아니다 (2026-08-02 회귀 방지).
  const resp = await apiClient.request<{ status?: string; one_time_prekey_count: number }>(
    PREKEY_ENDPOINTS.prekeysUpload,
    { method: 'POST', body, skipUnauthorizedHandler: true },
  );
  return {
    ok: true,
    oneTimePrekeyCount: resp.one_time_prekey_count,
  };
}

/**
 * `GET /prekeys/{user_id}` — X3DH init 상대방 bundle.
 * 404 는 · null 로 승격 (상대방 미등록 · 재고 소진과 구분되는 정상 시나리오).
 * 5xx · 기타 오류는 · throw.
 */
export async function fetchPrekeyBundle(userId: string): Promise<PrekeyBundleResponse | null> {
  try {
    const resp = await apiClient.request<PrekeyBundleWireResponse>(
      PREKEY_ENDPOINTS.prekeysBundle(userId),
      // 첫 메시지 봉인(X3DH)은 세션 구간 안에서 이 응답을 기다린다 — 영영 안 오면 그
      // 상대와의 송수신이 멈춘다 (`NORMAL_LOOKUP_TIMEOUT_MS` 와 같은 값).
      { timeoutMs: 15_000 },
    );
    return decodeBundleWire(userId, resp);
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

/**
 * `POST /prekeys/replenish` — 재고 < 20 트리거 · 100개 배치 재업로드.
 */
export async function replenishOneTimePrekeys(
  req: PrekeyReplenishRequest,
): Promise<PrekeyReplenishResponse> {
  const body = {
    one_time_prekeys: req.oneTimePrekeys.map((otp) => ({
      key_id: otp.id,
      public_key_base64: otp.publicKey,
    })),
  };
  const resp = await apiClient.request<{ status?: string; one_time_prekey_count: number }>(
    PREKEY_ENDPOINTS.prekeysReplenish,
    { method: 'POST', body },
  );
  return {
    ok: true,
    oneTimePrekeyCount: resp.one_time_prekey_count,
  };
}

/**
 * `GET /prekeys/inventory` — 서버 재고 상태 조회.
 * lifecycle 매니저가 · 이 응답으로 · replenish · rotate 판정.
 */
export async function getPrekeyInventory(): Promise<PrekeyInventoryResponse> {
  const resp = await apiClient.request<{
    user_id?: string;
    one_time_count: number;
    signed_prekey_age_days: number | null;
  }>(PREKEY_ENDPOINTS.prekeysInventory);
  return {
    oneTimeCount: resp.one_time_count,
    // ⚠️ `?? 0` 금지. 서버의 null 은 "SPK 없음" 이고 0 은 "오늘 올림" 이다.
    // 예전 코드는 둘을 0 으로 합쳐서, cascade wipe 로 서버에 SPK 가 사라진
    // 상태를 lifecycle 이 영원히 감지하지 못했다 (2026-08-16 · test_c).
    signedPrekeyAgeDays: resp.signed_prekey_age_days ?? null,
  };
}

// ─── Wire mapping helpers ──────────────────────────────────────────────

interface PrekeyBundleWireResponse {
  user_id?: string;
  identity_pub_base64: string;
  signed_prekey: {
    key_id: number;
    public_key_base64: string;
    signature_base64: string;
    timestamp_ms: number;
  };
  one_time_prekey: {
    key_id: number;
    public_key_base64: string;
  } | null;
}

function decodeBundleWire(userId: string, wire: PrekeyBundleWireResponse): PrekeyBundleResponse {
  return {
    userId: wire.user_id ?? userId,
    identityPub: wire.identity_pub_base64,
    signedPrekey: {
      id: wire.signed_prekey.key_id,
      publicKey: wire.signed_prekey.public_key_base64,
      signature: wire.signed_prekey.signature_base64,
      timestamp: wire.signed_prekey.timestamp_ms,
    },
    oneTimePrekey:
      wire.one_time_prekey === null
        ? null
        : {
            id: wire.one_time_prekey.key_id,
            publicKey: wire.one_time_prekey.public_key_base64,
          },
  };
}

// (zod schema wiring for these endpoints is deferred until server contracts
// stabilize; the wire mapping above is the single source of shape truth.)
