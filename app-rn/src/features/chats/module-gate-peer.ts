import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import { protectOutgoingBody } from './normal-gate-outgoing';
import { isSealedBodyText, openNormalSealed } from './normal-sealed-envelope';

/**
 * 받는 쪽 · 상대가 이 방의 '모듈 없으면 가리기' 를 켰는지 끈 기록 (2026-11-03 · 사용자 결정: 켜면 이전 글도 가린다).
 *
 * 상대가 켜거나 끄면 신호(`module_gate`)가 온다. 그 시각(`at`, 상대 시계 — 메시지 시각과 같은 축)까지의 상대 글은
 * 켜면 보호 표시로 싸서, 끄면 풀어서 저장한다(`module-gate-peer-apply`). 신호보다 늦게 도착한 그 이전 글도
 * 같은 규칙으로 저장하려고 기록을 남겨 둔다(`adjustIncomingBody` · 구독이 저장 직전에 부른다).
 *
 * 기기 로컬 · SecureStore 한 건. 방 · 작성자마다 마지막 신호 하나만 둔다.
 */

/** 신호 종류 — 보내는 쪽(`module-gate-outbox`) · 받는 쪽(`app-message-action-handler`) 공용. */
export const MODULE_GATE_SIGNAL_TYPE = 'module_gate';

const STORAGE_KEY = 'binu.chats.module-gate-peers';
/** 저장해 두는 최대 (방 · 작성자) 수 — 넘으면 오래된 신호부터 버린다. */
const MAX_ENTRIES = 500;

export interface PeerGate {
  on: boolean;
  /** 상대가 켜거나 끈 시각(ms · 상대 시계). 이 시각까지의 상대 글에 적용한다. */
  at: number;
}

interface PeerGateState {
  gates: Record<string, PeerGate>;
  hydrated: boolean;
  hydrate(): Promise<void>;
  /** 더 새 신호만 받는다 — 재접속 때 다시 온 옛 신호가 뒤집지 않게. 받았으면 true. */
  record(room: string, author: string, gate: PeerGate): boolean;
  /** 되돌리기 — 다시 쓰기에 실패했을 때 앞 기록으로(없었으면 지움). */
  restore(room: string, author: string, gate: PeerGate | undefined): void;
  clearAll(): Promise<void>;
}

const keyOf = (room: string, author: string) => `${room}\n${author.trim().toLowerCase()}`;

let storageGeneration = 0;

async function persist(gates: Record<string, PeerGate>): Promise<void> {
  try {
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(gates));
  } catch {
    // Best-effort — 실패해도 이번 세션 동안은 기억한다.
  }
}

function parse(raw: string | null): Record<string, PeerGate> {
  if (!raw) return {};
  const json = JSON.parse(raw) as unknown;
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return {};
  const out: Record<string, PeerGate> = {};
  for (const [k, v] of Object.entries(json as Record<string, unknown>)) {
    const g = v as { on?: unknown; at?: unknown };
    if (typeof g?.on === 'boolean' && typeof g.at === 'number' && Number.isFinite(g.at)) {
      out[k] = { on: g.on, at: g.at };
    }
  }
  return out;
}

export const usePeerModuleGateStore = create<PeerGateState>((set, get) => ({
  gates: {},
  hydrated: false,
  hydrate: async () => {
    if (get().hydrated) return;
    const generation = storageGeneration;
    try {
      const saved = parse(await SecureStore.getItemAsync(STORAGE_KEY));
      if (generation !== storageGeneration) return;
      // 읽는 사이 받은 신호가 이긴다.
      set({ gates: { ...saved, ...get().gates }, hydrated: true });
    } catch {
      if (generation !== storageGeneration) return;
      set({ hydrated: true });
    }
  },
  record: (room, author, gate) => {
    const k = keyOf(room, author);
    const prev = get().gates[k];
    if (prev !== undefined && prev.at >= gate.at) return false;
    let gates = { ...get().gates, [k]: gate };
    const keys = Object.keys(gates);
    if (keys.length > MAX_ENTRIES) {
      const oldest = keys.sort((a, b) => (gates[a]?.at ?? 0) - (gates[b]?.at ?? 0));
      gates = Object.fromEntries(
        oldest.slice(keys.length - MAX_ENTRIES).map((key) => [key, gates[key] as PeerGate]),
      );
    }
    set({ gates });
    void persist(gates);
    return true;
  },
  restore: (room, author, gate) => {
    const k = keyOf(room, author);
    const gates = { ...get().gates };
    if (gate === undefined) delete gates[k];
    else gates[k] = gate;
    set({ gates });
    void persist(gates);
  },
  clearAll: async () => {
    storageGeneration += 1;
    set({ gates: {}, hydrated: true });
    await SecureStore.deleteItemAsync(STORAGE_KEY);
  },
}));

export function peerGateOf(room: string, author: string): PeerGate | undefined {
  return usePeerModuleGateStore.getState().gates[keyOf(room, author)];
}

/** 그 작성자의 설정대로 바꾼 본문 — 켰으면 싸고, 껐으면 푼다. 이미 그 모양이면 그대로. */
export function bodyForGate(body: string, author: string, on: boolean): string {
  if (on) return isSealedBodyText(body) ? body : protectOutgoingBody(body, author);
  if (!isSealedBodyText(body)) return body;
  const opened = openNormalSealed(body, { senderId: author });
  return opened.kind === 'open' ? opened.body : body;
}

/**
 * 받은 줄을 저장하기 직전 — 상대가 이 방의 가리기를 켜거나 끈 시각 **이전에** 보낸 글이면 그 설정을 따른다.
 * (신호가 먼저 와도, 그 이전 글이 늦게 와도 결과가 같게.) 기록이 없거나 그 뒤 글이면 그대로.
 */
export function adjustIncomingBody(
  room: string,
  senderId: string,
  timestamp: number,
  body: string,
): string {
  const gate = peerGateOf(room, senderId);
  if (gate === undefined || timestamp > gate.at) return body;
  return bodyForGate(body, senderId, gate.on);
}
