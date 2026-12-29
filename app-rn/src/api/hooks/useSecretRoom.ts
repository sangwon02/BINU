import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../client';
import { endpoints } from '../endpoints';
import {
  blastResponseSchema,
  conversationPolicySchema,
  perSenderKeyPutRequestSchema,
  perSenderKeyPutResponseSchema,
  perSenderKeyResponseSchema,
  secretKeyMetaSchema,
  updateConversationPolicyRequestSchema,
  updateSecretKeyMetaRequestSchema,
  type PerSenderKeyPutRequest,
  type UpdateConversationPolicyRequest,
  type UpdateSecretKeyMetaRequest,
} from '../schemas/conversations';

/**
 * TanStack Query hooks for the v3 context-gate surfaces (policy, secret-key
 * metadata, per-sender keys, blast). Per-sender-key GET is fail-closed on the
 * server: it can reject with 403 (sender module_off), 404 (no row) or 410 (wrap
 * unavailable) — those reach the caller as `ApiRequestError` with the HTTP
 * status preserved, so the UI can distinguish them.
 */

export const secretRoomKeys = {
  policy: (roomId: string) => ['conversations', 'policy', roomId] as const,
  secretKeyMeta: (roomId: string) => ['conversations', 'secret-key-meta', roomId] as const,
  perSenderKey: (roomId: string, sender: string) =>
    ['conversations', 'per-sender-key', roomId, sender] as const,
};

/** `GET /conversations/{id}/policy`. `enabled=false` 로 조회를 끌 수 있다(예: 정책이
 *  없는 단톡방에서 눌러서 보기 정책만 필요할 때 불필요한 요청 방지). */
export function useConversationPolicy(roomId: string, enabled = true) {
  return useQuery({
    queryKey: secretRoomKeys.policy(roomId),
    queryFn: () =>
      apiClient.request(endpoints.conversationPolicy(roomId), { schema: conversationPolicySchema }),
    enabled: enabled && roomId.length > 0,
  });
}

/** `PUT /conversations/{id}/policy` */
export function useUpdateConversationPolicy(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateConversationPolicyRequest) =>
      apiClient.request(endpoints.conversationPolicy(roomId), {
        method: 'PUT',
        body: updateConversationPolicyRequestSchema.parse(body),
        schema: conversationPolicySchema,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: secretRoomKeys.policy(roomId) });
    },
  });
}

/** `GET /conversations/{id}/secret-key-meta` */
export function useSecretKeyMeta(roomId: string) {
  return useQuery({
    queryKey: secretRoomKeys.secretKeyMeta(roomId),
    queryFn: () =>
      apiClient.request(endpoints.conversationSecretKeyMeta(roomId), {
        schema: secretKeyMetaSchema,
      }),
    enabled: roomId.length > 0,
  });
}

/** `PUT /conversations/{id}/secret-key-meta` */
export function useUpdateSecretKeyMeta(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateSecretKeyMetaRequest) =>
      apiClient.request(endpoints.conversationSecretKeyMeta(roomId), {
        method: 'PUT',
        body: updateSecretKeyMetaRequestSchema.parse(body),
        schema: secretKeyMetaSchema,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: secretRoomKeys.secretKeyMeta(roomId) });
    },
  });
}

/** `GET /conversations/{id}/per-sender-keys/{sender}` (fail-closed: 403/404/410). */
export function usePerSenderKey(roomId: string, sender: string) {
  return useQuery({
    queryKey: secretRoomKeys.perSenderKey(roomId, sender),
    queryFn: () =>
      apiClient.request(endpoints.conversationPerSenderKey(roomId, sender), {
        schema: perSenderKeyResponseSchema,
      }),
    enabled: roomId.length > 0 && sender.length > 0,
    // Auth/availability failures (403/404/410) are deterministic — don't retry.
    retry: false,
  });
}

/** `PUT /conversations/{id}/per-sender-keys` (overwrite is sender-self only → 403). */
export function usePutPerSenderKey(roomId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: PerSenderKeyPutRequest) =>
      apiClient.request(endpoints.conversationPerSenderKeys(roomId), {
        method: 'PUT',
        body: perSenderKeyPutRequestSchema.parse(body),
        schema: perSenderKeyPutResponseSchema,
      }),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({
        queryKey: secretRoomKeys.perSenderKey(roomId, variables.sender),
      });
    },
  });
}

/** `DELETE /conversations/{id}/blast` — owner-only secret-room teardown. */
export function useBlastSecretRoom() {
  return useMutation({
    mutationFn: (roomId: string) =>
      apiClient.request(endpoints.conversationBlast(roomId), {
        method: 'DELETE',
        schema: blastResponseSchema,
      }),
  });
}
