import { z } from 'zod';

/**
 * Messaging contract. Source of truth = server `serialize_message_response`,
 * `send_rest_message`, `serialize_receipt` + legacy `ConversationsRemoteDtos.kt`.
 *
 * Type asymmetries are FROZEN — reproduce exactly, do NOT unify:
 *  - `MessageResponse.message_id`        = string   (`str(log.id)`)
 *  - `MessageResponse.reply_to_message_id` = string | null
 *  - `ReadReceiptResponse.message_id`    = number   (`receipt.message_id`)
 *  - `file_size`                         = number
 */

/** `POST /messages` request body (server `SendMessagePayload`). */
export const sendMessageRequestSchema = z.object({
  conversation_id: z.string(),
  kind: z.string(),
  local_id: z.string().nullish(),
  text: z.string().nullish(),
  ciphertext_body: z.string().nullish(),
  body_nonce: z.string().nullish(),
  room_key_version: z.number().int().nullish(),
  media_url: z.string().nullish(),
  thumbnail_url: z.string().nullish(),
  mime_type: z.string().nullish(),
  file_size: z.number().nullish(),
  view_once: z.boolean().default(false),
  requires_sender_approval: z.boolean().default(false),
  block_capture: z.boolean().default(false),
  block_download: z.boolean().default(false),
  disappear_mode: z.string().default('none'),
  expire_after_sec: z.number().nullish(),
  reply_to_message_id: z.number().nullish(),
});
export type SendMessageRequest = z.infer<typeof sendMessageRequestSchema>;

/** Full message row — `GET /conversations/{id}/messages` items and the normal-room `POST /messages` reply. */
export const messageResponseSchema = z.object({
  message_id: z.string(),
  conversation_id: z.string(),
  kind: z.string(),
  sender_user_id: z.string(),
  sender_display_name: z.string().nullish(),
  sender_device_id: z.string().nullish(),
  text: z.string().nullish(),
  plaintext_body: z.string().nullish(),
  ciphertext_body: z.string().nullish(),
  body_nonce: z.string().nullish(),
  room_key_version: z.number().nullish(),
  media_url: z.string().nullish(),
  thumbnail_url: z.string().nullish(),
  mime_type: z.string().nullish(),
  file_size: z.number().nullish(),
  view_once: z.boolean().default(false),
  requires_sender_approval: z.boolean().default(false),
  block_capture: z.boolean().default(false),
  block_download: z.boolean().default(false),
  access_status: z.string().nullish(),
  receipt_status: z.string().nullish(),
  /** 카카오식 안읽은 인원 수(발신자 제외). null = 서버가 계산 안 한 경로. */
  unread_member_count: z.number().nullish(),
  disappear_mode: z.string().default('none'),
  expire_after_sec: z.number().nullish(),
  expires_at: z.string().nullish(),
  edited_at: z.string().nullish(),
  deleted_at: z.string().nullish(),
  reply_to_message_id: z.string().nullish(),
  reply_to_snippet: z.string().nullish(),
  reply_to_sender: z.string().nullish(),
  created_at: z.string(),
});
export type MessageResponse = z.infer<typeof messageResponseSchema>;

/** Ephemeral receipt returned by `POST /messages` for a secret room. */
export const secretSendResponseSchema = z.object({
  local_id: z.string(),
  conversation_id: z.string(),
  ts: z.string().nullish(),
  status: z.string().nullish(),
});
export type SecretSendResponse = z.infer<typeof secretSendResponseSchema>;

/**
 * `POST /messages` returns one of two shapes depending on room type. The arms
 * are disjoint by required fields (`message_id`+`created_at` vs `local_id`), so
 * a plain union resolves unambiguously — MessageResponse is tried first.
 */
export const sendMessageResponseSchema = z.union([messageResponseSchema, secretSendResponseSchema]);
export type SendMessageResponse = z.infer<typeof sendMessageResponseSchema>;

/** `POST /messages/{id}/read` request body (server `ReadReceiptPayload`). */
export const readReceiptRequestSchema = z.object({
  status: z.string().default('read'),
  device_id: z.string().nullish(),
  read_at: z.string().nullish(),
});
export type ReadReceiptRequest = z.infer<typeof readReceiptRequestSchema>;

/** `POST /messages/{id}/read` 200 body — note message_id is a NUMBER here. */
export const readReceiptResponseSchema = z.object({
  message_id: z.number(),
  conversation_id: z.string().nullish(),
  username: z.string(),
  device_id: z.string().nullish(),
  status: z.string(),
  read_at: z.string().nullish(),
  updated_at: z.string().nullish(),
});
export type ReadReceiptResponse = z.infer<typeof readReceiptResponseSchema>;

/**
 * `GET /conversations/{id}/pending` item (server `get_pending_messages`). The
 * list is heterogeneous — each row is a queued secret message OR a queued
 * signal, discriminated by `kind`. Fields follow the server wire exactly (the
 * message form carries `from`/`conversation_id` that the legacy Kotlin DTO's
 * flat superset dropped — the server is authoritative).
 */
const pendingMessageKindSchema = z.object({
  kind: z.literal('message'),
  local_id: z.string().nullish(),
  room_id: z.string().nullish(),
  conversation_id: z.string().nullish(),
  from: z.string().nullish(),
  from_nickname: z.string().nullish(),
  ts: z.string().nullish(),
  ciphertext_body: z.string().nullish(),
  body_nonce: z.string().nullish(),
  room_key_version: z.number().nullish(),
  reply_to_message_id: z.string().nullish(),
});

const pendingSignalKindSchema = z.object({
  kind: z.literal('signal'),
  signal_type: z.string().nullish(),
  local_id: z.string().nullish(),
  local_message_id: z.string().nullish(),
  room_id: z.string().nullish(),
  conversation_id: z.string().nullish(),
  sender: z.string().nullish(),
  ts: z.string().nullish(),
});

/**
 * 비밀 단체채팅 봉투 — 서버 무저장 정책 (SECRET_GROUP_CHAT_ARCHITECTURE.md §4.1) 로
 * 이 큐가 유일한 오프라인 전달 경로. 라이브 WS `secret_group_message` 이벤트와
 * 동일한 shape (message_id: uuid, epoch/counter/sender/body_nonce/ciphertext_body).
 */
const pendingSecretGroupMessageKindSchema = z.object({
  kind: z.literal('secret_group_message'),
  local_id: z.string().nullish(),
  message_id: z.string().nullish(),
  room_id: z.string().nullish(),
  conversation_id: z.string().nullish(),
  sender_username: z.string().nullish(),
  epoch: z.number().nullish(),
  counter: z.number().nullish(),
  body_nonce: z.string().nullish(),
  ciphertext_body: z.string().nullish(),
  ts: z.string().nullish(),
});

export const pendingMessageItemSchema = z.discriminatedUnion('kind', [
  pendingMessageKindSchema,
  pendingSignalKindSchema,
  pendingSecretGroupMessageKindSchema,
]);
export type PendingMessageItem = z.infer<typeof pendingMessageItemSchema>;
