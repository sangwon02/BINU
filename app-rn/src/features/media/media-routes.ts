/**
 * Route builder for the secure media viewer. `conversationId` is required so the
 * viewer can locate the message frame (server-confirmed `access_status` +
 * ciphertext) it decrypts and gates on — the viewer cannot fetch by messageId
 * alone. `secret` switches the lookup to the local ciphertext-at-rest store
 * (secret rooms are ephemeral on the server; the sender owns their history).
 * Kept pure so the route shape is unit-testable.
 */
export interface MediaViewerRoute {
  pathname: '/media/[messageId]';
  params: { messageId: string; conversationId: string; secret?: string };
}

export function mediaViewerRoute(
  messageId: string,
  conversationId: string,
  isSecret = false,
): MediaViewerRoute {
  return {
    pathname: '/media/[messageId]',
    params: { messageId, conversationId, ...(isSecret ? { secret: '1' } : {}) },
  };
}
