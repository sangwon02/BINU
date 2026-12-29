import type { NormalMessage } from '../normal-chat-model';
import type { EpochUiMessage } from './epoch-chat-runtime';

/** Adapt only presentation data; the epoch crypto/runtime remains the source of truth. */
export function epochThreadMessages(messages: EpochUiMessage[]): NormalMessage[] {
  return messages
    .map<NormalMessage>((message) => ({
      messageId: message.id,
      senderId: message.authorId,
      bodyText: message.text ?? '',
      timestamp: message.sentAtMs,
      status: message.pending ? 'pending' : 'sent',
      ...(message.text === null && { lockedByAuthorId: message.authorId }),
    }))
    .reverse();
}

/** A timestamp cursor cannot skip a still-locked incoming row without falsely acknowledging it.
 * Do not advance past that row, or use our own outgoing messages as proof of reading the peer. */
export function epochLatestReadTimestamp(messages: EpochUiMessage[], selfId: string): number {
  const incoming = messages.filter((message) => message.authorId !== selfId && !message.pending);
  let firstLocked = Infinity;
  for (const message of incoming) {
    if (message.text === null) firstLocked = Math.min(firstLocked, message.sentAtMs);
  }
  let latest = 0;
  for (const message of incoming) {
    if (message.text !== null && message.sentAtMs < firstLocked)
      latest = Math.max(latest, message.sentAtMs);
  }
  return latest;
}
