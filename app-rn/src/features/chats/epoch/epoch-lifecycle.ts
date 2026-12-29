/** Shared invalidation hooks. Kept dependency-free so BLE teardown never waits for crypto/DB. */
export interface EpochLifecycle {
  lockAll(): void;
  revoke(authorId: string, roomId?: string): void;
}
const sessions = new Set<EpochLifecycle>();
export function registerEpochLifecycle(session: EpochLifecycle): () => void {
  sessions.add(session);
  return () => {
    try {
      session.lockAll();
    } finally {
      sessions.delete(session);
    }
  };
}
export function lockEpochSessions(): void {
  for (const session of sessions) {
    try {
      session.lockAll();
    } catch {
      /* Continue disposing all registered sessions. */
    }
  }
}
export function revokeEpochAuthor(authorId: string, roomId?: string): void {
  for (const session of sessions) {
    try {
      session.revoke(authorId, roomId);
    } catch {
      /* One renderer cannot stop other sessions from locking. */
    }
  }
}
