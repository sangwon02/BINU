import { z } from 'zod';

/**
 * Conversation contract. Source of truth = server `serialize_conversation_summary`,
 * `serialize_policy`, `serialize_secret_key`, `get_per_sender_key`,
 * `put_per_sender_key`, `blast_secret_room` + legacy `ConversationsRemoteDtos.kt`.
 *
 * P3 covers the v3 context-gate surfaces: conversation policy, secret room-key
 * metadata, per-sender keys (the fail-closed wrap exchange), and room blast.
 */

/** Item shape of `GET /conversations?type=`. */
export const conversationSummarySchema = z.object({
  conversation_id: z.string(),
  type: z.string(),
  title: z.string().nullish(),
  participant_user_ids: z.array(z.string()).default([]),
  last_message_preview: z.string().nullish(),
  /**
   * **앱 안에서만** 다는 표시(서버는 보내지 않는다) — 일반 1:1 모듈 보호(2026-11-01)로 미리보기가 보호된
   * 작성자의 글(열린 글 포함)이다. 대화 검색이 이 미리보기로 찾지 않게 한다.
   */
  protected_preview: z.boolean().optional(),
  last_message_at: z.string().nullish(),
  unread_count: z.number().default(0),
  receipt_status: z.string().nullish(),
  lock_state: z.string().nullish(),
  /**
   * 레거시 SECRET 행 노출 판정 필드(ConversationsRemoteMappers.kt:78
   * `secretVisible ?: true` → isVisibleInList). 현 서버는 false 를 발행한 적이
   * 없고(serialization.py: normal 이면 true, 아니면 None) 비밀 1:1 은 목록 응답
   * 자체에서 빠지지만(P2-CD), 계약 패리티로 `false` 인 비밀 행은 목록에서
   * 숨긴다 — `filterChatRows`. null/미전달 = 노출(레거시 기본 true).
   */
  secret_visible: z.boolean().nullish(),
  // --- group (#17): null/absent for 1:1 normal rooms ---
  /**
   * 방장(생성자). 그룹방은 `Room.owner_username`, **비밀 1:1 은
   * `SecretConversationKey.created_by`** — 비밀방은 같은 상대와도 매번 새로
   * 만들어져 방마다 방장이 다르므로 목록에서 이 값으로 구분한다. 일반 1:1 은 null.
   * 서버가 안 내려주는 구버전과 섞일 수 있어 nullish 로 둔다(없으면 배지 미표시).
   */
  owner_username: z.string().nullish(),
  notice: z.string().nullish(),
  notice_set_at: z.string().nullish(),
  notice_set_by: z.string().nullish(),
  image_url: z.string().nullish(),
  description: z.string().nullish(),
  is_owner_only_post: z.boolean().nullish(),
  max_members: z.number().nullish(),
  my_role: z.string().nullish(),
  member_count: z.number().nullish(),
});
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;

// --- P3: conversation policy --------------------------------------------------

/** `GET|PUT /conversations/{id}/policy` 200 body (server `serialize_policy`). */
export const conversationPolicySchema = z.object({
  conversation_id: z.string(),
  disappearing_enabled: z.boolean().default(false),
  default_disappear_after_sec: z.number().nullish(),
  read_receipt_enabled: z.boolean().default(true),
  tap_to_reveal_enabled: z.boolean().default(false),
  screen_lock_required: z.boolean().default(false),
  block_capture: z.boolean().default(false),
  block_download: z.boolean().default(false),
  updated_at: z.string().nullish(),
});
export type ConversationPolicy = z.infer<typeof conversationPolicySchema>;

/** `PUT /conversations/{id}/policy` body (server `ConversationPolicyPayload`). */
export const updateConversationPolicyRequestSchema = z.object({
  disappearing_enabled: z.boolean().default(false),
  default_disappear_after_sec: z.number().int().min(1).nullish(),
  read_receipt_enabled: z.boolean().default(true),
  tap_to_reveal_enabled: z.boolean().default(false),
  screen_lock_required: z.boolean().default(false),
  block_capture: z.boolean().default(false),
  block_download: z.boolean().default(false),
});
export type UpdateConversationPolicyRequest = z.infer<typeof updateConversationPolicyRequestSchema>;

// --- P3: secret room-key metadata --------------------------------------------

/** `GET|PUT /conversations/{id}/secret-key-meta` body (server `serialize_secret_key`). */
export const secretKeyMetaSchema = z.object({
  conversation_id: z.string(),
  room_key_version: z.number().default(1),
  wrapped_room_key_for_sender: z.string().nullish(),
  wrapped_room_key_for_recipient: z.string().nullish(),
  wrapped_room_key_for_me: z.string().nullish(),
  created_by: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
});
export type SecretKeyMeta = z.infer<typeof secretKeyMetaSchema>;

/** `PUT /conversations/{id}/secret-key-meta` body (server `SecretConversationKeyPayload`). */
export const updateSecretKeyMetaRequestSchema = z.object({
  room_key_version: z.number().int().min(1).default(1),
  wrapped_room_key_for_sender: z.string().min(1),
  wrapped_room_key_for_recipient: z.string().min(1),
});
export type UpdateSecretKeyMetaRequest = z.infer<typeof updateSecretKeyMetaRequestSchema>;

// --- P3: per-sender keys (v3 context gate) -----------------------------------

/**
 * `GET /conversations/{id}/per-sender-keys/{sender}` 200 body. The server only
 * returns the single wrap the caller can unwrap (`wrapped_for_me`); a sender
 * that is `module_off` makes this endpoint 403 (the fail-closed gate), with 404
 * (no row) / 410 (wrap unavailable) as the other error semantics.
 */
export const perSenderKeyResponseSchema = z.object({
  room_id: z.string(),
  sender: z.string(),
  wrapped_for_me: z.string(),
  key_version: z.number().default(1),
  /** 이 발신자가 '동시 접속 요구'를 켰는지 — 켜져 있으면 방을 나가는 순간 캐시된
   * 키를 폐기해야 한다 (서버 게이트는 새 조회만 막는다). 구버전 서버 호환으로 기본 false. */
  copresence_required: z.boolean().default(false),
});
export type PerSenderKeyResponse = z.infer<typeof perSenderKeyResponseSchema>;

/** `PUT /conversations/{id}/per-sender-keys` body (server `PerSenderKeyPutPayload`). */
export const perSenderKeyPutRequestSchema = z.object({
  sender: z.string().min(1),
  wrapped_for_sender: z.string().min(1),
  wrapped_for_recipient: z.string().min(1),
  key_version: z.number().int().min(1).default(1),
});
export type PerSenderKeyPutRequest = z.infer<typeof perSenderKeyPutRequestSchema>;

/** `PUT /conversations/{id}/per-sender-keys` 200 body. */
export const perSenderKeyPutResponseSchema = z.object({
  status: z.string(),
  room_id: z.string(),
  sender: z.string(),
});
export type PerSenderKeyPutResponse = z.infer<typeof perSenderKeyPutResponseSchema>;

// --- P3: secret room blast ----------------------------------------------------

/** `DELETE /conversations/{id}/blast` 200 body (server `blast_secret_room`). */
export const blastResponseSchema = z.object({
  status: z.string(),
  room_id: z.string(),
});
export type BlastResponse = z.infer<typeof blastResponseSchema>;
