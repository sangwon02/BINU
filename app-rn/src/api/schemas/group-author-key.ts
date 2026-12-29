/**
 * 그룹 K_author · Relay-Only · REST 스키마 + 클라이언트 (P2-E · Step R1 · 서버
 * 커밋 61dc54b · 2026-08-04).
 *
 * ## 배경 · 이전 Step 2 방식 폐기
 *
 * 이전 · 서버가 · GroupAuthorKey 테이블에 · wrap · signature · 지속 저장 →
 * WSS push 후 · 오프라인 참여자가 · 나중에 GET 으로 fetch. 이 방식 · 폐기 이유:
 *   - 서버에 · wrap 지속 저장 · module 물리 유출 시 · 옛 wrap · 회고 복호 위험
 *   - Zero-Knowledge 원칙 · 봉인 상태여도 · 서버 저장 자체 · 최소화 정합
 *   - 1:1 K_author 릴레이 (`kauthor.py`) · 순수 · in-memory relay · 동일 규율
 *
 * ## 현재 · Relay-Only
 *
 * 서버는 · wrap 도 · signature 도 · 어느 것도 · 저장하지 않는다. 3개 endpoint
 * · 모두 · in-memory relay push. Alice 앱이 · SEAL_KAUTHOR_UNDER_GKEK 결과
 * wrap 을 · 자기 로컬 (벌트 SQLCipher · `group-kauthor-wrap-cache.ts`) 에 캐시
 * · 재접속 참여자 · 재-push 서빙.
 *
 *   - `POST /groups/{gid}/author_key_relay`   · Alice → 참여자 fanout · WSS offered
 *   - `POST /groups/{gid}/author_key/revoke`  · Alice 자석 뗌 → 참여자 wipe broadcast
 *   - `POST /groups/{gid}/gkek_wrap`          · GKEK 배포 relay (기존 유지)
 *
 * ⚠️ 서버 · signature 검증 · 안 함 (relay only · opaque). 수신자 앱이 · 자기
 * 로컬 · Ed25519 검증. 서명 형식 · 이전과 동일:
 *   `Ed25519(NormalIdentity_priv, "P2E_KAUTHOR|" + gid + "|" + author_id + "|" + wrap_bytes)`
 */

import { z } from 'zod';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';

// ---------------------------------------------------------------------------
// zod schemas
// ---------------------------------------------------------------------------

/**
 * `POST /groups/{gid}/author_key_relay` body · relay-only.
 *
 * Alice 앱이 · SEAL wrap 을 · 로컬 캐시 후 · 서버로 fanout 요청. `recipient_ids`
 * · self 제외 · 그룹 참여자 · username 배열. 서버는 · 저장 없이 · 각 recipient
 * 에게 · WSS `group_kauthor_offered` push 만.
 */
export const groupKAuthorRelayRequestSchema = z.object({
  wrap_base64: z.string(),
  signature_base64: z.string(),
  recipient_ids: z.array(z.string()),
});
export type GroupKAuthorRelayRequest = z.infer<typeof groupKAuthorRelayRequestSchema>;

/**
 * relay ack · author_key_relay · revoke · gkek_wrap · 공통 응답. 서버가 저장한
 * 것 없으므로 · wrap 재-echo 없음. `pushed` · 실제 push 대상 수 (self · 중복 ·
 * 제외 후).
 */
export const groupKAuthorRelayAckSchema = z.object({
  status: z.string(),
  pushed: z.number().int().nonnegative(),
});
export type GroupKAuthorRelayAck = z.infer<typeof groupKAuthorRelayAckSchema>;

/**
 * `POST /groups/{gid}/author_key/revoke` body · relay-only.
 *
 * Alice 자석 뗌 · Hall detach 시 · 자기 K_author · 참여자 전원에게 · RAM wipe
 * 지시. 서버는 · 삭제할 저장물 없음 · 순수 · WSS `group_kauthor_revoked`
 * broadcast 만.
 */
export const groupKAuthorRevokeRelayRequestSchema = z.object({
  recipient_ids: z.array(z.string()),
});
export type GroupKAuthorRevokeRelayRequest = z.infer<typeof groupKAuthorRevokeRelayRequestSchema>;

/**
 * `POST /groups/{gid}/gkek_wrap` body. 신규 멤버가 · GKEK 를 · 아직 · 못 받은
 * · 상태에서 · owner 가 · 개별 재봉인 · 후 · 서버 relay 로 전달.
 */
export const gkekWrapRequestSchema = z.object({
  recipient_id: z.string(),
  wrapped_gkek_base64: z.string(),
});
export type GkekWrapRequest = z.infer<typeof gkekWrapRequestSchema>;

// ---------------------------------------------------------------------------
// client fns
// ---------------------------------------------------------------------------

/**
 * `POST /groups/{gid}/author_key_relay` · K_author wrap · fanout relay push.
 *
 * Alice 앱이 · SEAL_KAUTHOR_UNDER_GKEK wrap 을 · 자기 로컬 캐시 후 · 서버에
 * fanout 요청. 서버는 저장 없이 · recipient_ids 각각에게 · WSS push. 응답 ·
 * relay ack (status · pushed) 만 · wrap 은 없음 (서버 저장 안 함).
 */
export async function relayGroupAuthorKey(
  groupId: string,
  body: GroupKAuthorRelayRequest,
): Promise<GroupKAuthorRelayAck> {
  return apiClient.request<GroupKAuthorRelayAck>(endpoints.groupAuthorKeyRelay(groupId), {
    method: 'POST',
    body,
    schema: groupKAuthorRelayAckSchema,
  });
}

/**
 * `POST /groups/{gid}/author_key/revoke` · 자기 K_author 폐기 broadcast.
 *
 * Hall 센서 · DETACH_IMMINENT · 또는 · AppState background 30s 시 호출. 서버
 * 는 · 삭제할 저장물 없음 · 순수 · recipient_ids · WSS `group_kauthor_revoked`
 * push. 응답 · relay ack (status · pushed).
 */
export async function revokeGroupAuthorKey(
  groupId: string,
  body: GroupKAuthorRevokeRelayRequest,
): Promise<GroupKAuthorRelayAck> {
  return apiClient.request<GroupKAuthorRelayAck>(endpoints.groupAuthorKeyRevoke(groupId), {
    method: 'POST',
    body,
    schema: groupKAuthorRelayAckSchema,
  });
}

/**
 * `POST /groups/{gid}/gkek_wrap` · 신규 멤버 · GKEK 재봉인 relay. owner 가 ·
 * `recipient_id` 의 · NormalIdentity pub 로 · GKEK 를 · 봉인 · 서버는 · relay
 * only. 수신자는 · WSS `group_gkek_wrap_offered` push 수신 후 · module 로 INSTALL.
 */
export async function postGkekWrap(
  groupId: string,
  body: GkekWrapRequest,
): Promise<GroupKAuthorRelayAck> {
  return apiClient.request<GroupKAuthorRelayAck>(endpoints.groupGkekWrap(groupId), {
    method: 'POST',
    body,
    schema: groupKAuthorRelayAckSchema,
  });
}
