import { create } from 'zustand';

import type { MediaSnapshot } from './media-envelope';

/**
 * RAM-only secret media cache. Ports the legacy SecretMediaCache: decrypted
 * plaintext media bytes live ONLY here (never on disk), keyed by message id, and
 * are zero-filled (`bytes.fill(0)`) the instant an entry is removed or cleared.
 *
 * The context gate (HANDOFF §S15) wipes these when the module disconnects, the
 * peer goes module_off, or the room is left — `clearConversation` / `clearAll`.
 * Every mutation bumps `version`; the viewer subscribes to it and auto-closes
 * the moment its message is no longer present (`has(messageId) === false`).
 *
 * This is a NON-persistent zustand slice — never serialized, never persisted.
 */
interface CacheEntry {
  conversationId: string;
  snapshots: MediaSnapshot[];
}

export interface SecretMediaCacheState {
  entries: Map<string, CacheEntry>;
  version: number;
  put(messageId: string, conversationId: string, snapshots: MediaSnapshot[]): void;
  getBundle(messageId: string): MediaSnapshot[] | undefined;
  has(messageId: string): boolean;
  remove(messageId: string): void;
  clearConversation(conversationId: string): void;
  clearAll(): void;
}

/** Zero every plaintext byte of an entry before it is dropped. */
function zeroize(entry: CacheEntry): void {
  for (const snap of entry.snapshots) {
    snap.bytes.fill(0);
  }
}

export const useSecretMediaCache = create<SecretMediaCacheState>()((set, get) => ({
  entries: new Map(),
  version: 0,

  put(messageId, conversationId, snapshots) {
    set((state) => {
      const next = new Map(state.entries);
      const prior = next.get(messageId);
      if (prior) zeroize(prior); // replacing → wipe the old plaintext first
      next.set(messageId, { conversationId, snapshots });
      return { entries: next, version: state.version + 1 };
    });
  },

  getBundle(messageId) {
    return get().entries.get(messageId)?.snapshots;
  },

  has(messageId) {
    return get().entries.has(messageId);
  },

  remove(messageId) {
    set((state) => {
      const entry = state.entries.get(messageId);
      if (!entry) return state;
      zeroize(entry);
      const next = new Map(state.entries);
      next.delete(messageId);
      return { entries: next, version: state.version + 1 };
    });
  },

  clearConversation(conversationId) {
    set((state) => {
      const next = new Map(state.entries);
      let changed = false;
      for (const [id, entry] of next) {
        if (entry.conversationId === conversationId) {
          zeroize(entry);
          next.delete(id);
          changed = true;
        }
      }
      if (!changed) return state;
      return { entries: next, version: state.version + 1 };
    });
  },

  clearAll() {
    set((state) => {
      if (state.entries.size === 0) return state;
      for (const entry of state.entries.values()) zeroize(entry);
      return { entries: new Map(), version: state.version + 1 };
    });
  },
}));
