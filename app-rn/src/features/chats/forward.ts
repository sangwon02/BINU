import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import type { ConversationSummary } from '@/api/schemas/conversations';
import { sendMessageRequestSchema, sendMessageResponseSchema } from '@/api/schemas/messages';

/**
 * Message forward (#17), ported from Kotlin `forwardTargets` / `forwardMessage`.
 * Policy enforcement: a secret-room message forwards ONLY to secret rooms and a
 * normal/group message ONLY to non-secret rooms (never crosses the E2EE
 * boundary). Media forward is out of scope — only the text body is sent.
 */

export interface ForwardTarget {
  id: string;
  title: string;
}

/** Rooms a message from `sourceRoomId` may be forwarded to (same secret-ness, self excluded). */
export function forwardTargets(
  conversations: readonly ConversationSummary[],
  sourceRoomId: string,
  sourceIsSecret: boolean,
): ForwardTarget[] {
  return conversations
    .filter((c) => c.conversation_id !== sourceRoomId)
    .filter((c) => {
      const t = c.type.toLowerCase();
      // secret_group belongs to the encrypted class — must not cross into normal
      // rooms, or the forwarded body ends up on the server in plaintext.
      const isEncrypted = t === 'secret' || t === 'secret_group';
      return isEncrypted === sourceIsSecret;
    })
    .map((c) => ({
      id: c.conversation_id,
      title: c.title?.trim() || c.participant_user_ids.join(', ') || c.conversation_id,
    }));
}

/**
 * Forward a plaintext body to the chosen rooms (best-effort; one failure never
 * blocks the others). Returns after all sends settle.
 */
export async function forwardTextToRooms(
  body: string,
  targetIds: readonly string[],
): Promise<void> {
  const text = body.trim();
  if (!text || targetIds.length === 0) return;
  await Promise.all(
    targetIds.map((id) =>
      apiClient
        .request(endpoints.messages, {
          method: 'POST',
          body: sendMessageRequestSchema.parse({
            conversation_id: id,
            kind: 'text',
            text,
            local_id: `fwd-${id}`,
          }),
          schema: sendMessageResponseSchema,
        })
        .catch(() => null),
    ),
  );
}
