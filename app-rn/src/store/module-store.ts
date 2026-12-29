import { create } from 'zustand';
import type { StoreApi, UseBoundStore } from 'zustand';

import {
  GATE_STAGE,
  MODULE_STATUS,
  type GateStage,
  type ModuleStatus,
} from '@/features/module/types';

/**
 * Module-status store: the reactive, NON-persistent state for the security
 * module session. Ports the legacy `BinuMockStateStore` / repository flows.
 *
 * Per CLAUDE.md §5, the in-memory per-sender room keys (K_A/K_B, 32B plaintext)
 * live in a zustand non-persistent slice and MUST be zeroized (`.fill(0)`) the
 * moment they are wiped — never persisted, never serialized. This store holds
 * them; `FakeModuleSession` orchestrates lifecycle and crypto on top of it.
 */

// NUL separator: cannot collide with a conversation id or sender name.
// Written as an escape so this file stays reviewable UTF-8 text (not binary).
const SENDER_KEY_SEP = '\u0000';

/** Canonical map key for a per-sender room key. Sender is case-insensitive. */
export function senderKeyId(conversationId: string, sender: string): string {
  return `${conversationId}${SENDER_KEY_SEP}${sender.toLowerCase()}`;
}

export interface ModuleState {
  enabled: boolean;
  status: ModuleStatus;
  unlockedConversationId: string | null;
  gateStages: Record<string, GateStage>;
  failureMessage: string | null;
  /** (conversationId, sender) → 32B room key. Memory-only; zeroized on wipe. */
  senderRoomKeys: Map<string, Uint8Array>;

  setEnabled(enabled: boolean): void;
  setStatus(status: ModuleStatus): void;
  setGateStage(conversationId: string, stage: GateStage): void;
  clearGateStage(conversationId: string): void;
  setUnlockedConversation(conversationId: string | null): void;
  setFailureMessage(message: string | null): void;

  putSenderRoomKey(conversationId: string, sender: string, key: Uint8Array): void;
  getSenderRoomKey(conversationId: string, sender: string): Uint8Array | null;
  wipeSenderRoomKey(conversationId: string, sender: string): void;
  wipeConversationKeys(conversationId: string): void;
  wipeAllRoomKeys(): void;
}

export type ModuleStore = UseBoundStore<StoreApi<ModuleState>>;

export function createModuleStore(): ModuleStore {
  return create<ModuleState>()((set, get) => ({
    enabled: false,
    status: MODULE_STATUS.off,
    unlockedConversationId: null,
    gateStages: {},
    failureMessage: null,
    senderRoomKeys: new Map<string, Uint8Array>(),

    setEnabled: (enabled) => set({ enabled }),
    setStatus: (status) => set({ status }),
    setGateStage: (conversationId, stage) =>
      set((state) => ({
        gateStages: { ...state.gateStages, [conversationId]: stage },
      })),
    clearGateStage: (conversationId) =>
      set((state) => {
        const next = { ...state.gateStages };
        delete next[conversationId];
        return { gateStages: next };
      }),
    setUnlockedConversation: (conversationId) => set({ unlockedConversationId: conversationId }),
    setFailureMessage: (message) => set({ failureMessage: message }),

    putSenderRoomKey: (conversationId, sender, key) =>
      set((state) => {
        const id = senderKeyId(conversationId, sender);
        const next = new Map(state.senderRoomKeys);
        next.get(id)?.fill(0); // zeroize a replaced slot before dropping it
        next.set(id, key);
        return { senderRoomKeys: next };
      }),
    getSenderRoomKey: (conversationId, sender) =>
      get().senderRoomKeys.get(senderKeyId(conversationId, sender)) ?? null,
    wipeSenderRoomKey: (conversationId, sender) =>
      set((state) => {
        const id = senderKeyId(conversationId, sender);
        const existing = state.senderRoomKeys.get(id);
        if (existing === undefined) {
          return state;
        }
        existing.fill(0);
        const next = new Map(state.senderRoomKeys);
        next.delete(id);
        return { senderRoomKeys: next };
      }),
    wipeConversationKeys: (conversationId) =>
      set((state) => {
        const prefix = `${conversationId}${SENDER_KEY_SEP}`;
        const next = new Map(state.senderRoomKeys);
        next.forEach((key, id) => {
          if (id.startsWith(prefix)) {
            key.fill(0);
            next.delete(id);
          }
        });
        return { senderRoomKeys: next };
      }),
    wipeAllRoomKeys: () =>
      set((state) => {
        state.senderRoomKeys.forEach((key) => key.fill(0));
        return { senderRoomKeys: new Map<string, Uint8Array>() };
      }),
  }));
}

/** App-wide singleton store. Tests create isolated stores via createModuleStore. */
export const useModuleStore = createModuleStore();

/**
 * Resolve the gate stage a screen should render: MODULE_OFF dominates whenever
 * the module is off; otherwise the per-conversation override, defaulting to
 * CONNECTING (mirrors the legacy `observeGateStage` combine).
 */
export function gateStageFor(state: ModuleState, conversationId: string): GateStage {
  if (state.status === MODULE_STATUS.off) {
    return GATE_STAGE.moduleOff;
  }
  return state.gateStages[conversationId] ?? GATE_STAGE.connecting;
}
