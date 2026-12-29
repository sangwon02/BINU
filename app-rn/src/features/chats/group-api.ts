/**
 * 봉인 GroupState REST client · P2-B Step 2 · 2026-08-03.
 *
 * 서버 라우터 (`server/binu_server/api/routers/groups.py`):
 *   - `POST /groups/create · body: {id, room_type, pinned_owner_pub_key_base64,
 *     encrypted_state_blob_base64, state_signature_base64}` → GroupStateResp.
 *   - `PUT  /groups/{gid}/state · body: {encrypted_state_blob_base64,
 *     state_signature_base64}` → GroupStateResp.
 *   - `GET  /groups/{gid}/state` → GroupStateResp.
 *
 * 서버는 · pinned pub 로 signature verify · 실패 시 400. 이 client 는 · 저수준
 * · HTTP + zod parse 만 · 담당. blob seal/unseal · signature 생성은 · 상위
 * · lifecycle helper (`normal-group-lifecycle-client.ts`) 소관.
 *
 * ID 형식 (서버 스키마 `schemas/group.py`): `^(g|sg)_[0-9a-f]{8,62}$` · 앱은 ·
 * 클라 발급 · 정상 그룹 · "g_" · 비밀 그룹 · "sg_" · prefix.
 */

import { z } from 'zod';

import { apiClient, ApiRequestError } from '@/api/client';
import { base64ToBytes, bytesToBase64 } from '@/crypto/normal/prekeys';

export const GROUP_STATE_ENDPOINTS = {
  create: '/groups/create',
  state: (gid: string) => `/groups/${encodeURIComponent(gid)}/state`,
} as const;

// ---------------------------------------------------------------------------
// zod schemas
// ---------------------------------------------------------------------------

/** 서버 GroupStateResp · wire (base64 문자열). */
const groupStateRespSchema = z.object({
  id: z.string().min(1),
  room_type: z.enum(['group', 'secret_group']),
  pinned_owner_pub_key_base64: z.string().min(1),
  encrypted_state_blob_base64: z.string().min(1),
  state_signature_base64: z.string().min(1),
  updated_at: z.string().min(1),
});

/** 앱이 · 소비할 · 형태 · base64 → Uint8Array · timestamp 는 · ISO 문자열 유지. */
export interface GroupStateFetched {
  id: string;
  roomType: 'group' | 'secret_group';
  pinnedOwnerPubKey: Uint8Array;
  encryptedStateBlob: Uint8Array;
  stateSignature: Uint8Array;
  updatedAt: string;
}

function _fromResp(resp: z.infer<typeof groupStateRespSchema>): GroupStateFetched {
  return {
    id: resp.id,
    roomType: resp.room_type,
    pinnedOwnerPubKey: base64ToBytes(resp.pinned_owner_pub_key_base64),
    encryptedStateBlob: base64ToBytes(resp.encrypted_state_blob_base64),
    stateSignature: base64ToBytes(resp.state_signature_base64),
    updatedAt: resp.updated_at,
  };
}

// ---------------------------------------------------------------------------
// POST /groups/create
// ---------------------------------------------------------------------------

export interface CreateGroupStateInput {
  /** `g_<hex>` (정상 그룹) 또는 · `sg_<hex>` (비밀 그룹). 클라 발급 · 8-62 hex chars. */
  id: string;
  roomType: 'group' | 'secret_group';
  /** 32B Ed25519 pub. */
  pinnedOwnerPubKey: Uint8Array;
  /** 봉인 blob (sealGroupState 결과 · nonce ‖ ct ‖ tag). */
  encryptedStateBlob: Uint8Array;
  /** 64B Ed25519 sig (signGroupState 결과). */
  stateSignature: Uint8Array;
}

/**
 * `POST /groups/create` — 새 봉인 GroupState 생성. 성공 시 · 서버 저장 상태를
 * · 그대로 · 파싱해 · 반환 (updated_at · 서버 시각).
 *
 * 실패 · 상위 lifecycle 이 · 처리:
 *   - 400 · signature verify 실패 · pub 길이 오류 · base64 decode 실패.
 *   - 409 · 이미 · 같은 id 가 · 있음 (idempotent 하려면 · 상위가 · id 재발급).
 */
export async function createGroupState(input: CreateGroupStateInput): Promise<GroupStateFetched> {
  const body = {
    id: input.id,
    room_type: input.roomType,
    pinned_owner_pub_key_base64: bytesToBase64(input.pinnedOwnerPubKey),
    encrypted_state_blob_base64: bytesToBase64(input.encryptedStateBlob),
    state_signature_base64: bytesToBase64(input.stateSignature),
  };
  const resp = await apiClient.request<z.infer<typeof groupStateRespSchema>>(
    GROUP_STATE_ENDPOINTS.create,
    { method: 'POST', body, schema: groupStateRespSchema },
  );
  return _fromResp(resp);
}

// ---------------------------------------------------------------------------
// PUT /groups/{gid}/state
// ---------------------------------------------------------------------------

export interface UpdateGroupStateInput {
  groupId: string;
  encryptedStateBlob: Uint8Array;
  stateSignature: Uint8Array;
}

/**
 * `PUT /groups/{gid}/state` — 봉인 GroupState update. 서버는 · create 시 · pin
 * · 한 · pub 로만 · signature 를 · verify. owner 아닌 폰은 · 여기 · 도달해도 ·
 * 400.
 */
export async function updateGroupState(input: UpdateGroupStateInput): Promise<GroupStateFetched> {
  const body = {
    encrypted_state_blob_base64: bytesToBase64(input.encryptedStateBlob),
    state_signature_base64: bytesToBase64(input.stateSignature),
  };
  const resp = await apiClient.request<z.infer<typeof groupStateRespSchema>>(
    GROUP_STATE_ENDPOINTS.state(input.groupId),
    { method: 'PUT', body, schema: groupStateRespSchema },
  );
  return _fromResp(resp);
}

// ---------------------------------------------------------------------------
// GET /groups/{gid}/state
// ---------------------------------------------------------------------------

/**
 * `GET /groups/{gid}/state` — 봉인 blob · 조회. 404 는 · null (그룹 · 미존재).
 * 이 endpoint 는 · JWT bearer 만 · 요구 · 봉인 blob 자체가 · opaque 라 · 서버
 * · 인가 (멤버 확인) · 안 함.
 */
export async function getGroupState(groupId: string): Promise<GroupStateFetched | null> {
  try {
    const resp = await apiClient.request<z.infer<typeof groupStateRespSchema>>(
      GROUP_STATE_ENDPOINTS.state(groupId),
      { schema: groupStateRespSchema },
    );
    return _fromResp(resp);
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) return null;
    throw err;
  }
}
