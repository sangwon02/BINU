import * as SecureStore from 'expo-secure-store';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { ApiRequestError } from '@/api/client';
import { postSignalRequest } from '@/api/hooks/useMessages';
import { useBlockedUsersStore } from '@/features/friends/blocked-users-store';

import { isGroupRoomId, isSecretGroupRoomId } from './group-model';
import { MODULE_GATE_SIGNAL_TYPE } from './module-gate-peer';
import {
  configureModuleGateEffects,
  useModuleGateRoomStore,
  type ModuleGateChange,
} from './module-gate-room-store';
import { useNormalGroupStore } from './normal-group-store-instance';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';

/**
 * 보내는 쪽 · 내가 그 방의 '모듈 없으면 가리기' 를 켜거나 껐다고 상대에게 알리는 신호 (2026-11-03 · 사용자 결정:
 * 켜면 이전 글도 가린다). 받는 쪽은 그 시각 이전의 내 글을 싸거나 풀어 다시 저장한다(`module-gate-peer-apply`).
 *
 * 1:1 신호는 상대가 접속해 있지 않으면 서버가 버린다(`delivered: false`) — 그래서 방마다 마지막 상태 하나를
 * 기기에 남겨 두고, 전달될 때까지 다시 보낸다. 다시 보내는 간격은 1분부터 두 배씩 30분까지 늘린다(상대가
 * 오래 안 들어오는 방마다 계속 두드리지 않게). 7일이 지나도 못 보냈거나 서버가 거절(403)하면 버린다.
 * 단톡 신호는 서버가 보관했다가 다시 들어온 멤버에게도 준다. 내용 없이 켜짐/꺼짐 · 시각만 싣는다.
 */

const STORAGE_KEY = 'binu.chats.module-gate-outbox';
const TICK_MS = 60_000;
const FIRST_RETRY_MS = 60_000;
const MAX_RETRY_MS = 30 * 60_000;
const GIVE_UP_MS = 7 * 24 * 60 * 60_000;

interface Pending {
  on: boolean;
  at: number;
  /** 못 보낸 횟수 — 다음 시도 간격을 정한다. */
  tries: number;
  /** 이 시각 전에는 다시 보내지 않는다(ms). */
  nextAt: number;
}

let pending: Record<string, Pending> = {};
let loaded = false;
let flushing: Promise<void> | null = null;
let again = false;
let generation = 0;

async function load(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const raw = await SecureStore.getItemAsync(STORAGE_KEY);
    const json = raw ? (JSON.parse(raw) as unknown) : {};
    if (typeof json === 'object' && json !== null && !Array.isArray(json)) {
      for (const [room, v] of Object.entries(json as Record<string, unknown>)) {
        const p = v as Partial<Pending>;
        if (typeof p?.on !== 'boolean' || typeof p.at !== 'number' || pending[room] !== undefined) {
          continue;
        }
        pending[room] = {
          on: p.on,
          at: p.at,
          tries: typeof p.tries === 'number' ? p.tries : 0,
          nextAt: typeof p.nextAt === 'number' ? p.nextAt : 0,
        };
      }
    }
  } catch {
    // 못 읽었다 — 이번에 쌓인 것만 보낸다.
  }
}

async function save(): Promise<void> {
  try {
    if (Object.keys(pending).length === 0) await SecureStore.deleteItemAsync(STORAGE_KEY);
    else await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(pending));
  } catch {
    // Best-effort.
  }
}

function blockedPeer(room: string): boolean {
  return !isGroupRoomId(room) && useBlockedUsersStore.getState().usernames.has(room);
}

/**
 * 바뀐 방들의 새 상태를 보낼 줄에 올리고 한 번만 보낸다 — 같은 방의 앞 상태는 버린다(마지막 것만 의미가 있다).
 * 비밀 대화 · 내가 차단한 상대는 올리지 않는다.
 */
export function queueModuleGateSignals(
  changes: readonly ModuleGateChange[],
  at = Date.now(),
): void {
  let added = false;
  const next = { ...pending };
  for (const { room, on } of changes) {
    if (room === '' || isSecretGroupRoomId(room) || /^s[de]_/.test(room) || blockedPeer(room)) {
      continue;
    }
    next[room] = { on, at, tries: 0, nextAt: 0 };
    added = true;
  }
  if (!added) return;
  pending = next;
  void save();
  void flushModuleGateOutbox();
}

/** 한 방만 — `queueModuleGateSignals` 의 줄임. */
export function queueModuleGateSignal(room: string, on: boolean, at: number = Date.now()): void {
  queueModuleGateSignals([{ room, on }], at);
}

/** 방을 나갔다 — 그 방으로 보낼 신호도 버린다(나간 단톡은 서버가 403 을 준다). */
export function dropModuleGateSignal(room: string): void {
  if (pending[room] === undefined) return;
  const { [room]: _dropped, ...rest } = pending;
  pending = rest;
  void save();
}

/** 보낼 때가 된 신호를 한 번씩 보낸다. */
async function flushOnce(): Promise<void> {
  const myGeneration = generation;
  const now = Date.now();
  let changed = false;
  for (const [room, p] of Object.entries(pending)) {
    // 로그아웃 · 계정 전환으로 비웠다 — 남은 옛 신호를 보내지 않는다.
    if (myGeneration !== generation) return;
    // 그 사이 같은 방에 더 새 상태가 올라왔거나 버려졌으면 건너뛴다.
    if (pending[room] !== p) continue;
    if (now - p.at > GIVE_UP_MS) {
      dropModuleGateSignal(room);
      continue;
    }
    if (p.nextAt > now) continue;
    // 어떤 실패든(네트워크 · 예외) 이번엔 못 보낸 것으로 — 단, 서버가 거절(403)하면 버린다.
    const outcome = await Promise.resolve()
      .then(() =>
        postSignalRequest({
          type: MODULE_GATE_SIGNAL_TYPE,
          // 서버가 요구하는 칸 — 특정 메시지가 아니라 방 전체에 대한 신호다.
          localMessageId: MODULE_GATE_SIGNAL_TYPE,
          ...(isGroupRoomId(room) ? { roomId: room } : { peerUserId: room }),
          payload: { gate_on: p.on, gate_at: p.at },
        }),
      )
      .then(
        (r): 'sent' | 'retry' | 'drop' => (r?.delivered === false ? 'retry' : 'sent'),
        (err: unknown): 'sent' | 'retry' | 'drop' =>
          err instanceof ApiRequestError && err.status === 403 ? 'drop' : 'retry',
      );
    if (myGeneration !== generation || pending[room] !== p) continue;
    if (outcome === 'retry') {
      const tries = p.tries + 1;
      const wait = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** (tries - 1));
      pending = { ...pending, [room]: { ...p, tries, nextAt: Date.now() + wait } };
    } else {
      const { [room]: _done, ...rest } = pending;
      pending = rest;
    }
    changed = true;
  }
  if (changed) await save();
}

/**
 * 쌓인 신호를 보낸다. 이미 보내는 중이면 그 일이 끝난 뒤 한 번 더 돈다(그 사이 올라온 상태도 바로 나가게) —
 * 방금 못 보낸 것은 다음 시도 시각 전이라 다시 나가지 않는다. 돌려주는 약속은 그것까지 끝나야 풀린다.
 */
export async function flushModuleGateOutbox(): Promise<void> {
  await load();
  if (flushing !== null) {
    again = true;
    return flushing;
  }
  flushing = (async () => {
    try {
      do {
        again = false;
        await flushOnce();
      } while (again);
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

/** 내가 아는 일반 채팅방 — 전체 스위치를 바꿨을 때 실제로 달라진 방에만 알린다. */
function knownNormalRooms(): string[] {
  const direct = useNormalSignalMessageStore
    .getState()
    .conversationSummaries.map((s) => s.conversationId);
  const groups = useNormalGroupStore
    .getState()
    .groupSummaries.map((g) => g.groupId)
    .filter((id) => !isSecretGroupRoomId(id));
  return [...direct, ...groups];
}

/**
 * 앱 전역 — 설정이 바뀌면 신호를 올리고, 남은 신호를 때가 되면 다시 보낸다. `(app)/_layout` 에서 한 번 건다.
 */
export function useModuleGateOutbox(): void {
  useEffect(() => {
    configureModuleGateEffects({
      knownRooms: knownNormalRooms,
      onChange: (changes) => queueModuleGateSignals(changes),
    });
    void useModuleGateRoomStore.getState().hydrate();
    void flushModuleGateOutbox();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void flushModuleGateOutbox();
    });
    const timer = setInterval(() => {
      if (Object.keys(pending).length > 0) void flushModuleGateOutbox();
    }, TICK_MS);
    return () => {
      sub.remove();
      clearInterval(timer);
      configureModuleGateEffects(null);
    };
  }, []);
}

/** 로그아웃 · 계정 전환 — 보낼 줄을 비우고, 보내는 중인 옛 줄도 멈춘다. */
export async function clearModuleGateOutbox(): Promise<void> {
  generation += 1;
  pending = {};
  loaded = true;
  await SecureStore.deleteItemAsync(STORAGE_KEY).catch(() => undefined);
}

/** 테스트 격리용 — 프로덕션에서 호출하지 않는다. */
export function __pendingModuleGateSignals(): Record<string, Pending> {
  return pending;
}
