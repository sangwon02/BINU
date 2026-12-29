import { z } from 'zod';

/**
 * Message-action contracts (edit / delete-via-signal), source of truth =
 * legacy `ConversationsRemoteDtos.kt` (`EditMessageRequest`, `PostSignalRequest`)
 * + server routes.
 *
 * SECURITY: `EditMessageRequest` is PLAINTEXT-only (`{ text }`) — there is no
 * ciphertext-edit path in the frozen contract, so secret-room messages are
 * NEVER edited (the long-press menu omits Edit for them). Secret deletes go
 * through `POST /signals { type: "delete" }`, not `DELETE /messages/{id}`.
 */

/** `PATCH /messages/{id}` body — plaintext edit (normal rooms only). */
export const editMessageRequestSchema = z.object({
  text: z.string(),
});
export type EditMessageRequest = z.infer<typeof editMessageRequestSchema>;

/** `POST /signals` body (server `PostSignalRequest`) — e.g. secret-message delete.
 *  `payload` carries per-signal ad-hoc fields (server relays them into the WS
 *  event top-level — see services/messaging._queue_signal_for_room). Used by the
 *  Kotlin-parity secret-media save-request/response flow to ferry
 *  `media_message_id`/`decision` without extending the frozen envelope shape.
 *
 *  P2-CD 이후 · 1:1 (정상/비밀) · 서버 방 없음 · signal · 라우팅 축 · 2 가지:
 *    - `room_id`      · 그룹 (정상/비밀 그룹) · 서버 · _assert_room_member.
 *    - `peer_user_id` · 1:1        · 서버 · 친구 관계 (양방향 follow) · 검증.
 *  두 필드는 · exclusive · (서버는 · room_id 를 · 먼저 · 보고 · 있으면 · 그룹 축 ·
 *  없으면 · peer_user_id 를 · 사용). 둘 다 없으면 · 서버 400. */
export const postSignalRequestSchema = z
  .object({
    type: z.string(),
    local_message_id: z.string(),
    room_id: z.string().optional(),
    peer_user_id: z.string().optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((data) => data.room_id !== undefined || data.peer_user_id !== undefined, {
    message: 'Either room_id or peer_user_id is required',
  });
export type PostSignalRequest = z.infer<typeof postSignalRequestSchema>;
