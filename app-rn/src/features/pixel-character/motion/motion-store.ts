import { createMMKV } from 'react-native-mmkv';
import { create } from 'zustand';

import type { InteractionKind } from './interaction-rules';
import type { SceneId, SceneLook } from './scene-frame';

export interface PlayedMark {
  readonly kind: InteractionKind;
  readonly digest: string;
}

export interface MotionPlayback {
  readonly token: number;
  readonly sceneId: SceneId;
  readonly look: SceneLook;
  readonly reduced: boolean;
  readonly reserveSpace: boolean;
}

export interface MotionRoom {
  readonly playing: MotionPlayback | null;
  readonly marks: Readonly<Record<string, PlayedMark>>;
  readonly nearBottom: boolean;
}

interface MotionState {
  enabled: boolean;
  rooms: Readonly<Record<string, MotionRoom>>;
  setEnabled(next: boolean): void;
  /** 재생하지 않고 눌러서 볼 수 있게만 표시한다(들어올 때 맨 마지막이 아닌 인터랙션 글). */
  mark(roomId: string, marks: Readonly<Record<string, PlayedMark>>): void;
  play(
    roomId: string,
    playback: Omit<MotionPlayback, 'token'>,
    marks: Readonly<Record<string, PlayedMark>>,
  ): boolean;
  finish(roomId: string, token?: number): void;
  setNearBottom(roomId: string, near: boolean): void;
}

export const EMPTY_ROOM: MotionRoom = Object.freeze({
  playing: null,
  marks: Object.freeze({}),
  nearBottom: true,
});

const STORAGE_ID = 'binu.pixel-motion';
const ENABLED_KEY = 'enabled.v1';
let storage: ReturnType<typeof createMMKV> | null = null;
const motionStorage = () => (storage ??= createMMKV({ id: STORAGE_ID }));

function readEnabled(): boolean {
  try {
    return motionStorage().getBoolean(ENABLED_KEY) ?? true;
  } catch {
    // 저장소가 깨져도 채팅 진입은 막지 않는다.
    return false;
  }
}

/**
 * 방마다 마지막으로 본 메시지 시각(2026-11-12) — 다른 곳에 있다 들어오면 그 뒤에 온 인터랙션을 고른다.
 * 키는 `motionRoomKey`(계정 + 방). 기기에만 남긴다.
 */
const seenKey = (roomKey: string) => `seen.v1.${roomKey}`;

export function loadSeenUntil(roomKey: string): number | null {
  try {
    return motionStorage().getNumber(seenKey(roomKey)) ?? null;
  } catch {
    return null;
  }
}

export function saveSeenUntil(roomKey: string, timestamp: number): void {
  try {
    const prev = motionStorage().getNumber(seenKey(roomKey));
    if (prev === undefined || timestamp > prev) motionStorage().set(seenKey(roomKey), timestamp);
  } catch {
    // 못 남겨도 다음에 들어올 때 고르지 못할 뿐이다.
  }
}

let nextToken = 0;

/** 재생 기록은 메모리에만 두고 기기에는 전체 스위치만 남긴다. */
export const useMotionStore = create<MotionState>((set, get) => ({
  enabled: readEnabled(),
  rooms: {},
  setEnabled: (next) => {
    let enabled = next;
    try {
      motionStorage().set(ENABLED_KEY, next);
    } catch {
      enabled = false;
    }
    set((state) => ({
      enabled,
      rooms: enabled
        ? state.rooms
        : Object.fromEntries(
            Object.entries(state.rooms).map(([id, room]) => [id, { ...room, playing: null }]),
          ),
    }));
  },
  mark: (roomId, marks) => {
    const state = get();
    const room = state.rooms[roomId] ?? EMPTY_ROOM;
    set({ rooms: { ...state.rooms, [roomId]: { ...room, marks: { ...room.marks, ...marks } } } });
  },
  play: (roomId, playback, marks) => {
    const state = get();
    const room = state.rooms[roomId] ?? EMPTY_ROOM;
    if (!state.enabled) return false;
    set({
      rooms: {
        ...state.rooms,
        [roomId]: {
          ...room,
          playing: { ...playback, token: ++nextToken },
          marks: { ...room.marks, ...marks },
        },
      },
    });
    return true;
  },
  finish: (roomId, token) => {
    const state = get();
    const room = state.rooms[roomId];
    if (!room?.playing || (token !== undefined && room.playing.token !== token)) return;
    set({ rooms: { ...state.rooms, [roomId]: { ...room, playing: null } } });
  },
  setNearBottom: (roomId, nearBottom) => {
    const state = get();
    const room = state.rooms[roomId] ?? EMPTY_ROOM;
    // 방을 열 때 기본값도 실제 상태로 두어 첫 스크롤을 기다리지 않는다.
    if (state.rooms[roomId] !== undefined && room.nearBottom === nearBottom) return;
    set({ rooms: { ...state.rooms, [roomId]: { ...room, nearBottom } } });
  },
}));
