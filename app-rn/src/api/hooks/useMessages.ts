import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../client';
import { endpoints } from '../endpoints';
import { editMessageRequestSchema, postSignalRequestSchema } from '../schemas/message-actions';
import {
  messageResponseSchema,
  readReceiptRequestSchema,
  readReceiptResponseSchema,
  sendMessageRequestSchema,
  sendMessageResponseSchema,
  type MessageResponse,
} from '../schemas/messages';

/**
 * Messaging hooks for the ChatRoom (normal-room text). History is validated
 * PER ITEM so a single malformed row can't blank the whole thread (mirrors the
 * conversation-list hook's per-item parse). Send returns the union response —
 * the caller reconciles the optimistic placeholder with the echoed message.
 */

export const messagesKeys = {
  history: (conversationId: string) => ['messages', 'history', conversationId] as const,
  /** 로컬(SQLCipher) 히스토리 캐시 로드 쿼리 — normal-message-store.loadRoom. */
  persisted: (conversationId: string) => ['messages', 'persisted', conversationId] as const,
};

/** Validate a raw `GET …/messages` array per item, dropping malformed rows. */
export function parseMessageList(raw: unknown): MessageResponse[] {
  if (!Array.isArray(raw)) return [];
  const out: MessageResponse[] = [];
  for (const item of raw) {
    const parsed = messageResponseSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/** `GET /conversations/{id}/messages` */
export function useMessageHistory(conversationId: string) {
  return useQuery({
    queryKey: messagesKeys.history(conversationId),
    queryFn: async () => {
      const raw = await apiClient.request(endpoints.conversationMessages(conversationId));
      return parseMessageList(raw);
    },
    enabled: conversationId.length > 0,
  });
}

export interface SendMessageVars {
  body: string;
  localId: string;
  /** Set when this send is a reply — the referenced message id (numeric wire). */
  replyToMessageId?: number;
  /**
   * 사라지는 메시지 시간(초). 설정 시 `disappear_mode="after_read"` + `expire_after_sec`
   * 로 전송한다. null/undefined = 타이머 없음. Kotlin `MessageTimerOverride` 파리티.
   */
  expireAfterSec?: number | null;
}

/** `POST /messages` (kind="text") with an optimistic `local_id`. */
export function useSendMessage(conversationId: string) {
  return useMutation({
    mutationFn: (vars: SendMessageVars) =>
      apiClient.request(endpoints.messages, {
        method: 'POST',
        body: sendMessageRequestSchema.parse({
          conversation_id: conversationId,
          kind: 'text',
          text: vars.body,
          local_id: vars.localId,
          reply_to_message_id: vars.replyToMessageId ?? null,
          disappear_mode: vars.expireAfterSec != null ? 'after_read' : 'none',
          expire_after_sec: vars.expireAfterSec ?? null,
        }),
        schema: sendMessageResponseSchema,
      }),
  });
}

export interface SendMediaVars {
  mediaUrl: string;
  mimeType: string;
  fileSize?: number;
  thumbnailUrl?: string;
  localId: string;
}

/**
 * `POST /messages` (kind="media", 이슈 #10) — references an uploaded file's
 * `media_url` instead of inlining bytes. Mirrors `useSendMessage`'s optimistic
 * `local_id` reconcile contract.
 */
export function useSendMediaMessage(conversationId: string) {
  return useMutation({
    mutationFn: (vars: SendMediaVars) =>
      apiClient.request(endpoints.messages, {
        method: 'POST',
        body: sendMessageRequestSchema.parse({
          conversation_id: conversationId,
          kind: 'media',
          media_url: vars.mediaUrl,
          mime_type: vars.mimeType,
          file_size: vars.fileSize ?? null,
          thumbnail_url: vars.thumbnailUrl ?? null,
          local_id: vars.localId,
        }),
        schema: sendMessageResponseSchema,
      }),
  });
}

/** `PATCH /messages/{id}` — plaintext edit (NORMAL rooms only; secret has no ciphertext-edit path). */
export function useEditMessage(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { messageId: string; text: string }) =>
      apiClient.request(endpoints.messageById(vars.messageId), {
        method: 'PATCH',
        body: editMessageRequestSchema.parse({ text: vars.text }),
        schema: messageResponseSchema,
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: messagesKeys.history(conversationId) }),
  });
}

/** `DELETE /messages/{id}` — normal-room delete (secret uses a `delete` signal instead). */
export function useDeleteMessage(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string) =>
      apiClient.request(endpoints.messageById(messageId), { method: 'DELETE' }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: messagesKeys.history(conversationId) }),
  });
}

/**
 * `POST /messages/{id}/read` — 상대 메시지를 열람했다는 신호. 서버가 브로드캐스트
 * 하면 상대는 자신의 메시지가 "읽음"으로 승격되는 걸 본다. Idempotent (같은 id 를
 * 여러 번 호출해도 200) 이므로 호출부는 이미 mark 한 id 를 Set 으로 skip 한다.
 */
export function useMarkRead() {
  return useMutation({
    mutationFn: (messageId: string) =>
      apiClient.request(endpoints.messageRead(messageId), {
        method: 'POST',
        body: readReceiptRequestSchema.parse({ status: 'read' }),
        schema: readReceiptResponseSchema,
      }),
  });
}

/** `POST /signals` — used for secret-message delete (`type:"delete"`) and
 *  volatile signals (e.g. Kotlin-parity secret-media save request/response).
 *  Server broadcasts to room peers; `payload` is splatted top-level on the WS
 *  event so ad-hoc fields (`media_message_id`, `decision`, ...) survive the
 *  frozen envelope.
 *
 *  P2-CD 이후 · 1:1 (정상/비밀) · 서버 방 없음 · signal 라우팅 축 · 2 가지:
 *    - `roomId`      · 그룹 (정상/비밀 그룹) · 서버 · _assert_room_member.
 *    - `peerUserId`  · 1:1        · 서버 · 친구 (양방향 follow) · 검증.
 *  둘 중 하나 · 필수 · (호출부가 · 그룹 · vs · 1:1 · 판정 후 · 골라 · 넘긴다).
 *  둘 다 넘겨도 · roomId · 가 · 우선 (서버 · 라우팅 · 규칙과 · 일치). */
export function usePostSignal() {
  return useMutation({ mutationFn: postSignalRequest });
}

export interface PostSignalVars {
  type: string;
  localMessageId: string;
  /** 그룹 축 (정상/비밀 그룹) · roomId · 사용. */
  roomId?: string;
  /** 1:1 축 · peerUserId · 사용. */
  peerUserId?: string;
  payload?: Record<string, unknown>;
}

/**
 * `POST /signals` 응답. `delivered` 는 peer 축(1:1)에서 상대가 접속해 있지 않아 서버가 버렸으면
 * false 다 — 옛 서버는 이 칸이 없다(전달 여부를 모른다).
 */
export interface PostSignalResponse {
  delivered?: boolean;
}

/**
 * `usePostSignal` 의 요청 본체 — 훅 밖(앱 전역 핸들러)에서도 같은 모양으로 보낸다.
 * 레이아웃처럼 늘 떠 있는 곳에서 `useMutation` 을 쓰면 보낼 때마다 그 화면이 다시 그려진다.
 */
export function postSignalRequest(vars: PostSignalVars): Promise<PostSignalResponse | undefined> {
  return apiClient.request<PostSignalResponse | undefined>(endpoints.signals, {
    method: 'POST',
    body: postSignalRequestSchema.parse({
      type: vars.type,
      local_message_id: vars.localMessageId,
      ...(vars.roomId !== undefined ? { room_id: vars.roomId } : {}),
      ...(vars.peerUserId !== undefined && vars.roomId === undefined
        ? { peer_user_id: vars.peerUserId }
        : {}),
      ...(vars.payload ? { payload: vars.payload } : {}),
    }),
  });
}
