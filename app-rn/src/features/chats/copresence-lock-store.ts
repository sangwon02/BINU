import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import { PEER_ACTIVITY, type PeerActivity } from './peer-presence';

/**
 * 켠 방 id 목록 저장 자리.
 *
 * 1:1 은 서버가 정본이라 원래 저장하지 않았는데, 방을 나가는 **그 순간** 회수
 * 신호를 보낼지 정하려면 서버 왕복을 기다릴 수 없어 로컬 사본이 필요해졌다
 * (`room-presence-gate`). 비밀 그룹에는 서버 플래그 자체가 없어 (그룹 K_author 는
 * relay 축이라 정책 행이 없다) 여기가 곧 정본이다.
 *
 * 방에 들어가면 1:1 은 서버 값으로 덮인다 — 어긋나도 스스로 낫는다.
 */
const MINE_KEY = 'binu.chats.copresence-mine';

/**
 * "동시 접속 요구"(co-presence) — 내 메시지를 내가 그 방에 있을 때만 상대가 읽을 수
 * 있게 하는 설정.
 *
 * 왜 필요한가: 모듈을 붙이는 순간 그 사람과의 **모든** 비밀방이 한꺼번에 열린다.
 * 방이 100개면 모듈 연결 한 번으로 100개 대화가 전부 읽히는 상태가 된다. 이 설정은
 * 열람 창을 "내가 그 방을 보고 있는 동안"으로 좁혀 폭발 반경을 방 단위로 줄인다.
 *
 * 강제는 **서버**가 한다 — 내가 방에 없으면 서버가 상대에게 내 wrap 을 주지 않는다
 * (403, `services/devices.py`). 상대 앱의 선의에 기대지 않는다.
 *
 * 이 스토어가 들고 있는 것은 두 가지다.
 *  1. `mine` — 내가 이 방에서 켰는지 (설정 스위치 · 상단바 상태줄이 읽는다. 정본은 서버).
 *  2. `peerRequires` — 상대가 켰는지. 서버 게이트는 **새 조회만** 막을 뿐, 이미 내
 *     메모리에 들어온 키까지 회수하지 못한다. 그래서 상대가 켠 방에서는 상대가
 *     나가는 순간 캐시된 키를 직접 폐기해야 한다 (`useCopresenceGate`).
 *
 * 둘 다 서버에서 받아오는 값이라 로컬 persist 는 하지 않는다 — 껐다 켰을 때
 * 로컬 값이 서버와 어긋나면 "켠 줄 알았는데 안 켜져 있는" 최악의 오해가 생긴다.
 */

interface CopresenceState {
  /** roomId -> 내가 이 방에서 동시 접속을 요구하는지. */
  mine: Record<string, boolean>;
  /** `${roomId}\u0000${sender}` -> 그 발신자가 요구하는지. */
  peerRequires: Record<string, boolean>;
  setMine(roomId: string, required: boolean): void;
  setPeerRequires(roomId: string, sender: string, required: boolean): void;
  /** 부팅 시 한 번 · 저장된 `mine` 복원. */
  hydrateMine(): Promise<void>;
  /** 방 폭파·나가기 — 그 방 설정을 잊는다. */
  forgetMine(roomId: string): void;
  /** 로그아웃 · 테스트 격리. 저장본까지 비운다. */
  resetMine(): void;
}

let mineHydrated = false;

function persistMine(mine: Record<string, boolean>): void {
  const on = Object.keys(mine).filter((k) => mine[k] === true);
  void SecureStore.setItemAsync(MINE_KEY, JSON.stringify(on)).catch(() => {
    // best-effort. 실패해도 1:1 은 방 진입 시 서버 값으로 다시 채워진다.
  });
}

export function peerRequiresKey(roomId: string, sender: string): string {
  return `${roomId}\u0000${sender.toLowerCase()}`;
}

export const useCopresenceStore = create<CopresenceState>((set) => ({
  mine: {},
  peerRequires: {},
  setMine: (roomId, required) =>
    set((s) => {
      const mine = { ...s.mine, [roomId]: required };
      persistMine(mine);
      return { mine };
    }),
  hydrateMine: async () => {
    if (mineHydrated) return;
    mineHydrated = true;
    const raw = await SecureStore.getItemAsync(MINE_KEY).catch(() => null);
    if (raw === null) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const mine: Record<string, boolean> = {};
      for (const id of parsed) if (typeof id === 'string' && id.length > 0) mine[id] = true;
      set((s) => ({ mine: { ...mine, ...s.mine } }));
    } catch {
      // 깨진 저장본은 기본값(안 잠금)으로 둔다.
    }
  },
  forgetMine: (roomId) =>
    set((s) => {
      if (!(roomId in s.mine)) return s;
      const mine = { ...s.mine };
      delete mine[roomId];
      persistMine(mine);
      return { mine };
    }),
  resetMine: () => {
    mineHydrated = false;
    set({ mine: {}, peerRequires: {} });
    void SecureStore.deleteItemAsync(MINE_KEY).catch(() => {
      // best-effort
    });
  },
  setPeerRequires: (roomId, sender, required) =>
    set((s) => ({
      peerRequires: { ...s.peerRequires, [peerRequiresKey(roomId, sender)]: required },
    })),
}));

/**
 * React 밖에서 이 방이 잠겨 있는지 (동시 접속을 요구하는지). 방 재실 게이트가
 * 방을 나가는 순간 동기로 읽어야 해서 훅이 아니라 함수다.
 */
export function isCopresenceRequiredFor(roomId: string): boolean {
  return useCopresenceStore.getState().mine[roomId] === true;
}

/** React 밖에서 상대 설정을 기록한다 (wrap 조회 응답 처리 경로). */
export function recordPeerCopresence(roomId: string, sender: string, required: boolean): void {
  useCopresenceStore.getState().setPeerRequires(roomId, sender, required);
}

/**
 * 이 발신자의 키를 지금 들고 있어도 되는지. 순수 함수 — 게이트 규칙 전체가 여기
 * 한 곳에 모여 있어야 테스트로 고정할 수 있다.
 *
 * - 발신자가 요구하지 않으면 기존 동작 그대로(유지).
 * - 요구하면 `ACTIVE_HERE`(그 발신자가 이 방에 있음)일 때만 유지.
 * - `UNKNOWN`(아직 신호를 못 받음)은 **잠금** 쪽으로 판정한다 — 있다는 증거가 없는
 *   상태에서 열어두면 신호 지연 구간이 그대로 우회 창이 된다 (fail-closed).
 */
export function shouldHoldSenderKey(params: {
  senderRequiresCopresence: boolean;
  senderActivity: PeerActivity;
}): boolean {
  if (!params.senderRequiresCopresence) return true;
  return params.senderActivity === PEER_ACTIVITY.activeHere;
}
