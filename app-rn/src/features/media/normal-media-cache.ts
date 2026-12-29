import { create } from 'zustand';

/**
 * RAM cache for NORMAL-chat media bytes (이슈 #10), keyed by message id. Mirrors
 * the legacy Android `NormalMediaStore`: bytes are downloaded once from the
 * server file store and reused for the inline thumbnail and the gallery save.
 *
 * Unlike `useSecretMediaCache`, bytes are NOT zero-filled — normal-chat media is
 * plain server-hosted content the user may export to the gallery, not secret
 * plaintext. Non-persistent slice; every mutation bumps `version` so subscribers
 * (the media bubble) re-render when bytes arrive.
 */
export interface NormalMediaEntry {
  bytes: Uint8Array;
  mime: string;
  name: string;
}

export interface NormalMediaCacheState {
  entries: Map<string, NormalMediaEntry>;
  version: number;
  put(messageId: string, entry: NormalMediaEntry): void;
  get(messageId: string): NormalMediaEntry | undefined;
  has(messageId: string): boolean;
  clearAll(): void;
}

export const useNormalMediaCache = create<NormalMediaCacheState>()((set, get) => ({
  entries: new Map(),
  version: 0,

  put(messageId, entry) {
    set((state) => {
      const next = new Map(state.entries);
      next.set(messageId, entry);
      return { entries: next, version: state.version + 1 };
    });
  },

  get(messageId) {
    return get().entries.get(messageId);
  },

  has(messageId) {
    return get().entries.has(messageId);
  },

  clearAll() {
    set((state) =>
      state.entries.size === 0 ? state : { entries: new Map(), version: state.version + 1 },
    );
  },
}));
